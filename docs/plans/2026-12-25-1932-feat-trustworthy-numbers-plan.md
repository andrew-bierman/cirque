---
title: "Cirque: Numbers a Skier Can Trust - Plan"
type: feat
date: 2026-12-25
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Cirque: Numbers a Skier Can Trust - Plan

## Goal Capsule

- **Objective:** A skier never mistakes a made-up, old or missing number for real conditions, and can see how well Cirque has done at their mountain.
- **Means:** Stop serving invented data (KTD1, KTD2), show age and gaps on every client (KTD3, KTD6), and add a per-resort track record (KTD5).
- **Authority hierarchy:** Requirements R1-R15 win on behavior, KTD1-KTD7 on mechanism. `AGENTS.md` applies to every unit.
- **Stop conditions:** Stop and report if a change needs a D1 migration, a secret, signing, a new Cloudflare binding or a write to production data, or if an installed app could no longer read a response.
- **Execution profile:** Five stacked PRs, each branched from the one before. PR1 is based on `main`.
- **Finisher:** `ce-work` implements, runs `ce-code-review`, and leaves every PR open, reviewed and green. The builder merges NOTHING and never turns on auto-merge. Any merge to `main` deploys the API and website, cuts a release and, for `apps/apple`, uploads to TestFlight, so each merge waits for the owner's yes.

---

## Product Contract

### Summary

When its weather feed fails, Cirque invents a storm and serves it as a forecast. When a snow station is silent, it invents a snow depth under that station's real name.
This plan removes both, shows the age and gaps of real data on every client, and adds a track record: recent forecasts for this mountain beside what was measured.

### Problem Frame

Read at `6f763e1` (v1.5.49), which contains #505.

- `buildFallbackForecast` (`packages/weather-core/src/forecast.ts`) seeds a storm from a hash of slug and date, credits real models, and can declare a powder day. Clients show only a dot or a footer word. `putCachedForecast` then writes it over the last real copy in the bucket once that is 90 minutes old.
- `buildFallbackStationObservation` (`snotel.ts`) returns 95 cm plus 28 cm per 1000 m, stamped now. In `parseStationPayload` a missing depth becomes 0, temperature -4.0, and a missing 24 h lookback "0 new snow".
- `routes/alerts.ts` answers `alerts: []` for no alerts, for NWS unreachable with nothing cached, and for countries NWS does not cover. Web then says "No active NWS winter weather advisories". Apple and Android hide failures.
- Web, iPhone and Android never show when a forecast was made. On iPhone and Mac, bundled sample numbers have no label until the first load ends, and sample stations show under real names offline.
- The E2E for `/forecast/alta.md` makes the dev server call the production API, because `src/server.ts` passes no origin to `buildLlmPageDocument`. `e2e/live/qa-walkthrough.spec.ts` defaults to production. No E2E runs the production build.

### Requirements

**Real data or none**

- R1. A forecast response holds model output, or the request fails as unavailable. It never holds generated weather.
- R2. When models cannot be reached, the last real forecast is served for up to 12 hours after it was made, marked as old.
- R3. A station shows readings only if it reported snow depth in the last 24 hours. Other missing values are marked missing, never zero or typical.
- R4. An alerts answer says whether it is current, could not be checked, or is not covered. Known unexpired alerts stay visible when the feed is down; expired ones never show.
- R5. Rankings list resorts with no current forecast as unavailable, never as 0.

**What people see**

- R6. Every forecast screen says when the forecast was made, in resort time, with its age. Old data has a worded banner.
- R7. No client says or implies "no alerts" unless the answer is current.
- R8. Bundled sample data is labeled from the first frame and never appears as a station reading.
- R9. Native apps show a saved forecast with its age at once, then replace it. Optional requests never delay the forecast.

**Track record**

- R10. A resort page shows up to 14 recent days of 24 h forecasts (low, expected, high) beside the measured amount, says how many snow days landed in range, and names the kind of measurement. Under 5 checked days it says so and gives no score.
- R11. Every archived forecast is scored within a day of its window closing, for every catalog resort.

**Accessibility and proof**

- R12. Each web chart has a text summary and data table, and light-theme warning text meets 4.5:1.
- R13. Every resort on the Android map can be found and selected with TalkBack or a keyboard.
- R14. Apple map pins have a 44 pt target.
- R15. E2E runs the built website and real API Worker together, stubbing only third-party feeds. No test can call a production host.

### Key Decisions

- **Fail honestly instead of estimating.** (planner's proposal) Clients already have an error state with Retry. Governs R1, R2.
- **Add a per-resort track record.** (planner's proposal) Today only overall totals are shown. Governs R10.
- **Count snow days apart from dry days.** (planner's proposal) Dry days would flatter the score. Governs R10.

### Acceptance Examples

- AE1. Covers R1, R2. Feed down: a forecast made 5 h ago returns 200 with `cacheStatus: "stale"` and its own `generatedAt`; one made 13 h ago returns 503 `forecast_unavailable`. The page says "Weather models could not be reached. Made 2:00 AM MST (5 h ago)" with Retry.
- AE2. Covers R3. One of two stations is silent: the answer lists one and names the other in `unavailableStations`. Depth with no reading 24 h ago has `missing: ["snow24hCm"]`, shown as a dash.
- AE3. Covers R4, R7. NWS down, nothing saved: `status: "unavailable"` and no all-clear on any screen. Niseko: `not_covered`.
- AE4. Covers R10. 14 checked days, 4 of them snow days, 3 in range: "3 of 4 snow days landed in the forecast range." 3 checked days: "Not enough checked forecasts yet."

### Success Criteria

- With every feed failing, no screen shows a number that was not measured or modeled.

### Scope Boundaries

- Fixed by #505: UDOT filters, station time zones, chart time labels, terrain elevation, and keeping fallback forecasts out of the ledger.
- Out: purging or rescoring production rows, cache lifetimes, bundle splitting, `apps/engine`, new feeds, push notifications, shipping the watch app, store and release workflows.

### Open Questions

Deferred. Build with the default.

- How old may a forecast be? Default: 12 hours.
- Purge or rescore ledger rows from before v1.5.49, which include invented forecasts and station times hours off? Default: leave them and `/v1/accuracy/live-summary`; the track record ignores them.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **`generateResortForecast` throws `ForecastUnavailableError`; `getOrFetchForecast` decides what to serve.** Order: unexpired copy, live, last real bucket copy inside the 12 h limit marked `stale`, then 503 with `Retry-After` and `no-store`. Remember a failure per key for 2 minutes, as `FALLBACK_TTL_MS` does now, to spare upstream. Only live results reach the bucket, D1 runs or the ledger. Stored copies marked `fallback` count as missing, also in native caches. `buildFallbackForecast` moves to a test-support export.
- KTD2. **Station gaps are additive.** `SnotelObservation.missing` (optional field names) and `ObservationsResponse.unavailableStations` (optional). Old numeric fields keep a number, because installed apps cannot decode null.
- KTD3. **One status vocabulary in `packages/contracts`.** Optional `AlertsResponse.status`: `current`, `unavailable`, `not_covered`; absent means unknown, not current. Optional `DashboardResponse.unavailableSlugs`. `/v1/compare` stays an array and names gaps in an exposed `X-Cirque-Unavailable-Slugs` header. Enums and stored keys do not change; stored objects only gain optional fields. Regenerate golden fixtures and mirror them into `CirqueCore/Resources`.
- KTD4. **E2E swaps the network, not the code.** A test-only Worker entry calls `createApp({ fetchFn })`; `fetchFn` sends each known feed host to a local stub and rejects any other. Its own `wrangler` config is local-only, with no production IDs and a temp state folder. The site is really built, with `VITE_API_URL` set to the local Worker.
- KTD5. **The track record reads existing tables.** `GET /v1/resorts/:slug/track-record` joins `forecast_ledger` to `verification_scores` for 24 h mid-mountain windows issued after a constant, `2026-12-26T06:00:00Z`. One row per resort-local day: the forecast issued nearest 06:00, within 3 hours. A snow day has 2.5 cm or more, forecast (p50) or measured. `truth` is `station` with a SNOTEL station, else `model_analysis`, because those rows are scored against Open-Meteo's own past snowfall and must not be called measured.
- KTD6. **Clients derive one source state from the response.** Web in one helper, Apple by extending `ForecastSource`, Android in the view model. Views never test `cacheStatus`.
- KTD7. **A test that asserted invented data now asserts its absence.** Update it in the same PR with an equal or stronger check. Never delete, skip or loosen a test.

### Assumptions

- A shell `VITE_API_URL` overrides `apps/web/.env.production`. U4 proves it from the stub's request log.
- Installed apps can read `stale`: it is already in the contract and the Apple enum.

### Risks & Dependencies

| Risk | Mitigation |
| --- | --- |
| Installed apps meet a 503 before new clients ship | They already show Retry or a saved copy; run their current suites against the new answers |
| More rows and resorts pass the Worker's per-run request limit | Count requests in a test, record them in the PR, keep refresh and scoring independent |
| `web-e2e-live` uses real feeds and now fails when they do | Correct behavior. Rerun once, then report |

If a release lands while the stack is open, rebase and leave version numbers alone. Preview deployments are for the owner: check on the local stack or in CI, never against a deployed address.

### Sources

- `forecast-pipeline.test.ts` and the #349 cases in `api.test.ts` assert today's fallback (KTD7).

---

## Implementation Units

### PR1: The API tells the truth

Waits on: nothing.

### U1. Real, last known, or unavailable forecasts

- **Goal:** AE1 holds on forecast, point, compare and dashboard routes.
- **Requirements:** R1, R2, R5
- **Dependencies:** none
- **Files:** `packages/weather-core/src/forecast.ts`, `packages/contracts/src/forecast.ts`, `apps/api/src/{pipeline/service,storage/cache,scheduled}.ts`, `apps/api/src/routes/{forecast,point-forecast,compare,dashboard}.ts`, `apps/api/tests/`
- **Approach:** Per KTD1 and KTD3. One failed resort must not fail a ranking; all failed returns 503. In `scheduled.ts`, refresh stations even when that forecast fails.
- **Test scenarios:**
  - AE1, just under and over 12 h, for HTTP 500, 429, timeout, empty hours and bad JSON.
  - In workerd, a failure after 90 minutes leaves the stored object byte-identical.
  - A stored `fallback` copy is ignored.
  - Two requests within 2 minutes of a failure make one upstream call.
  - Dashboard with 3 failing resorts ranks 37 and lists 3.
- **Verification:** No non-test code reaches `buildFallbackForecast`.

### U2. Stations report only what they measured

- **Goal:** AE2 holds.
- **Requirements:** R3
- **Dependencies:** none
- **Files:** `packages/weather-core/src/snotel.ts`, `packages/contracts/src/observations.ts`, `apps/api/src/pipeline/service.ts`, `apps/api/src/routes/observations.ts`, tests
- **Approach:** Per KTD2. Delete `buildFallbackStationObservation`. On failure serve saved readings under 24 h old by `observedAt`, else list stations as unavailable.
- **Test scenarios:** Feed down with and without saved readings; one silent station of two; depth without temperature; no 24 h point; a last reading 30 h old; a resort with no stations.
- **Verification:** `snotel.ts` holds no typical-value defaults.

### U3. Alerts say what they know

- **Goal:** AE3 holds, and MCP passes it on.
- **Requirements:** R4, R7
- **Dependencies:** none
- **Files:** `packages/contracts/src/alerts.ts`, `apps/api/src/routes/alerts.ts`, `apps/api/src/storage/cache.ts`, `apps/mcp/src/server.ts`, `apps/mcp/tests/`, `.github/workflows/mcp.yml`
- **Approach:** Keep the last answer 12 h for outages only; `updatedAt` is when NWS was last reached. MCP says that `unavailable` and `not_covered` are not all-clear. Run the MCP workflow on `apps/api/**` and `packages/**` too, testing tools against the real API app.
- **Test scenarios:** NWS 500, timeout and bad JSON, each with a saved active alert, a saved expired alert and nothing; Niseko; a real empty answer is `current`; the MCP result for each.
- **Verification:** The route never omits `status`.

### PR2: The website shows it, and E2E proves it

Waits on: PR1 to be open and green; it must merge first.

### U4. A real local stack for E2E

- **Goal:** One command runs the built site, the real Worker and stubbed feeds.
- **Requirements:** R15
- **Dependencies:** U1, U2, U3
- **Files:** new `apps/api/tests/e2e/worker.ts`, `apps/api/wrangler.e2e.toml`, `apps/web/e2e/stack/`, `apps/web/playwright.stack.config.ts`; `apps/web/src/server.ts`, `src/lib/llm-content.ts`, `e2e/live/qa-walkthrough.spec.ts`, `.github/workflows/ci.yml`
- **Approach:** Per KTD4. Stub Open-Meteo, SNOTEL, NWS, UDOT and Caltrans with recorded shapes and times relative to now; tests can switch each to 500, slow or malformed. Machine-readable pages follow `getEnvApiBaseUrl`; the dev server never falls back to production. The live suite refuses `cirque.ski` and fixture data.
- **Test scenarios:**
  - JavaScript off: `/forecast/alta` HTML holds the stub's snowfall.
  - Search, open a resort, change band and units, save, reload, find it on Compare.
  - Warm the cache, fail Open-Meteo, see AE1's banner; age the copy past 12 h, see unavailable; restore, Retry, recover.
  - NWS down, Niseko, and a silent station each show their own words.
  - `/forecast/alta.md` holds the stub's numbers.
  - A removed asset reloads the page once.
- **Verification:** The stub log shows no unknown host. A new CI job runs it.

### U5. Age, gaps and alerts on the web

- **Goal:** R3-R7 hold on every web route.
- **Requirements:** R3, R4, R5, R6, R7
- **Dependencies:** U4
- **Files:** in `apps/web/src`: new `lib/data-source.ts`, `lib/{use-app-queries,fixtures}.ts`, `components/{app-main-content,resort-header,snowpack-card,telemetry-panels,dashboard-rankings-list,compare-view,map-overlays}.tsx`; `e2e/states.spec.ts`
- **Approach:** Per KTD6. Put "Made 2:00 AM MST (5 h ago)" near the headline with `formatResortTime`. Unavailable resorts stay last as "No current forecast". Stations show their reading time.
- **Test scenarios:** Each alert and station state; a saved alert in an outage shows "last checked"; age updates without reload; powder alerts skip unavailable resorts; axe passes.
- **Verification:** Review web visual captures in both themes.

### U6. Charts readable without sight

- **Goal:** R12 holds.
- **Requirements:** R12
- **Dependencies:** U5
- **Files:** `snowfall-chart.tsx`, `atmospheric-chart.tsx`, `elevation-profile-chart.tsx`, `model-comparison.tsx`, one shared table component, `index.css`
- **Approach:** Replace fixed `role="img"` labels with a computed sentence (total, range, peak hour) and a "Show data table" control. Add a darker amber for text only.
- **Test scenarios:** Summary and table match chart data for each horizon, metric and unit; the table opens and closes by keyboard; axe passes at 390 and 1280 px in both themes, including amber on tints.
- **Verification:** Every chart label holds numbers.

### PR3: Track record

Waits on: PR2 to be open and green; it must merge first.

### U7. Scoring that keeps up

- **Goal:** R11 holds.
- **Requirements:** R11
- **Dependencies:** U1
- **Files:** `apps/api/src/services/ledger-scorer.ts`, `apps/api/src/scheduled.ts`, `apps/api/tests/{ledger-scorer,workers.integration}.test.ts`
- **Approach:** A run scores the 50 newest rows while each cron adds about 60, and retries unscorable rows forever. Take 200, newest first, from the last 10 days, with batched inserts. Also refresh the ten US resorts no refresh group covers.
- **Test scenarios:** Three simulated days over the catalog leave no scorable row older than 24 h; unscorable rows block nothing; each slug refreshes once per run; a scoring failure loses no forecast.
- **Verification:** The PR states rows written, rows scored and requests per run.

### U8. Track record on API, web and MCP

- **Goal:** R10 and AE4 hold on the web.
- **Requirements:** R10
- **Dependencies:** U4, U6, U7
- **Files:** new `packages/contracts/src/track-record.ts`, `apps/api/src/routes/track-record.ts`, `apps/web/src/components/track-record-card.tsx`; `apps/api/src/app.ts`, `forecast-view.tsx`, `apps/mcp/src/server.ts`, fixtures
- **Approach:** Per KTD5. Draw each day as a range with a mark for the amount that fell, with U6's table. For `station`, note that settling and wind can lower measured depth change. For `model_analysis`, say it is not a measurement. Add a read-only `get_resort_track_record` tool.
- **Test scenarios:** AE4; 8 overlapping forecasts in a day give one row; a daylight-saving day; rows before the constant are ignored; an all-dry fortnight gives no snow-day score; D1 down shows unavailable, not zero; stack E2E with seeded local D1 checks sentence, rows and note.
- **Verification:** Sentence, chart and table come from one response.

### PR4: Apple

Waits on: PR3 to be open and green; it must merge first. Its merge uploads a TestFlight build.

### U9. Honest states on Apple platforms

- **Goal:** R3-R9 hold on every Apple device.
- **Requirements:** R3, R4, R6, R7, R8, R9
- **Dependencies:** U1, U2, U3
- **Files:** `CirqueCore/{Models,ResortStore,ForecastDiskCache,WatchPresentation,TVDashboardModel}.swift`, `CirqueUI/{ResortDetailView,DashboardView,AccuracyView}.swift`, `Tests/`
- **Approach:** Per KTD6, with the wording in `WatchPresentation.swift`. `alerts` carries its status. `currentObservations` returns nothing for sample slugs. `loadInitialData` reads the disk cache first and applies results inside its `for await` loop, keeping the revision guards. `alertMatches` skips `fallback` entries.
- **Test scenarios:** Core: each state, old JSON without new fields, a stalled optional request. UI, with `StubAPIServer` able to fail or stall a route: offline first launch says "Sample data"; an old forecast shows its age; the three alert states read differently; switching resorts mid-load never mixes data.
- **Verification:** `swift test` and iOS and tvOS UI tests pass in CI; review Apple visual QA screens.

### U10. Track record and reachable pins

- **Goal:** R10 and R14 hold on Apple.
- **Requirements:** R10, R14
- **Dependencies:** U8, U9
- **Files:** new `CirqueUI/TrackRecordSection.swift`; `ResortDetailView.swift`, `ResortMapView.swift`, `CirqueCore/{Models,CirqueAPIClient}.swift`, tests
- **Approach:** Swift Charts, standard styling. Give pins a 44 pt frame and `contentShape`; keep their look.
- **Test scenarios:** Golden fixture decodes; under 5 days; no snow days; VoiceOver reads the sentence and each day; a tap near a pin's edge selects it.
- **Verification:** `bun run check:swiftui-hig` passes.

### PR5: Android

Waits on: PR4 to be open and green; it must merge first.

### U11. Honest states and a faster first screen

- **Goal:** R3-R9 hold on Android.
- **Requirements:** R3, R4, R5, R6, R7, R9
- **Dependencies:** U1, U2, U3
- **Files:** `CirqueModels.kt`, `CirqueApiClient.kt`, `ForecastDiskCache.kt`, `CirqueViewModel.kt`, `ResortForecastScreen.kt`, `MountainsScreen.kt`, tests
- **Approach:** Per KTD6. Show the saved forecast first, publish and save the fresh one on arrival, then merge the rest. Decode off the main thread. A late cache read never overwrites fresh data.
- **Test scenarios:** Slow alerts do not delay the forecast; failed alerts say "could not be checked"; a saved copy shows its age, then is replaced; a missing value is a dash; an old `fallback` file is ignored.
- **Verification:** `CirqueViewModel*Test` suites pass.

### U12. Accessible map, track record and an emulator run

- **Goal:** R10, R13 and R15 hold on Android.
- **Requirements:** R10, R13, R15
- **Dependencies:** U8, U11
- **Files:** `MapScreen.kt`, new `TrackRecordCard.kt`, `app/build.gradle.kts`, new `app/src/androidTest/`, `ci.yml`
- **Approach:** Overlay a focusable 48 dp node per visible pin with name, 24 h snow and selected state, plus a list of the region's resorts. Draw "no data" apart from "no snow"; they look the same today. Add an `e2e` build type from `release` (shrunk, debug-signed, local base URL) and run it on a CI emulator against MockWebServer.
- **Test scenarios:** On the emulator: search, open a forecast, change units, relaunch offline and see its age, pick a map resort by spoken name, open the track record. Unit: pins stay tappable after zoom.
- **Verification:** The emulator job passes on the shrunk build.

---

## Verification Contract

| Check | Command |
| --- | --- |
| Lint, types, unit, workerd | `bun run lint && bun run typecheck && bun run test && bun run test:workers` |
| Web E2E | `bun run test:e2e` and new `bun run test:e2e:stack` (U4) |
| Web visuals | `bun run qa:visual:web` |
| MCP, in `apps/mcp` | `npm ci --ignore-scripts && npm run typecheck && npm test && npm run test:worker` |
| Apple and Android | CI jobs `Apple SwiftUI (macOS 15)`, `Android Jetpack Compose`, and U12's emulator job |

A skipped job is not evidence. Record the tested SHA in each PR.

### Polish checklist

- Web at 390, 768 and 1440 wide, light and dark: no clipping, sideways scroll or layout shift.
- Loading, empty, old, unavailable and offline have the same short words on every client.
- Times name the resort's zone. Long names and large text do not break cards.
- Color is never the only sign of old data.

## Definition of Done

- R1-R15 are met, and each acceptance example has a named automated test.
- Five stacked PRs are open and green on their final commits, with a completed `ce-code-review` and no unresolved P0-P2 finding. None is merged.
- `CHANGELOG.md`, `PRODUCT.md`, `docs/architecture.md` and OpenAPI describe the new behavior.
- Abandoned attempts and debug output are gone from the diff.
- The final report lists the PRs in merge order, what each ships, and the defaults used.
