# Architecture

### Full System Architecture

```mermaid
flowchart TB
  subgraph sources ["Free Data Sources"]
    hrrr["NOAA HRRR & NBM"]
    ecmwf["ECMWF IFS / AIFS"]
    global_nwp["GFS / GEFS / ICON / GEM"]
    obs["USDA SNOTEL & Utah MesoWest"]
    travel_feeds["UDOT / Caltrans / CDOT / WSDOT Travel Feeds"]
    terrain["USGS 3DEP Terrain"]
  end

  subgraph contracts ["Shared Contracts & Core"]
    pkg_contracts["@cirque/contracts (ForecastResponse, BandForecast, TravelCorridorResponse, AccuracyScorecard)"]
    pkg_weather["@cirque/weather-core (Terrain Physics, SLR, Storm Windows & Edge Quantile MLP Inference)"]
    pkg_uispec["@cirque/ui-spec (Cross-Platform Surface Specs, Contrast & Elevation Tokens)"]
  end

  subgraph ml ["ML Engine & Colab"]
    engine["apps/engine (Python, Herbie, Xarray, LightGBM + CatBoost + PyTorch)"]
    colab["Google Colab GPU Training"]
    weights["Edge Quantile MLP Weights (cirque-3.0-conus.json / cirque-3.2-global-residual.json)"]
    powderbench["Historical Verification & accuracy-scorecard.json"]
  end

  subgraph edge ["Cloudflare Edge & API (L1/L2/L3 Cache)"]
    cron["Cron Triggers (Forecasts, Travel Corridors & Verification)"]
    router["Regional NWP Router (CONUS / Europe / Japan / Global)"]
    api["apps/api (Elysia + Drizzle ORM on Cloudflare Workers, ETag/304 & In-Flight Coalescing)"]
    edge_cache[("Cloudflare Cache API (L2 Edge)")]
    d1[("Cloudflare D1 (cirque-db)")]
    r2[("Cloudflare R2 (cirque-forecasts)")]
  end

  subgraph clients ["Native, Web & AI Clients (Client ETag/304)"]
    apple["apps/apple (SwiftUI, Swift Charts, MapKit, WidgetKit, tvOS, watchOS, AppIntents)"]
    android["apps/android (Kotlin + Jetpack Compose + Material 3)"]
    web["apps/web (Bun + React + Recharts + MapLibre + Local-First Spotlight on Workers)"]
    mcp["apps/mcp (Read-only MCP Server + IDE/SDK Integrations)"]
  end

  hrrr --> engine
  ecmwf --> engine
  global_nwp --> engine
  obs --> engine
  terrain --> engine

  engine --> colab
  colab --> weights
  engine --> powderbench

  hrrr --> router
  ecmwf --> router
  global_nwp --> router

  cron --> api
  router --> api
  obs --> api
  travel_feeds --> api
  terrain --> api
  weights --> api
  powderbench --> api

  api <--> edge_cache
  api <--> d1
  api <--> r2

  pkg_contracts --> engine
  pkg_contracts --> pkg_weather
  pkg_contracts --> pkg_uispec
  pkg_contracts --> api
  pkg_contracts --> apple
  pkg_contracts --> android
  pkg_contracts --> web
  pkg_contracts --> mcp
  pkg_weather --> api
  pkg_uispec --> web

  api --> apple
  api --> android
  api --> web
  api --> mcp
```

### Multi-Tier Caching & Conditional Requests

Cirque layers four deterministic caches to keep edge latency low and offline behavior predictable without inventing fallback values. See [`performance-and-caching.md`](./performance-and-caching.md) for the full tiering specification, SLO budgets, and invalidation rules.

- **Client L0 (Apple / Android / Web / MCP):** Bounded LRU ETag/304 conditional caches (`If-None-Match`, 128 entries on native clients) plus in-flight `GET` coalescing on Web & MCP. Preserves auxiliary headers such as `X-Cirque-Unavailable-Slugs` across `304 Not Modified` responses.
- **Worker Memory L1:** Short-lived per-isolate LRU cache + in-flight promise deduplication for hot routes (`/v1/resorts`, `/v1/dashboard`, `/v1/resorts/search`, `/v1/travel/corridors`) and single-pass JSON serialization + ETag hashing.
- **Cloudflare Cache API L2:** Regional edge HTTP cache keyed by canonical URL + query parameters, avoiding redundant R2/D1 reads under burst traffic.
- **Persistent Storage L3 (R2 + D1):** R2 stores latest verified forecast payloads for up to 12 hours of stale-while-outage serving; D1 (`cirque-db`) stores `forecast_runs`, `forecast_ledger`, SNOTEL verification scores, and travel corridor snapshots queried in parallel.

### When a Feed Fails

Every number the API serves is modeled or measured. A failed feed never turns into an estimate.

| Feed | What the API answers |
|---|---|
| Open-Meteo | An unexpired copy, else a live forecast, else the last real one from R2 if it was made in the last 12 hours (`cacheStatus: "stale"`, `no-store`), else 503 `forecast_unavailable` with `Retry-After`. A failure is remembered for 2 minutes per resort in memory and the Cache API, never in R2. A forecast for a point on the map is never written to R2; its last real copy stays in the Cache API and memory for the same 12 hours. Only live forecasts are written to R2, `forecast_runs` or `forecast_ledger`. |
| SNOTEL | Saved readings under 24 hours old, else the station is named in `unavailableStations`. Fields a station did not report are named in `missing`. |
| NWS alerts | `status: "unavailable"` with any unexpired alerts saved in the last 12 hours. Resorts outside the US are `not_covered`. |
| Travel corridors | Cached corridor road/traction status from UDOT/Caltrans/CDOT/WSDOT with explicit `updatedAt` and source provenance; unavailable upstream feeds surface degraded status rather than fabricating open-road conditions. |

`/v1/dashboard` lists failed resorts in `unavailableSlugs`, and `/v1/compare` names them in `X-Cirque-Unavailable-Slugs`. Both answer 503 only when every resort fails.

The Apple and Android apps also keep their own saved copies. They show one older than 12 hours when nothing newer can be reached, always with its age.

### Forecast Track Record

`/v1/resorts/:slug/track-record` compares archived 24-hour mid-mountain forecasts with the snow that fell.

- It uses one forecast per local day: the one made nearest 6 AM, if that is within 3 hours. It returns the latest 14 checked days.
- A snow day is one where 2.5 cm or more was expected or observed. The headline counts how many snow days landed in the p10-p90 range, and needs at least 5 checked days.
- `truth` is `station` when the change in depth at a SNOTEL station was used, and `model_analysis` when no station reports there. Clients call only the first one measured.
- Forecasts archived before 2026-12-26 06:00 UTC are left out, because some were invented.
- Offline walk-forward hindcast calibration and storm contingency scoring (POD, FAR, CSI, bias ratio) can be audited via [`scripts/run-hindcast-backtest.ts`](../scripts/run-hindcast-backtest.ts).

### ML Training, Downscaling & Verification Pipeline

```mermaid
flowchart LR
  subgraph splits ["Chronological No-Leakage Splits"]
    train_split["2019-2023 Train"] --> val_split["2023-2024 Validation"] --> holdout_split["2024-2025 / 2025-2026 Unseen Holdout"]
  end

  subgraph features ["Feature Engineering"]
    feat_atmos["700hPa / 500hPa Lapse Rates, Wind Vector, RH"]
    feat_terrain["USGS 3DEP Elevation / Slope / Aspect"]
    feat_lake["Great Salt Lake Lake-Effect Signal"]
  end

  subgraph models ["Teacher Ensembles & Distilled Edge MLPs"]
    slr_head["Snow-to-Liquid Ratio (SLR) & Residual Teacher (CatBoost + LightGBM + XGBoost)"]
    bias_head["Distilled Quantile MLP + Mondrian Conformal Calibration"]
  end

  subgraph outputs ["Outputs & Continuous Verification"]
    weights_out["Edge Model JSONs (Exported to R2 & @cirque/weather-core)"]
    scorecard_out["Retrospective SNOTEL Scorecard (accuracy-scorecard.json)"]
    live_downscale["Live apps/api Ensemble + Terrain Downscaling"]
  end

  train_split --> features
  val_split --> features
  feat_atmos --> slr_head
  feat_atmos --> bias_head
  feat_terrain --> slr_head
  feat_terrain --> bias_head
  feat_lake --> slr_head
  feat_lake --> bias_head

  slr_head --> weights_out
  bias_head --> weights_out
  holdout_split --> scorecard_out
  slr_head --> scorecard_out
  bias_head --> scorecard_out
  weights_out --> live_downscale
```

| Package | Stack | Purpose |
|---|---|---|
| [`packages/contracts`](../packages/contracts) | TypeScript, Zod | Canonical forecast, resort, observation, alert, travel corridor, search, and accuracy schemas + golden fixtures |
| [`packages/weather-core`](../packages/weather-core) | TypeScript, Zod | Terrain downscaling physics, SLR/snow quality scoring, storm-window detection, and sub-5ms Edge Quantile MLP inference |
| [`packages/ui-spec`](../packages/ui-spec) | TypeScript, Zod, `@json-render/core` | Shared UI specification schemas, elevation-band snow palette, WCAG contrast validation, and surface primitives |
| [`apps/engine`](../apps/engine) | Python 3.12+, `uv`, CatBoost, LightGBM, PyTorch | Ingestion, physics downscaling, SLR/quantile ML training, historical SNOTEL/GHCN eval, Colab GPU scripts |
| [`apps/api`](../apps/api) | Cloudflare Workers, Elysia, Drizzle ORM, D1, R2 | Edge API (`/v1/resorts`, `/v1/forecast/point`, `/v1/resorts/search`, `/v1/travel/corridors`, `/v1/travel/corridors/:id`, `/v1/accuracy`, Cron) |
| [`apps/web`](../apps/web) | Bun, Vite 6, React 19, TanStack Router/Query/Table, Tailwind v4, Recharts, MapLibre GL | Responsive web application, keyboard shortcuts, local-first Spotlight search, Winter 3D terrain map, elevation-band storm waves & live accuracy dashboard |
| [`apps/apple`](../apps/apple) | Swift 6, SwiftUI, Swift Charts, MapKit, WidgetKit, AppIntents | Native iOS, iPadOS, macOS, tvOS, and watchOS suite (`CirqueCore`, `CirqueUI`, `CirqueWidgets`, `CirqueWatch`, `CirqueTV`, `CirqueApp`) with Liquid Glass, Live Activities & Siri Shortcuts |
| [`apps/android`](../apps/android) | Kotlin, Jetpack Compose, Material 3 | Native Android app with forecast, elevation-band snow, travel corridor visibility, storm-alert presets, and ETag/offline caching |
| [`apps/mcp`](../apps/mcp) | TypeScript, MCP SDK, Cloudflare Workers / stdio | Read-only Model Context Protocol server exposing forecasts, SNOTEL observations, and canyon travel corridors |
| [`integrations`](../integrations) | TypeScript, JSON, Markdown | Ready-to-use IDE & AI tool integrations (VS Code, Cursor, Windsurf, Claude Desktop, OpenAI, Gemini, xAI, Antigravity) |
