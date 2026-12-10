---
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
title: "Cirque — Open Mountain Weather Platform (v1)"
status: active
date: 2026-12-09
---

# Cirque — Product Contract & Unified Plan

## Summary
Cirque is a free, open-source, Apple-grade mountain weather forecasting platform built as a polyglot Turborepo + Bun + `portless` monorepo. It combines a Python ML and atmospheric downscaling engine (`apps/engine`), a Cloudflare Workers + D1 + R2 edge API (`apps/api`), a Bun/React/Tailwind/shadcn web app (`apps/web`), and a native multiplatform SwiftUI + WidgetKit app (`apps/apple`), launching with the Utah Wasatch as the proving ground while supporting global ski resorts.

## Problem Frame
Skiers who want reliable mountain snowfall forecasts currently face a choice between paid proprietary subscriptions (OpenSnow) or raw government model/station feeds (NWS, SNOTEL, raw GFS/HRRR) that mispredict mountain precipitation, snow-to-liquid ratios (SLR), and elevation-specific snow lines. Cirque provides a transparent, zero-cost, open-source alternative with multi-model consensus, learned SLR and bias correction, calibrated p10/p50/p90 uncertainty ranges, and live PowderBench-compatible accuracy scorecards.

## Requirements
- **R1 (Free Data Only):** Ingest exclusively free public meteorological data (Open-Meteo / AWS Open Data for ECMWF IFS/AIFS, NOAA HRRR/NBM/GFS, DWD ICON, GEM; USDA NRCS SNOTEL AWDB; NOAA NWS `api.weather.gov`).
- **R2 (Region-Agnostic Resort Model):** Support Base, Mid-Mountain, and Summit elevation bands, aspect/slope metadata, and linked SNOTEL/station references for Utah Wasatch resorts (Alta, Snowbird, Brighton, Solitude, Park City, Deer Valley, Snowbasin, Powder Mountain) and global showcase resorts (Chamonix, Niseko, Whistler, Jackson Hole, Revelstoke, St. Anton).
- **R3 (ML & Physics Engine):** Provide lapse-rate elevation downscaling, wet-bulb snow level, Kuchera-style SLR baseline, Random Forest + LightGBM SLR and precipitation bias-correction models with strict chronological seasonal splits, dynamic skill-weighted multi-model consensus (p10/p50/p90), PowderBench-compatible evaluation, and reproducible Colab GPU scripts (Earth2Studio / Alta-Collins deep training).
- **R4 (Cloudflare Edge API):** Serve `/v1/health`, `/v1/resorts`, `/v1/resorts/:slug/forecast`, `/v1/resorts/:slug/observations`, `/v1/compare`, and `/v1/accuracy` via Hono on Cloudflare Workers with R2/D1 caching and Cron triggers.
- **R5 (Web & Native Apple Apps):** Deliver a clean alpine web app (Bun + Vite + React 19 + Tailwind v4 + shadcn/ui + Recharts) and a native Swift 6 + SwiftUI multiplatform app (`CirqueCore`, `CirqueUI`, `CirqueApp`, `CirqueWidgets`) sharing one strict JSON contract.

## Key Decisions
- **K1:** `session-settled:` Brand & repo name **Cirque** (`andrew-bierman/cirque`, MIT license) — crisp alpine term nodding to Little Cottonwood's Cirque while remaining global.
- **K2:** `session-settled:` Polyglot **Turborepo + Bun workspaces + `portless`** monorepo with shared `packages/contracts` schemas and golden fixtures.
- **K3:** `session-settled:` Live deployment to Cloudflare Workers/Pages in v1; SwiftUI verified via GitHub Actions `macos-15` Xcode CI (`andrews-mac-mini-rex` unreachable from tagged Tailscale node).

## Scope Boundaries
- **In Scope:** End-to-end Wasatch + Global resort forecasts, ML SLR & bias-correction pipeline + Colab GPU notebooks, live Cloudflare API + Web deployment, SwiftUI multiplatform package + WidgetKit scaffolding, PowderBench-compatible accuracy scorecard.
- **Deferred:** Live human-written Daily Snow essays, production APNs push certificates, Apple App Store Connect / TestFlight upload.
