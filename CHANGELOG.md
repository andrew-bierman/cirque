# Changelog

All notable changes to Cirque are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
