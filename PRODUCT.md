# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Backcountry skiers, snowboarders, and resort riders checking storm timing, snow quality, wind hold risk, and elevation-band snowfall totals before choosing where and what elevation to ride.

## Product Purpose

Cirque combines four NWP feeds (`HRRR`, `NBM`, `ECMWF IFS`, `GFS`) with terrain slope/aspect and 700 hPa upper-air physics to produce calibrated `p10–p90` snowfall intervals, snow-to-liquid ratios, and elevation-band forecasts verified against `SNOTEL` and global `GHCN-Daily` stations.

## Positioning

Open-source (`GPL-3.0-or-later` code and model weights, `CC-BY-SA-4.0` datasets), zero-paid-API mountain forecasting running sub-5ms Quantile MLP inference in Cloudflare Workers with chronological holdout scoring (`2.76 cm` CONUS CRPS, `3.49 cm` 24h Global CRPS).

## Operating Context

Used on phones with weak trailhead cell service (cached offline reads via `TanStack Query` + `Jotai`), on tablets/laptops for multi-day storm planning, and in dark or bright ambient light across Web (`cirque.ski`), iOS/iPadOS, and macOS.

## Capabilities and Constraints

- **Core Surfaces**: Global Storm Dashboard, Resort & Backcountry Forecast (Base / Mid / Summit bands, 24h–7d hourly explorer, 7d–14d daily outlook, SNOTEL & upper-air telemetry), 3D Snow-Line Map, Multi-Resort Compare, and Model Accuracy Ledger.
- **Data Sources**: Free public feeds only (`Open-Meteo`, `USDA NRCS SNOTEL AWDB`, `NOAA NWS api.weather.gov`, `NOAA GHCN-Daily`).
- **Platform Parity**: Web (`apps/web`), API (`apps/api`), Shared Zod Contracts (`packages/contracts`), Python ML Engine (`apps/engine`), and Native SwiftUI (`apps/apple`).

## Brand Commitments

- **Name**: Cirque (`cirque.ski`)
- **Voice**: Direct, mountain-literate, plainspoken — explain physics and uncertainty without hype or meta labels like "In Plain English".
- **Visual Restraint**: Forecast totals, elevation-band splits, and `p10–p90` intervals lead; navigation and chrome stay single-row and unobtrusive.

## Evidence on Hand

- Chronological `2024–25` holdout runs (`apps/engine/experiments/leaderboard.md`, `apps/engine/experiments/runs/`): CONUS 3 km HRRR `edge_model_v3.json` (`2.76 cm` CRPS / `4.38 cm` MAE) and Global Multi-Horizon `edge_model_global_v5.json` (`3.49 cm` 24h CRPS / `4.08 cm` 24–72h CRPS).
- Live D1 verification ledger (`GET /v1/accuracy/live-summary`).

## Product Principles

1. **Ranges over single numbers**: Pair every expected snowfall (`p50`) with its calibrated `p10–p90` interval and model agreement.
2. **Elevation bands first**: Separate Base, Mid, and Summit temperatures, snow lines, and snow quality on every forecast.
3. **One job per control**: Keep top navigation single-row, switch resorts via `Search ⌘K` or overview screens, and avoid duplicate controls in headers.
4. **Verifiable claims**: Back every accuracy figure with zero-leakage holdout runs and live station scoring.

## Accessibility & Inclusion

Follow `prefers-color-scheme` light/dark appearance by default, support keyboard navigation (`⌘K` search, arrow-key hourly scrubbing), use `aria-pressed`/`aria-selected` on segmented controls, and keep contrast readable across all surfaces.
