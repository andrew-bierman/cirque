<p align="center">
  <img src="assets/cirque-icon.png" width="128" alt="Cirque" />
</p>

# Cirque

[![Cirque CI](https://github.com/andrew-bierman/cirque/actions/workflows/ci.yml/badge.svg)](https://github.com/andrew-bierman/cirque/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Live Web App](https://img.shields.io/badge/Live-cirque.ski-0284c7)](https://cirque.ski)
[![Edge API](https://img.shields.io/badge/API-api.cirque.ski-f38020)](https://api.cirque.ski/v1/health)
[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/andrew-bierman/cirque/blob/main/apps/engine/colab/multi_station_joint_quantile_train.ipynb)

**Cirque** is a free, open-source mountain weather and snowfall forecast app using multi-model NWP consensus, learned snow-to-liquid ratio (SLR) and precipitation bias correction, calibrated `p10–p90` uncertainty intervals, and historical SNOTEL verification.

- **Live Web App:** https://cirque.ski
- **Live Edge API:** https://api.cirque.ski/v1/health
- **Read-only MCP:** [Cloudflare Worker, local setup, and tools](apps/mcp/README.md)

---

## Preview

<p align="center">
  <img src="assets/cirque-web-preview.png" alt="Cirque web forecast dashboard showing elevation bands, storm briefing, hourly timeline, and multi-model NWP consensus" width="100%" />
</p>

| Winter 3D Terrain &amp; Layers Drawer | SNOTEL Verification &amp; Storm Replay |
| :---: | :---: |
| <img src="assets/cirque-map-winter-3d.png" alt="FATMAP-style Winter 3D terrain map with Aspect, Live Snow Line, Slope Angle, and collapsible Layers drawer" width="100%" /> | <img src="assets/cirque-accuracy-replay.png" alt="Real USDA SNOTEL verification scorecard and historical storm replay" width="100%" /> |

<p align="center">
  <img src="assets/cirque-landing-preview.png" alt="Cirque Elevation Ascent homepage and live 48-hour storm leaders" width="85%" />
</p>

---

## Features

- **15-Day Snow Forecasts:** Hourly and daily outlooks across Base, Mid-Mountain, and Summit elevation bands with no subscriptions or paywalls.
- **Global Coverage (40 Curated Resorts + Any Peak Worldwide):** Pre-configured across 5 macro-regions (**Utah Wasatch**, **North America**, **Europe**, **Japan**, **Southern Hemisphere**) plus on-demand `/v1/forecast/point` forecasts via Open-Meteo Geocoding.
- **Regional High-Resolution NWP Routing:**
  - **CONUS (US):** ECMWF IFS, NOAA HRRR (3 km), NOAA NBM (2.5 km), NOAA GFS
  - **Canada:** ECMWF IFS, MSC GEM Regional (2.5 km), NOAA GFS, DWD ICON
  - **Europe:** ECMWF IFS, DWD ICON, Météo-France AROME/ARPEGE (2.5 km), NOAA GFS
  - **Japan:** ECMWF IFS, JMA MSM/GSM (5 km), NOAA GFS, DWD ICON
  - **Southern Hemisphere:** ECMWF IFS, DWD ICON, NOAA GFS
- **Mountain Weather Reports & 3D Terrain Maps:** Short-Term (0–48h), Extended (Days 3–7+), and SNOTEL/NWS Advisory briefings alongside 3D MapLibre GL terrain (Winter 3D, Slope Angle, Aspect, Live Snow Line) and RainViewer radar on Web, plus SwiftUI `MapKit` snow-pin maps on iOS and macOS.
- **Zero Paid Weather APIs:** Built on free public weather sources (Open-Meteo / AWS Open Data, USDA NRCS SNOTEL AWDB, NOAA `api.weather.gov`, RainViewer).

---

## ML Benchmarks & Experiment Tracking

All runs use SHA-256 dataset manifests, chronological seasonal splits (zero future leakage), and Leave-Region-Out cross-validation across **792 mountain stations** (`506` US SNOTEL + `286` global GHCN-Daily across `5` macro-regions) and **197,350 storm rows** (`26,728` `Cirque-3.0` holdout storms). Tracked runs and phase plans live in the [Experiment Leaderboard](apps/engine/experiments/leaderboard.md) and [ML Roadmap](apps/engine/experiments/ROADMAP.md).

### Research, White Paper & Open Artifacts (`Cirque-2` / `CirqueBench`)

- **Technical White Paper:** [Cirque: Physics-Informed Conformal Distillation for Sub-200 KB Mountain Snowfall Post-Processing](docs/research/cirque-mountain-snowfall-paper.md) (also readable at [`cirque.ski/research`](https://cirque.ski/research))
- **Engineering Overview:** [How Cirque Forecasts Mountain Snow](docs/research/how-cirque-works.md)
- **MCP & AI Platform Store Kit:** [Claude, OpenAI, Cursor, VS Code, Windsurf/OpenCode/Antigravity & MCP Registry](docs/integrations/ai-platforms-and-stores.md) (plus `/llms.txt` and `.md`/`.json` on every `cirque.ski` route)
- **Hugging Face Datasets (`CirqueBench`, `CC-BY-SA-4.0`):** [andrewbierman/cirque-snotel-hrrr-3km](https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km)
- **Hugging Face Model Weights (`Cirque-3`, `GPL-3.0-or-later`):** [andrewbierman/cirque-1-edge](https://huggingface.co/andrewbierman/cirque-1-edge) (`Cirque-3.0-Edge-CONUS` / `cirque-3.0-conus.json`, `Cirque-3.0-Edge-Global` / `cirque-3.0-global.json`)
- **Unseen Winter `2025–26` & Operational NOAA NBM `2.5 km` (`11,654` storms, `506` SNOTEL stations, `169` days):** `Cirque-3.0-Edge-CONUS` achieves **`2.70 cm` CRPS** (`4.29 cm` MAE, `80.4%` coverage, `40.4%` `>= 30 cm` coverage), beating `Cirque-2.4-Edge-CONUS`, `NOAA NBM 2.5 km` (`6.26 cm` CRPS, `7.49 cm` MAE, `35.2%` coverage), `HRRR ASNOW` (`5.45 cm`), `HRRR Kuchera` (`5.61 cm`), `EMOS` (`3.00 cm`), and `LQR` (`2.85 cm`) — see [scientific_benchmark_conus_c30.md](apps/engine/experiments/scientific_benchmark_conus_c30.md) and [CITATION.cff](CITATION.cff).
- **Global ARCO-ERA5 Holdout (`CirqueBench-Global-v5`, `286` stations, `106,275` rows, `15,074` `2024–25` holdout storms):** `Cirque-3.0-Edge-Global` achieves **`3.15 cm` CRPS** (`4.75 cm` MAE, `81.6%` coverage on `v5`; `3.31 cm` CRPS, `4.97 cm` MAE, `80.9%` coverage on `v4`), beating `Cirque-2.3-Edge-Global` and `Raw ERA5` (`5.75 cm`) — see [scientific_benchmark_global_v6_c30.md](apps/engine/experiments/scientific_benchmark_global_v6_c30.md).

<details>
<summary>Reading the weather feeds, mountain physics, and ML metrics</summary>

- **Weather Feeds (Inputs & Ground Truth):** `HRRR` (`3 km`, NOAA US short-range), `NBM` (`2.5 km`, NOAA National Blend of Models), `ECMWF IFS` (`9 km`, European global model), `GFS` (`13 km`, NOAA global model), and `ERA5-Land` (historical reanalysis). Real snow-stake measurements come from `SNOTEL` (Western US mountain sensors) and `GHCN-Daily` (global stations).
- **Mountain Snow Physics:** `SWE` is liquid water inside snow; `SLR` (Snow-to-Liquid Ratio) measures fluffiness (`15:1` powder vs `7:1` dense snow, with `Kuchera` as the classic temperature baseline). `700 hPa` (~`10,000 ft`) inside the `DGZ` (Dendritic Growth Zone, `-12°C` to `-18°C`) grows light crystal flakes, while `orographic lift` / `rain shadow` capture windward dumping vs downwind drying.
- **Accuracy Scores:** `p10 / p50 / p90` are low-end, median, and upside snowfall quantiles. `MAE` is the average miss in cm (lower is better). `CRPS` scores the full `p10–p90` range rather than one point (lower is better). `80% Cov` measures how often real snowfall lands inside `p10–p90` (target `80%`; raw NWP hits ~`21%`). `Brier 12"` scores yes/no big-storm probability calls (`0.000` is perfect).
- **Edge Inference:** Heavy `CatBoost + LightGBM` ensembles trained on Colab GPUs are distilled into a `171 KB` (`v4`) or `122 KB` (`global_v6`) Quantile MLP JSON with split-conformal calibration, running in `< 5 ms` in pure TypeScript on Cloudflare Workers.

</details>

### Phase 9–11: `Cirque-2.0` Full-Season NOAA NBM `2.5 km` & `Cirque-2.3` Global ARCO-ERA5 (`286` Stations)

| Model | Dataset | MAE (cm) | CRPS (cm) | 80% Cov |
|---|---|---:|---:|---:|
| **`Cirque-3.0-Edge-CONUS`** (`cirque-3.0-conus.json`) | Unseen `2025–26` (`11,654` storms, `506` stns) | **4.29** | **2.70** | **80.4%** |
| Operational `NOAA NBM 2.5 km` | Unseen `2025–26` (`11,654` storms, `169` days) | 7.49 | 6.26 | 35.2% |
| **`Cirque-3.0-Edge-Global`** (`cirque-3.0-global.json`) | `CirqueBench-Global-v5` (`15,074` holdout, `286` stns) | **4.75** | **3.15** | **81.6%** |
| Raw `ERA5` | `CirqueBench-Global-v4` (`11,886` holdout) | 6.78 | 5.75 | 25.4% |

### Phase 7: Global Multi-Horizon Mountain Snow Benchmark (`global_mountain_era5_v3`)

Evaluated on `global_mountain_era5_v3` across 5 global mountain regions (North America, Europe/Alps, Japan, Nordics, and Southern Hemisphere):

| Model / Horizon | MAE (cm) | CRPS (cm) | 80% Cov |
|---|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v6`, 24h)** | **5.04** | **3.46** | **79.5%** |

`edge_model_global_v6.json` is live in Cloudflare R2 for non-US global resorts (with `edge_model_global_v5.json` -> `edge_model_global_v4.json` fallback), paired with `edge_model_v4.json` (`2.61 cm` CRPS / `4.13 cm` MAE on CONUS 3 km HRRR).

### Phase 6: 487-Station 3km NOAA HRRR Benchmark (10 States, 79,421 Storms)

Evaluated on [`snotel_hrrr_3km_v3`](apps/engine/experiments/datasets/snotel_hrrr_3km_v3.json) (`79,421` storm rows across `487` USDA NRCS SNOTEL stations in `10` Western US states (`CA`, `CO`, `ID`, `MT`, `NM`, `NV`, `OR`, `UT`, `WA`, `WY`) paired with 3 km NOAA HRRR forecasts; `47,527` train / `15,961` val / `15,933` `2024–25` chronological holdout storms, run [`run-20261213-055514-hrrr3km-p6`](apps/engine/experiments/runs/run-20261213-055514-hrrr3km-p6.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Distilled Quantile MLP (`edge_model_v4`)** | **4.13** | **6.14** | **-1.09** | **2.61** | **0.0214** | **80.8%** |
| Cirque Physics-18 Distilled Residual MLP | 4.12 | 6.16 | -1.10 | 2.60 | 0.0220 | 81.2% |
| Cirque Teacher Ensemble (CatBoost+LGBM 18-feat) | 4.11 | 6.13 | -1.10 | 2.59 | 0.0217 | 81.4% |
| Cirque EdgeModelV3 (LGBM+Conformal) | 4.66 | 6.78 | -0.54 | 3.30 | 0.0274 | 81.8% |
| NOAA HRRR 3km + Kuchera (raw) | 6.80 | 10.07 | +2.52 | 5.47 | 0.0543 | 20.8% |

`edge_model_v4.json` is live in Cloudflare R2 for US resorts (with `edge_model_v3.json` fallback), paired with `edge_model_global_v6.json` for non-US global resorts.

### Phase 5: Global Multi-Horizon Mountain Snow Benchmark (`20,004` Storms, `24h / 48h / 72h`)

Evaluated on [`global_mountain_era5_v2`](apps/engine/experiments/datasets/global_mountain_era5_v2.json) (`20,004` multi-horizon storm rows across `62` mountain stations in North America, Europe/Alps, Japan, Nordics, and S. Hemisphere; `15,110` train / `2,813` val / `2,081` `2024–25` holdout, run [`run-20261213-033100-global-p5`](apps/engine/experiments/runs/run-20261213-033100-global-p5.json) on NVIDIA L4):

| Model / Horizon | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v5`, 24h)** | **5.05** | **10.04** | **-1.21** | **3.49** | **0.0328** | **79.2%** |
| ERA5 Snowfall (raw baseline, 24h) | 6.48 | 11.73 | -4.89 | 6.09 | 0.0346 | 11.5% |
| **Cirque Global Quantile MLP (`edge_model_global_v5`, 24–72h all)** | **5.96** | **11.23** | **-2.18** | **4.08** | **0.0534** | **79.8%** |
| ERA5 Snowfall (raw baseline, 24–72h all) | 7.67 | 13.04 | -5.11 | 6.93 | 0.0658 | 14.8% |
| ERA5 + Kuchera (global baseline, 24–72h all) | 10.49 | 18.05 | +2.82 | 8.78 | 0.1139 | 17.8% |

`edge_model_global_v5.json` (`121,952` bytes) is live in Cloudflare R2 for non-US global resorts (with `edge_model_global_v4.json` fallback), paired with `edge_model_v3.json` (`2.76 cm` CRPS / `4.38 cm` MAE on CONUS 3 km HRRR, run [`run-20261213-003649-hrrr3km-p3b`](apps/engine/experiments/runs/run-20261213-003649-hrrr3km-p3b.json)).

### Phase 4: Global Multi-Continent Mountain Snow Benchmark (5 Regions, 5,453 Storms)

Evaluated on [`global_mountain_era5_v1`](apps/engine/experiments/datasets/global_mountain_era5_v1.json) (`5,453` storm rows across North America, Europe/Alps, Japan, Nordics, and Southern Hemisphere; `4,084` train / `842` val / `527` `2024–25` holdout, run [`run-20261213-025354-global-p4`](apps/engine/experiments/runs/run-20261213-025354-global-p4.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v4`)** | 5.06 | 10.74 | **-2.08** | 3.58 | 0.0320 | **78.6%** |
| **Cirque Global LightGBM Quantile (18-feature)** | **4.96** | 10.99 | -2.29 | **3.49** | 0.0316 | 81.6% |
| **Cirque Global CatBoost MultiQuantile (18-feature)** | 5.04 | **10.71** | -2.11 | 3.52 | **0.0310** | 77.4% |
| ERA5 Snowfall (raw baseline) | 6.64 | 12.75 | -5.44 | 6.31 | 0.0327 | 10.8% |
| ERA5 + Kuchera (global baseline) | 7.01 | 13.19 | -2.57 | 6.35 | 0.0453 | 13.9% |

`edge_model_global_v4.json` (`121,907` bytes) is live in Cloudflare R2 for non-US global resorts, paired with `edge_model_v3.json` (`2.76 cm` CRPS / `4.38 cm` MAE on CONUS 3 km HRRR, run [`run-20261213-003649-hrrr3km-p3b`](apps/engine/experiments/runs/run-20261213-003649-hrrr3km-p3b.json)).

### Phase 3a: 197-Station 3km NOAA HRRR Benchmark (8 States, 33,522 Storms)

Evaluated on [`snotel_hrrr_3km_v2`](apps/engine/experiments/datasets/snotel_hrrr_3km_v2.json) (`33,522` storm rows across `197` USDA NRCS SNOTEL stations in `8` Western US states (`CA`, `CO`, `ID`, `MT`, `OR`, `UT`, `WA`, `WY`) paired with 3km NOAA HRRR forecasts; `20,127` train / `6,632` validation / `6,763` chronological holdout storms, run [`run-20261212-072358-hrrr3km-p3a`](apps/engine/experiments/runs/run-20261212-072358-hrrr3km-p3a.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque PyTorch Quantile MLP (CUDA)** | 4.46 | 6.73 | -1.43 | **2.85** | 0.0266 | **80.8%** |
| **Cirque Physics-18 Residual MLP (CUDA)** | 4.50 | 6.69 | -1.16 | 2.85 | **0.0255** | 80.7% |
| **Cirque CatBoost MultiQuantile (18-feature)** | **4.43** | **6.48** | -0.87 | 3.33 | 0.0256 | 97.3% |
| **Cirque EdgeModelV3 (LGBM + Conformal)** | 5.02 | 7.28 | **-0.56** | 3.52 | 0.0317 | 81.1% |
| NOAA HRRR 3km + Kuchera (raw) | 7.19 | 10.61 | +2.82 | 5.76 | 0.0607 | 21.6% |
| NOAA HRRR 3km 10:1 (raw) | 7.34 | 11.48 | +2.73 | 5.90 | 0.0652 | 20.9% |
| NOAA HRRR 3km ASNOW (raw) | 7.40 | 11.05 | +3.04 | 5.92 | 0.0628 | 20.5% |

`EdgeModelV3` exports to `models/edge_model_v3.json` (`105,280` bytes) in Cloudflare R2 for edge inference on Cloudflare Workers.

### 10-Winter Multi-State Benchmark (2016–2025, 2024–25 Holdout)

Evaluated on [`snotel_era5_western_us_v1`](apps/engine/experiments/datasets/snotel_era5_western_us_v1.json) (`4,180` storm rows across `10` winters from `10` USDA NRCS SNOTEL stations in `ID`, `MT`, `UT`, and `WY` paired with Open-Meteo ERA5-Land reanalysis; `3,315` train / `443` validation / `422` `2024–25` holdout rows, run [`run-20261212-012203-era5-10yr`](apps/engine/experiments/runs/run-20261212-012203-era5-10yr.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (6") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque PyTorch Quantile MLP (GPU)** | 4.61 | 6.45 | -0.54 | **2.90** | 0.1217 | 76.5% |
| **Cirque CatBoost MultiQuantile** | **4.38** | **6.10** | -0.89 | 3.34 | **0.1208** | 96.9% |
| **Cirque EdgeModelV3 (LGBM + Conformal)** | 4.53 | 6.29 | **+0.23** | 3.34 | 0.1235 | **78.4%** |
| ERA5 10:1 (raw) | 4.99 | 7.00 | -2.96 | 4.16 | 0.1580 | 25.1% |
| ERA5 + Kuchera (raw) | 5.25 | 7.30 | -2.41 | 4.37 | 0.1695 | 23.9% |
| ERA5-Land Snowfall (raw) | 5.97 | 8.38 | -5.29 | 5.35 | 0.2054 | 14.5% |

`EdgeModelV3` exports to `models/edge_model_v3.json` (`79,562` bytes) in Cloudflare R2 for edge inference on Cloudflare Workers.

### Wasatch Operational NWP Holdout (2024–2025, Consensus ML v2)

Trained chronologically on **2019–2023** and validated on **2023–2024** Wasatch USDA NRCS SNOTEL + Open-Meteo ERA5 storm observations (`1,380` total storm rows), then evaluated out-of-sample on **205 unseen 2024–2025 storms**:

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | SLR MAE | Brier (15 cm) | Skill vs Raw |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Consensus ML v2** | **5.60** | **7.62** | **-0.73** | **3.38** | **0.1649** | **+0.100** |
| NOAA HRRR (3 km) | 6.05 | 8.24 | -2.43 | 3.73 | 0.1938 | +0.028 |
| NOAA NBM Blend | 6.34 | 8.62 | -2.64 | 3.70 | 0.2216 | -0.018 |
| ECMWF IFS (9 km) | 6.35 | 8.67 | -3.58 | 3.71 | 0.2288 | -0.023 |
| NOAA GFS (13 km) | 6.89 | 9.65 | -4.79 | 3.60 | 0.2421 | -0.140 |

---

## Architecture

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
| [`packages/contracts`](packages/contracts) | TypeScript, Zod | Canonical forecast, resort, observation, alert, search, and accuracy schemas + golden fixtures |
| [`apps/engine`](apps/engine) | Python 3.12+, `uv`, LightGBM, scikit-learn | Ingestion, physics downscaling, SLR/bias ML training, historical SNOTEL eval, Colab GPU scripts |
| [`apps/api`](apps/api) | Cloudflare Workers, Elysia, Drizzle ORM, D1, R2 | Edge API (`/v1/resorts`, `/v1/forecast/point`, `/v1/resorts/search`, `/v1/accuracy`, Cron) |
| [`apps/web`](apps/web) | Bun, Vite 6, React 19, TanStack Router/Query/Table, Tailwind v4, Recharts, MapLibre GL | Responsive web application, Winter 3D terrain map &amp; live accuracy dashboard |
| [`apps/apple`](apps/apple) | Swift 6, SwiftUI, Swift Charts, MapKit, WidgetKit | Native iOS 18, iPadOS 18, and macOS 15 app (`CirqueCore`, `CirqueUI`, `CirqueWidgets`) |

---

## Quickstart

### TypeScript / Web / API (Bun Canary + Turborepo + `portless`)
```sh
bun install
bun run dev:portless   # cirque-api.localhost + cirque-web.localhost
bun run lint           # Native bun lint (~8ms)
bun run typecheck      # Native bun check (~200ms)
bun run test           # bun test across workspaces
bun run build          # Production build
```

### Python ML & Forecast Engine
```sh
cd apps/engine
uv sync
uv run pytest
uv run cirque-engine fetch-history
uv run cirque-engine train --real
uv run cirque-engine evaluate --real
uv run cirque-engine forecast alta
```

### Native Apple (macOS 15 / iOS 18 / iPadOS 18)
```sh
cd apps/apple
swift test
swift build
# Generate full Xcode project (including WidgetKit extension):
xcodegen generate && open Cirque.xcodeproj
```

---

## Roadmap

### Forecast Engine & ML
- [x] Multi-model regional NWP consensus routing (ECMWF IFS, NOAA HRRR, NBM, GFS, GEM, ICON, AROME, JMA)
- [x] Physics-informed SLR & precipitation bias correction with calibrated `p10–p90` uncertainty bands
- [x] Real USDA SNOTEL + ERA5 chronological out-of-sample verification (`+10%` skill vs raw NWP)
- [x] Automated 3-hour D1 SNOTEL verification ledger scorer & Historical Storm Replay UI
- [x] Phase 3 multi-station joint quantile Colab GPU notebook (`800+` SNOTEL stations + HRRR Zarr)
- [x] Execute Phase 3 Colab L4/A100 GPU training run & publish `edge_model_v3.json` weights to Cloudflare R2
- [ ] Phase 4 kilometer-scale spatial downscaling (`Earth2Studio CorrDiff` / `TopoPyScale`)

### Web App & 3D Terrain Maps
- [x] Free 15-day Base / Mid / Summit forecasts across global resorts, backcountry peaks & any point worldwide
- [x] Elysia + Drizzle ORM edge API on Cloudflare Workers (D1 + R2) with Eden RPC, CDN caching & cost guardrails
- [x] FATMAP-style 3D MapLibre GL terrain: Winter 3D relief, Slope Angle (`30°–45°`), Aspect (N/S), Live Snow Line, Ski Runs, SNOTEL pins & RainViewer radar
- [x] Versioned local persistence (Jotai), Playwright E2E suite & Cloudflare `workerd` integration tests
- [x] Full TanStack Start SSR + semantic per-mountain routes (`/forecast/$slug`, `/map`, `/compare`, `/accuracy`) with dynamic OpenGraph previews
- [x] Custom domain launch (`cirque.ski` & `api.cirque.ski`)
- [ ] All-season summer alpine mode (thunderstorm/lightning cutoffs, summit wind, SNOTEL trail meltout)

### Native Apple Apps (iOS / iPadOS / macOS)
- [x] Native SwiftUI app (`CirqueCore`, `CirqueUI`, `CirqueWidgets`) with Swift Charts & MapKit snow pins
- [x] Universal TestFlight release pipeline (iOS, iPadOS, macOS) via GitHub Actions on Xcode 26
- [x] Repeatable App Store screenshot pipeline (Goldie + Argent, watermark-free) & ASC metadata
- [x] Public App Store launch across iOS, iPadOS & macOS
- [ ] Optional cross-device sync (CloudKit) with zero mandatory accounts
- [ ] Android Jetpack Compose app (source in `apps/android`; not yet published on Google Play Store)

---

## TestFlight & App Store

Release preparation and App Store Connect documentation for the native Apple app (`apps/apple`) live in `docs/app-store/`:

- [TestFlight Release Checklist](docs/app-store/testflight-checklist.md): build, signing, and pre-submission verification steps
- [App Store Connect Metadata](docs/app-store/asc-metadata.md): store copy, keywords, categories, and review notes
- [Privacy Policy](docs/app-store/privacy-policy.md): data-handling and zero-tracking policy

---

## Contributing & License

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security reports follow [SECURITY.md](SECURITY.md).

Licensed under the [GNU General Public License v3.0 (GPL-3.0-or-later)](LICENSE).
