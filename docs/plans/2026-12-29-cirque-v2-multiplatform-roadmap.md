# Cirque v2 Multi-Platform & Forecasting Roadmap

**Date:** 2026-12-29
**Status:** Active Execution Plan
**Principle:** Every number Cirque displays is measured or physically/statistically modeled—never fabricated during an outage.

## 1. Platform Parity Matrix

| Capability | Web (`apps/web`) | Apple (`apps/apple`) | Android (`apps/android`) | MCP / Integrations |
|---|---|---|---|---|
| 40-resort forecast & elevation bands | Shipped (storm-wave timeline + elevation bands) | Shipped (iOS/iPadOS/macOS) | Expanding (`#741` elevation-band parity) | Expanding (`#750` schema parity) |
| Conditional ETag/304 caching | Shipped + in-flight coalescing | Shipped (128-entry actor LRU) | Shipped (128-entry synchronized LRU) | Shipped (`apps/mcp`) |
| Travel corridors (UDOT/CDOT/Caltrans/WSDOT) | Shipped | Shipped (`TravelCorridorCard`) | Shipped + accessibility hardening | Expanding (`#750`) |
| Storm-alert rules & presets | Shipped (`powder-alerts`) | Shipped (`PowderAlertNotifications`) | Expanding (`#741` rule presets) | Read-only alerts tool |
| Ambient / glance surfaces | Keyboard shortcuts + Spotlight | Expanding (`#747` tvOS stormboard, watchOS Smart Stack, Lock Screen widgets, `#754` AppIntents) | Deferred: Android Wear/Widgets post-Play launch | VS Code / Cursor / Claude / Gemini / OpenAI / xAI |
| Store distribution | Cloudflare Workers (live) | App Store live (`id6845799056`) | Deferred on Bierman Collective Play Console account (`#409`) | Registry & extension packages |

## 2. Forecasting & Verification Tracks

### 2.1 Shared Domain Physics (`@cirque/weather-core` & `@cirque/contracts`)
- **Snow-to-Liquid Ratio (SLR) & Snow Quality (`#746`):** Kuchera-style temperature profile SLR estimation, snow character classification (`blower`, `powder`, `packed`, `wet`, `mixed`), and freezing-level elevation margins relative to base/mid/summit bands.
- **Multi-Day Storm Window Detection (`#746`):** Deterministic pulse segmentation (onset, peak snow rate, taper, cumulative snow, wind-hold risk, and wind-loading cues) shared cleanly between API, Web, and downstream evaluation scripts.

### 2.2 Continuous Hindcast Calibration (`apps/engine` & `scripts/run-hindcast-backtest.ts`)
- **Python ML Hygiene (`#742`):** Strict NaN/empty-series guards, deterministic seeds across CatBoost/LightGBM/PyTorch training pipelines, and expanded pytest edge-case coverage.
- **Walk-Forward Contingency Metrics (`#760`):** Track Probability of Detection (POD / hit rate), False Alarm Ratio (FAR), Critical Success Index (CSI), and wet/dry frequency bias on verified SNOTEL snow days (`>= 2.5 cm`) alongside P10-P90 conformal interval coverage.
- **Regional Model Coverage:** Expand post-processing residuals beyond CONUS (HRRR/NBM) to better calibrate Alpine (ICON/ECMWF) and Hokkaido (GSM/ECMWF) marine-layer storms once sufficient station observations accumulate.

## 3. Native & Web Experience Tracks

### 3.1 Apple Ecosystem Deepening (`#747`, `#748`, `#749`, `#754`)
- **tvOS (`CirqueTV`):** Ambient kiosk stormboard mode with deterministic auto-cycling storm leaders, burn-in-safe pixel shifts, and Siri Remote focus navigation.
- **watchOS (`CirqueWatch`) & Widgets (`CirqueWidgets`):** Lock-screen accessory widgets (`accessoryCircular`, `accessoryRectangular`, `accessoryInline`), Smart Stack snow/corridor glances, and battery-aware timeline reload policies.
- **Siri & AppIntents (`CirqueAppIntents`):** Voice-first queries for resort snow forecasts, top storm leaders, and canyon road conditions backed by pure `CirqueShortcutsModel` spoken formatters.
- **Offline & Sync Resilience (`#749`):** Bounded disk cache eviction, corrupt-cache auto-recovery, deterministic iCloud KVS conflict resolution, and expanded `cirque://` deep links.

### 3.2 Android Polish & Play Store Readiness (`#741`)
- Achieve full feature parity with Apple on storm-alert rule presets, elevation-band snow breakdown, and Jetpack Compose accessibility semantics (`contentDescription`, heading roles, state descriptions).
- Maintain shrunk-build Android E2E emulator coverage in CI so the app is submission-ready as soon as the Bierman Collective Play Console account is provisioned (`#409`).

### 3.3 Web Accessibility, Performance & Regression Nets (`#743`, `#751`, `#753`, `#755`)
- **WCAG AA/AAA Token Auditing (`#753`):** Automated relative-luminance contrast checks in `@cirque/ui-spec` covering light and dark elevation-band and severity palettes.
- **ARIA & Reduced-Motion Hardening (`#743`):** Modal/drawer focus trapping and focus restoration, `prefers-reduced-motion` guards, and keyboard-only parity across all core routes.
- **Client Library Optimization (`#751`) & E2E Coverage (`#755`):** Single-pass reductions and `Set`/`Map` lookups across `apps/web/src/lib/`, protected by Playwright suites for keyboard shortcuts, storm-wave timelines, and accessibility landmarks.

## 4. Infrastructure, CI & Ecosystem Hygiene (`#744`, `#750`, `#756`)

- **API/MCP Contract Hardening (`#744`):** Uniform error envelopes (`400`/`404`/`503`), strict `ETag`/`Vary`/`Cache-Control` assertions, and zero-flake contract tests.
- **Static Platform QA (`#756`):** Fast static SwiftUI HIG and Android Compose accessibility/allocation checks running in CI with least-privilege GitHub Actions permissions and dependency caching.
- **AI & IDE Integrations (`#750`):** Keep MCP server schemas, VS Code extension, Cursor/Windsurf/Claude Desktop configs, and OpenAI/Gemini/xAI SDK tool definitions locked in sync with Cirque API v1.
