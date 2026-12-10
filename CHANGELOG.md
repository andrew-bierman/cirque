# Changelog

All notable changes to Cirque are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Web forecast preview screenshot in `assets/cirque-web-preview.png` and `README.md`.
- GitHub YAML issue templates (`bug_report.yml`, `feature_request.yml`), updated pull request template, and Dependabot configuration (`npm`, `uv`, `github-actions`).
- TestFlight & App Store documentation links in `README.md`.
- This `CHANGELOG.md`.

### Changed
- Scrubbed legacy UI copy and internal CSS/component comments to keep branding consistent across web and documentation.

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
