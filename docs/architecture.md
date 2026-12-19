# Architecture

### Full System Architecture

```mermaid
flowchart TB
  subgraph sources ["Free Data Sources"]
    hrrr["NOAA HRRR & NBM"]
    ecmwf["ECMWF IFS / AIFS"]
    global_nwp["GFS / GEFS / ICON / GEM"]
    obs["USDA SNOTEL & Utah MesoWest"]
    terrain["USGS 3DEP Terrain"]
  end

  subgraph contracts ["Shared Contracts"]
    pkg_contracts["@cirque/contracts (ForecastResponse, BandForecast, ModelBreakdown, AccuracyScorecard)"]
  end

  subgraph ml ["ML Engine & Colab"]
    engine["apps/engine (Python, Herbie, Xarray, LightGBM + Random Forest)"]
    colab["Google Colab GPU Training"]
    weights["model_weights.json"]
    powderbench["Historical Verification & accuracy-scorecard.json"]
  end

  subgraph edge ["Cloudflare Edge & API"]
    cron["Cron Trigger (0 */3 * * *)"]
    router["Regional NWP Router (CONUS / Europe / Japan / Global)"]
    api["apps/api (Elysia + Drizzle ORM on Cloudflare Workers)"]
    d1[("Cloudflare D1 (cirque-db)")]
    r2[("Cloudflare R2 (cirque-forecasts)")]
  end

  subgraph clients ["Native & Web Clients"]
    apple["apps/apple (SwiftUI + Swift Charts + MapKit + WidgetKit for macOS / iOS / iPadOS)"]
    web["apps/web (Bun + React + Recharts + MapLibre + shadcn/ui on Cloudflare Workers)"]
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
  terrain --> api
  weights --> api
  powderbench --> api

  api <--> d1
  api <--> r2

  pkg_contracts --> engine
  pkg_contracts --> api
  pkg_contracts --> apple
  pkg_contracts --> web

  api --> apple
  api --> web
```

### ML Training, Downscaling & Verification Pipeline

```mermaid
flowchart LR
  subgraph splits ["Chronological No-Leakage Splits"]
    train_split["2019-2023 Train"] --> val_split["2023-2024 Validation"] --> holdout_split["2024-2025 Unseen SNOTEL Holdout"]
  end

  subgraph features ["Feature Engineering"]
    feat_atmos["700hPa / 500hPa Lapse Rates, Wind Vector, RH"]
    feat_terrain["USGS 3DEP Elevation / Slope / Aspect"]
    feat_lake["Great Salt Lake Lake-Effect Signal"]
  end

  subgraph models ["Dual-Head Models (Random Forest + LightGBM)"]
    slr_head["Snow-to-Liquid Ratio (SLR) Model"]
    bias_head["Local Precipitation Bias Correction Model"]
  end

  subgraph outputs ["Outputs & Continuous Verification"]
    weights_out["model_weights.json (Exported to apps/api)"]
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
| [`packages/contracts`](../packages/contracts) | TypeScript, Zod | Canonical forecast, resort, observation, alert, search, and accuracy schemas + golden fixtures |
| [`apps/engine`](../apps/engine) | Python 3.12+, `uv`, LightGBM, scikit-learn | Ingestion, physics downscaling, SLR/bias ML training, historical SNOTEL eval, Colab GPU scripts |
| [`apps/api`](../apps/api) | Cloudflare Workers, Elysia, Drizzle ORM, D1, R2 | Edge API (`/v1/resorts`, `/v1/forecast/point`, `/v1/resorts/search`, `/v1/accuracy`, Cron) |
| [`apps/web`](../apps/web) | Bun, Vite 6, React 19, TanStack Router/Query/Table, Tailwind v4, Recharts, MapLibre GL | Responsive web application, Winter 3D terrain map &amp; live accuracy dashboard |
| [`apps/apple`](../apps/apple) | Swift 6, SwiftUI, Swift Charts, MapKit, WidgetKit | Native iOS 18, iPadOS 18, and macOS 15 app (`CirqueCore`, `CirqueUI`, `CirqueWidgets`) |
