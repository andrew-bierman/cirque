# Architecture

### Full System Architecture

```mermaid
flowchart TB
  subgraph sources ["Free Data Sources"]
    hrrr["NOAA HRRR & NBM"]
    ecmwf["ECMWF IFS / AIFS"]
    global_nwp["GFS / GEFS / ICON / GEM"]
    obs["USDA SNOTEL & Utah MesoWest"]
    travel_feeds["UDOT / Caltrans / CDOT Travel Feeds"]
    terrain["USGS 3DEP Terrain"]
  end

  subgraph contracts ["Shared Contracts & Core"]
    pkg_contracts["@cirque/contracts (ForecastResponse, BandForecast, TravelCorridorResponse, AccuracyScorecard)"]
    pkg_weather["@cirque/weather-core (Terrain Physics & Edge Quantile MLP Inference)"]
    pkg_uispec["@cirque/ui-spec (Cross-Platform Surface Specs & Schemas)"]
  end

  subgraph ml ["ML Engine & Colab"]
    engine["apps/engine (Python, Herbie, Xarray, LightGBM + CatBoost + PyTorch)"]
    colab["Google Colab GPU Training"]
    weights["Edge Quantile MLP Weights (cirque-3.0-conus.json / cirque-3.2-global-residual.json)"]
    powderbench["Historical Verification & accuracy-scorecard.json"]
  end

  subgraph edge ["Cloudflare Edge & API"]
    cron["Cron Triggers (Forecasts, Travel Corridors & Verification)"]
    router["Regional NWP Router (CONUS / Europe / Japan / Global)"]
    api["apps/api (Elysia + Drizzle ORM on Cloudflare Workers, incl. /v1/travel/corridors/:id)"]
    d1[("Cloudflare D1 (cirque-db)")]
    r2[("Cloudflare R2 (cirque-forecasts)")]
  end

  subgraph clients ["Native, Web & AI Clients"]
    apple["apps/apple (SwiftUI + Swift Charts + MapKit + WidgetKit for macOS / iOS / iPadOS)"]
    android["apps/android (Kotlin + Jetpack Compose + Material 3)"]
    web["apps/web (Bun + React + Recharts + MapLibre + shadcn/ui on Cloudflare Workers)"]
    mcp["apps/mcp (Read-only MCP Server for Claude / AI Clients)"]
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

### When a Feed Fails

Every number the API serves is modeled or measured. A failed feed never turns into an estimate.

| Feed | What the API answers |
|---|---|
| Open-Meteo | An unexpired copy, else a live forecast, else the last real one from R2 if it was made in the last 12 hours (`cacheStatus: "stale"`, `no-store`), else 503 `forecast_unavailable` with `Retry-After`. A failure is remembered for 2 minutes per resort in memory and the Cache API, never in R2. A forecast for a point on the map is never written to R2; its last real copy stays in the Cache API and memory for the same 12 hours. Only live forecasts are written to R2, `forecast_runs` or `forecast_ledger`. |
| SNOTEL | Saved readings under 24 hours old, else the station is named in `unavailableStations`. Fields a station did not report are named in `missing`. |
| NWS alerts | `status: "unavailable"` with any unexpired alerts saved in the last 12 hours. Resorts outside the US are `not_covered`. |

`/v1/dashboard` lists failed resorts in `unavailableSlugs`, and `/v1/compare` names them in `X-Cirque-Unavailable-Slugs`. Both answer 503 only when every resort fails.

The Apple and Android apps also keep their own saved copies. They show one older than 12 hours when nothing newer can be reached, always with its age.

### Forecast Track Record

`/v1/resorts/:slug/track-record` compares archived 24-hour mid-mountain forecasts with the snow that fell.

- It uses one forecast per local day: the one made nearest 6 AM, if that is within 3 hours. It returns the latest 14 checked days.
- A snow day is one where 2.5 cm or more was expected or observed. The headline counts how many snow days landed in the p10-p90 range, and needs at least 5 checked days.
- `truth` is `station` when the change in depth at a SNOTEL station was used, and `model_analysis` when no station reports there. Clients call only the first one measured.
- Forecasts archived before 2026-12-26 06:00 UTC are left out, because some were invented.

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
| [`packages/weather-core`](../packages/weather-core) | TypeScript, Zod | Terrain downscaling physics, snow quality scoring, and sub-5ms Edge Quantile MLP inference |
| [`packages/ui-spec`](../packages/ui-spec) | TypeScript, Zod, `@json-render/core` | Shared UI specification schemas and surface primitives |
| [`apps/engine`](../apps/engine) | Python 3.12+, `uv`, CatBoost, LightGBM, PyTorch | Ingestion, physics downscaling, SLR/quantile ML training, historical SNOTEL/GHCN eval, Colab GPU scripts |
| [`apps/api`](../apps/api) | Cloudflare Workers, Elysia, Drizzle ORM, D1, R2 | Edge API (`/v1/resorts`, `/v1/forecast/point`, `/v1/resorts/search`, `/v1/travel/corridors`, `/v1/travel/corridors/:id`, `/v1/accuracy`, Cron) |
| [`apps/web`](../apps/web) | Bun, Vite 6, React 19, TanStack Router/Query/Table, Tailwind v4, Recharts, MapLibre GL | Responsive web application, Winter 3D terrain map &amp; live accuracy dashboard |
| [`apps/apple`](../apps/apple) | Swift 6, SwiftUI, Swift Charts, MapKit, WidgetKit | Native iOS 18, iPadOS 18, and macOS 15 app (`CirqueCore`, `CirqueUI`, `CirqueWidgets`) |
| [`apps/android`](../apps/android) | Kotlin, Jetpack Compose, Material 3 | Native Android app with forecast, travel corridor visibility, and cached offline support |
| [`apps/mcp`](../apps/mcp) | TypeScript, MCP SDK, Cloudflare Workers / stdio | Read-only Model Context Protocol server exposing forecasts, SNOTEL observations, and canyon travel corridors |
