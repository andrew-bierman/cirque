# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Backcountry skiers, snowboarders, and resort riders checking storm timing, snow quality, wind hold risk, and elevation-band snowfall totals before choosing where and what elevation to ride.

## Product Purpose

Cirque combines six NWP feeds (`HRRR`, `NBM`, `ECMWF IFS`, `GFS`, `GEM`, `ICON`) with terrain slope/aspect and 700 hPa upper-air physics to produce calibrated `p10–p90` snowfall intervals, snow-to-liquid ratios, and elevation-band forecasts verified against `SNOTEL` and global `GHCN-Daily` stations.

## Positioning

Open-source (`GPL-3.0-or-later` code and model weights, `CC-BY-SA-4.0` datasets), zero-paid-API mountain forecasting running sub-5ms Quantile MLP inference in Cloudflare Workers with chronological holdout scoring (`2.70 cm` CONUS CRPS, `3.12 cm` Global CRPS).

## Operating Context

Used on phones with weak trailhead cell service (cached offline reads via `TanStack Query` + `Jotai` on Web, and local caches on native clients), on tablets/laptops for multi-day storm planning, and in dark or bright ambient light across Web (`cirque.ski`), iOS/iPadOS, macOS, Android, and MCP clients.

## Capabilities and Constraints

- **Core Surfaces**: Global Storm Dashboard, Resort & Backcountry Forecast (Base / Mid / Summit bands, 24h–7d hourly explorer, 7d–14d daily outlook, SNOTEL & upper-air telemetry, and ski-access travel corridor road/traction/closure status via `/v1/travel/corridors/:id`), 3D Snow-Line Map, Multi-Resort Compare, device-local Powder Alerts (in-app flags only, no push notifications: custom 24h snowfall and powder score rules on Web and Android, a separate rule model on Apple; rules are not synced across devices), Model Accuracy Ledger, and a per-resort Forecast Track Record (recent 24h forecasts beside the snow that fell).
- **Data Sources**: Free public feeds only (`Open-Meteo`, `USDA NRCS SNOTEL AWDB`, `NOAA NWS api.weather.gov`, `NOAA GHCN-Daily`, and public DOT travel feeds from `UDOT`, `Caltrans`, and `CDOT`).
- **Platform Parity**: Web (`apps/web`), API (`apps/api`), Shared Zod Contracts (`packages/contracts`), Shared UI Spec (`packages/ui-spec`), Weather Core (`packages/weather-core`), Python ML Engine (`apps/engine`), Native SwiftUI (`apps/apple`), Native Android (`apps/android`), and MCP Server (`apps/mcp`).

## Brand Commitments

- **Name**: Cirque (`cirque.ski`)
- **Voice**: Direct, mountain-literate, plainspoken — explain physics and uncertainty without hype or meta labels like "In Plain English".
- **Visual Restraint**: Forecast totals, elevation-band splits, and `p10–p90` intervals lead; navigation and chrome stay single-row and unobtrusive.

## Evidence on Hand

- Chronological holdout runs (`apps/engine/experiments/leaderboard.md`, `apps/engine/experiments/runs/`): `Cirque-3.0-Edge-CONUS` (`models/cirque-3.0-conus.json`, `2.70 cm` CRPS / `4.29 cm` MAE / `80.4%` 80% coverage on unseen `2025–26` holdout) and `Cirque-3.2-Edge-Global-Residual` (`models/cirque-3.2-global-residual.json`, `3.12 cm` CRPS / `4.71 cm` MAE / `81.3%` 80% coverage on `15,074`-storm holdout, promoted in PR #334).
- Live D1 verification ledger (`GET /v1/accuracy/live-summary`).

## Product Principles

1. **Ranges over single numbers**: Pair every expected snowfall (`p50`) with its calibrated `p10–p90` interval and model agreement.
2. **Elevation bands first**: Separate Base, Mid, and Summit temperatures, snow lines, and snow quality on every forecast.
3. **One job per control**: Keep top navigation single-row, switch resorts via `Search ⌘K` or overview screens, and avoid duplicate controls in headers.
4. **Verifiable claims**: Back every accuracy figure with zero-leakage holdout runs and live station scoring.
5. **Never invent a number**: Say when a forecast was made, show a missing reading as missing, and only rule out alerts that were checked. An old forecast always carries its age.

## Accessibility & Inclusion

Follow `prefers-color-scheme` light/dark appearance by default, support keyboard navigation (`⌘K` search, arrow-key hourly scrubbing), use `aria-pressed`/`aria-selected` on segmented controls, and keep contrast readable across all surfaces.
