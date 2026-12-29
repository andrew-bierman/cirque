# Performance, Caching & Resilience Reference

This document specifies Cirque's end-to-end caching hierarchy, conditional HTTP semantics, request coalescing rules, and latency budgets across Cloudflare Workers, Web, MCP, Apple, and Android clients.

## 1. Four-Tier Cache Hierarchy

| Tier | Location | Scope | Eviction / TTL | Stores Stale on Outage? |
|---|---|---|---|---|
| **L0 Client** | `CirqueAPIClient` (Swift actor), `CirqueApiClient` (Kotlin `LinkedHashMap`), Web/MCP HTTP clients | Per device / session | Bounded LRU (128 entries native), persists disk cache across launches | Yes (always displays payload age when >12h old) |
| **L1 Isolate** | `apps/api` in-memory cache + in-flight promise map | Single Worker isolate | Bounded LRU + TTL matching route freshness; negative failure cache 2 min | No (in-flight coalescing only; failure sentinel prevents thundering herd) |
| **L2 Edge** | Cloudflare `caches.default` (Cache API) | Regional Cloudflare PoP | `Cache-Control` / `s-maxage` per endpoint; point forecasts up to 12h fallback | Only for `/v1/forecast/point` (not written to R2) |
| **L3 Origin Storage** | Cloudflare R2 (`cirque-forecasts`) + D1 (`cirque-db`) | Global durable store | R2 fresh TTL + 12h stale window; D1 ledger/observations/corridors | Yes (served with `cacheStatus: "stale"` and `Cache-Control: no-store`) |

## 2. Conditional Requests (`ETag` / `304 Not Modified`)

### Server Contract (`apps/api/src/routes/http-cache.ts`)

1. **Single-pass serialization:** Response payloads are serialized to JSON once, hashed to derive a weak/strong `ETag`, and reused directly as the HTTP response body to avoid double `JSON.stringify` CPU spikes on Workers.
2. **Conditional check:** Incoming `If-None-Match` values are compared against the computed `ETag`. When matched, the API returns `304 Not Modified` with an empty body while preserving cache-control and domain metadata headers (including `ETag` and `X-Cirque-Unavailable-Slugs` when applicable).
3. **Stale responses never cache publicly:** Any response served from the 12-hour R2 fallback (`cacheStatus: "stale"`) MUST carry `Cache-Control: no-store` so downstream CDNs and browsers revalidate as soon as the upstream feed recovers.

### Client Contract

| Client | Implementation | In-Flight Coalescing | 304 Metadata Preservation | Cache Invalidation |
|---|---|---|---|---|
| **Apple** | `apps/apple/Sources/CirqueCore/CirqueAPIClient.swift` (`actor`, 128-entry LRU) | Actor-serialized per-client state | Preserves cached `HTTPURLResponse` unless 304 sends a newer `X-Cirque-Unavailable-Slugs` | Removes key when a 200 omits `ETag` or returns empty data |
| **Android** | `apps/android/.../data/CirqueApiClient.kt` (`synchronized` access-ordered `LinkedHashMap`, 128 entries) | OkHttp call pipeline | Merges refreshed `X-Cirque-Unavailable-Slugs` header if present, else reuses cached list | Removes key when a 200 omits `ETag` or returns blank body |
| **Web** | `apps/web/src/lib/api.ts` + TanStack Query + local-first Spotlight index | Deduplicates concurrent identical `GET` requests | Reuses parsed JSON payload + unavailable slug list | Bounded LRU eviction + query persistence schema guard |
| **MCP** | `apps/mcp` client transport | Deduplicates concurrent identical `GET` tool calls | Preserves cached payload & headers on `304` | Evicts on missing `ETag` or error status |

## 3. Concurrency & Fan-Out Rules

- **D1 ledger parallelization:** Multi-query accuracy/track-record reads execute concurrently with `Promise.all` rather than sequential awaits, cutting tail latency on `/v1/accuracy` and `/v1/resorts/:slug/track-record`.
- **Cache fan-out:** Multi-resort routes (`/v1/dashboard`, `/v1/compare`) check L1 -> L2 -> L3 in parallel batches rather than serially per resort slug.
- **No fabricated numbers on partial outages:**
  - `/v1/dashboard` returns `200` with `unavailableSlugs` whenever at least one resort succeeds; returns `503` only if all resorts fail.
  - `/v1/compare` returns `200` with `X-Cirque-Unavailable-Slugs` header when a subset fails; returns `503` only when every requested resort fails.
- **Negative failure caching (2 minutes):** Upstream timeouts (e.g., Open-Meteo transient drops) are cached in L1/L2 for 2 minutes per slug so retry storms do not exhaust Worker subrequest quotas.

## 4. Client Rendering & Parsing Budgets

- **Apple:**
  - `CirqueTime` caches parsed ISO-8601 and Open-Meteo local hourly timestamps (`ParsedDateCache` count limits 1,024 / 2,048) and reuses `JSONEncoder`/`JSONDecoder` instances to eliminate per-frame formatter allocations.
  - Precompiled unit regexes prevent repeated regex compilation during list scrolling.
- **Android:**
  - `ResortForecastScreen` is decomposed into focused composables (`ResortForecastOverviewCards`, `ResortForecastHourlySection`, `ResortForecastDetailsSection`) with `remember`-stabilized derivations to minimize recomposition churn.
- **Web:**
  - Spotlight search runs local-first over the curated 40-resort catalog using `Set`/`Map` O(1) lookups before any network round-trip.
  - Map overlay controls are split into lazy/focused subcomponents (`map-layers-drawer`, `map-legend-footer`, `map-radar-bar`) to keep map interaction frames smooth.

## 5. Target SLO Budgets

| Operation | P50 Target | P95 Target | Hard Guardrail |
|---|---|---|---|
| `GET /v1/resorts` (L1/L2 hit or 304) | < 15 ms | < 45 ms | Never blocks on live NWP upstream |
| `GET /v1/resorts/:slug/forecast` (cached) | < 25 ms | < 80 ms | Falls back to <=12h R2 stale copy on upstream failure |
| `GET /v1/resorts/:slug/forecast` (cold live) | < 450 ms | < 1,500 ms | 2-min failure sentinel prevents thundering herd |
| Edge Quantile MLP inference (`@cirque/weather-core`) | < 2 ms | < 5 ms | Pure deterministic TS, zero external I/O |
| Web local-first Spotlight filter (40 resorts) | < 1 ms | < 3 ms | Zero blocking network request on keystroke |
