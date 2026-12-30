# Changelog

All notable changes to Cirque are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- iCloud preference sync works on iPhone and iPad: the TestFlight archive now signs the key-value store entitlement, which earlier iOS builds were missing (#825).
- The API never invents weather. When the models cannot be reached it serves the last real forecast for up to 12 hours, marked `stale`, then answers 503 `forecast_unavailable`. A failed refresh no longer overwrites the last real forecast.
- Station observations hold only what a station reported in the last 24 hours. Unreported fields are named in `missing` and silent stations in `unavailableStations`.
- Alerts carry a `status`: `current`, `unavailable` (the National Weather Service could not be checked) or `not_covered`. Known unexpired alerts stay visible during an outage; expired ones are never shown.
- Rankings list resorts with no current forecast in `unavailableSlugs` (`/v1/dashboard`) or the `X-Cirque-Unavailable-Slugs` header (`/v1/compare`) instead of ranking an invented one.
- MCP tools say when an answer is old, incomplete or not an all-clear.
- The Apple and Android apps show when each forecast was made, name resorts with no current forecast, draw unreported readings as a dash, and only say there are no alerts when alerts were checked in the last hour. A saved forecast appears at once while a new one loads. A forecast invented by an older API is never shown.

### Added
- Forecast track record: `GET /v1/resorts/:slug/track-record`, a card on Web, Apple and Android, and an MCP tool put up to 14 recent 24-hour forecasts beside the snow that fell.
- Android map pins can be reached and chosen with TalkBack or a keyboard, and the map can be shown as a list. Apple map pins have a 44 pt target.
- Custom powder alerts on Web (Dashboard) and Android (bell in the top bar): device-local rules (not synced, in-app flags only, no push notifications) that flag resorts meeting a 24h snowfall and powder score threshold at mid-mountain, sharing `PowderAlertRuleSchema` in `packages/contracts`. Rules are bounded: 0-200 cm snowfall, 0-10 score, ids up to 64 characters, at most 20 rules; stored rules above 200 cm are clamped to 200 cm, other invalid stored entries are dropped individually, and Add is disabled with a visible message at 20 rules.
- Android checks dashboard leaders plus Compare results loaded this session; Web's compare feed covers the whole catalog, so Android can match fewer resorts until the Compare tab has been opened.
- Powder alert parity groundwork: the MCP server gains a stateless `evaluate_powder_alerts` tool (rules in, matching resorts out), and `CirqueCore` gains `PowderAlertContractRule` / `PowderAlertContract` (Codable wire rule, evaluator with the contract's test vectors, lenient decoding of `UserStateV1.powderAlertRules` (oversized snowfall clamped to 200, other bad entries dropped), conversion to the in-app rule). Not yet done: the Apple Powder Alerts screen still uses its own per-band rule model and `cirque.alertRules` storage, and rules do not sync across devices until an API endpoint exists.

## [1.1.2] - 2026-12-19

### Changed
- Reworked TestFlight CI (`.github/workflows/testflight.yml`) to use App Store Connect API automatic signing only (`-allowProvisioningUpdates`, PR #343).

## [1.1.1] - 2026-12-19

### Changed
- Streamlined `README.md` and moved detailed architecture, benchmark tables, and forecasting methodology into `docs/` (PR #340).

## [1.1.0] - 2026-12-19

### Added
- Keyless UDOT ArcGIS & NWS feeds for Little Cottonwood Canyon (`SR-210`) and Big Cottonwood Canyon (`SR-190`) travel corridors (PR #339).

## [1.0.40]–[1.0.57] - 2026-12-16 to 2026-12-19

### Added
- Trained and promoted `Cirque-3.2-Edge-Global-Residual` (`3.1218 cm` CRPS) on the 10-winter Global ARCO-ERA5 v6 dataset (PR #334), alongside ML research benchmarks for ACI regional recalibration, LCMQR global conformal, 3-family global teacher, multi-horizon global, 2D SWE × wet-bulb Mondrian conformal, pivotal-score Mondrian CQR / zero-inflated hurdle, and a Canada live D1 coverage audit (PRs #297, #299, #301, #318, #320, #323, #326, #329, #332).
- Added non-mocked live Playwright QA walkthrough tests (`apps/web`) executed against a local Cloudflare Workers API instance (PR #336).
- Added offline forecast disk caching and dashboard limit parity to the Android Jetpack Compose app (`apps/android`, PR #322).

### Changed & Fixed
- Bound global `fetch` in the travel router with a `User-Agent` header for Caltrans feeds and added a `workerd` travel corridor integration test (PR #293).
- Reconciled MCP README (`https://mcp.cirque.ski/mcp`), App Store station/storm counts, and roadmap docs with regression tests (PR #295).
- Pinned `react-doctor` in root `devDependencies` and skipped release-branch PR CI with `[skip ci]` while preserving main merge CI (PR #303).
- Fixed the dedicated `/about` page route, NWS alert end-time handling, unknown resort forecast `404` responses, and dashboard All-tab filtering (PR #316).
- Updated GitHub Actions (`actions/setup-java`, `actions/setup-node`, `astral-sh/setup-uv`, `gradle/actions`, `actions/upload-artifact`) and `ruff` in `apps/engine` (PRs #310–#315).

## [1.0.39] - 2026-12-16

### Added
- `Cirque-3.0-Edge-CONUS` (`cirque-3.0-conus.json`) and `Cirque-3.0-Edge-Global` (`cirque-3.0-global.json`) conformal quantile models plus `Cirque-3.1-MH` multi-horizon routing (48h/72h CONUS).
- 40-resort global catalog across 5 macro-regions, automated 3-hour D1 SNOTEL verification ledger (`/v1/accuracy/live-summary`, `/v1/accuracy/ledger`), and trace `p10` clamping.
- Keyless travel corridor API (`/v1/travel/corridors`, `donner-pass-i80` with coalesced R2-backed Caltrans District 3 refresh, `little-cottonwood-canyon`, `big-cottonwood-canyon`, and `i-70-vail-pass`).
- Full TanStack Start SSR web app on `cirque.ski` with 3D MapLibre GL terrain, Playwright E2E suite, and `.md`/`.json` LLM-native endpoints.
- Stateless Cloudflare Workers MCP server (`https://mcp.cirque.ski/mcp`) and AI platform integration manifests.
- Native Apple apps (iOS, iPadOS, macOS, watchOS, tvOS) with TestFlight & App Store Connect submission (`v1.0.2` submitted for review 2026-12-15), plus Android Jetpack Compose app.
- Automated SemVer bump & release workflow across workspace manifests.

### Changed
- Unified canonical `Cirque-3.0` model identity and `@cirque/contracts` benchmark counts across API, web, and documentation, and aligned homepage verification copy with the live D1 ledger.

## [0.2.0] - 2026-12-10

### Added
- Chronological 2019–2025 USDA NRCS SNOTEL + Open-Meteo ERA5 ML pipeline (`apps/engine`) with LightGBM + Random Forest SLR and precipitation bias models and out-of-sample PowderBench-compatible verification.
- 32-resort global catalog across 5 macro-regions plus on-the-fly `/v1/forecast/point` forecasts worldwide and 15-day extended outlooks.
- Data-oriented meteorological charts on Web (Recharts) and Apple platforms (Swift Charts), alongside OpenTopoMap/OSM Leaflet maps with RainViewer radar and native `MapKit` snow pins.
- Single-row `TopBar` with `⌘K` resort search, unit-aware storm briefings, and WCAG-verified light/dark contrast.
- Light and dark Cirque app icons across web, Apple `Assets.xcassets`, and `README.md`, plus system and ML pipeline Mermaid diagrams.

## [0.1.0] - 2026-12-09

### Added
- Initial Cirque monorepo with shared TypeScript/Zod schemas and golden fixtures (`packages/contracts`).
- Python ML & physics downscaling engine (`apps/engine`), Cloudflare Workers Edge API with D1/R2 (`apps/api`), React web app (`apps/web`), and native SwiftUI app (`apps/apple`).
- Continuous Integration workflows, `CONTRIBUTING.md`, `SECURITY.md`, and `CODE_OF_CONDUCT.md`.
