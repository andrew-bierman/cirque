# ML Benchmarks & Experiment Tracking

> **Note:** These are offline research results and retrospective benchmarks, not live production forecast accuracy.

All runs use SHA-256 dataset manifests, chronological seasonal splits (zero future leakage), and Leave-Region-Out cross-validation across **792 mountain stations** (`506` US SNOTEL + `286` global GHCN-Daily across `5` macro-regions) and **197,350 storm rows** (`26,728` `Cirque-3.0` holdout storms). Tracked runs and phase plans live in the [Experiment Leaderboard](../../apps/engine/experiments/leaderboard.md) and [ML Roadmap](../../apps/engine/experiments/ROADMAP.md).

### Research, White Paper & Open Artifacts (`Cirque-3.x` / `CirqueBench`)

- **Technical White Paper:** [Cirque-3: Physics-Informed Conformal Distillation for Edge Mountain Snowfall Post-Processing](./cirque-mountain-snowfall-paper.md) (also readable at [`cirque.ski/research`](https://cirque.ski/research))
- **Engineering Overview:** [How Cirque Forecasts Mountain Snow](./how-cirque-works.md)
- **MCP & AI Platform Store Kit:** [Claude, OpenAI, Cursor, VS Code, Windsurf/OpenCode/Antigravity & MCP Registry](../integrations/ai-platforms-and-stores.md) (plus `/llms.txt` and `.md`/`.json` on every `cirque.ski` route)
- **Hugging Face Datasets (`CirqueBench`, `CC-BY-SA-4.0`):** [andrewbierman/cirque-snotel-hrrr-3km](https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km)
- **Hugging Face Model Weights (`Cirque-3`, `GPL-3.0-or-later`):** [andrewbierman/cirque-1-edge](https://huggingface.co/andrewbierman/cirque-1-edge) (`Cirque-3.0-Edge-CONUS` / `cirque-3.0-conus.json`, `Cirque-3.1-Edge-CONUS-MH` / `cirque-3.1-conus-mh.json`, `Cirque-3.2-Edge-Global-Residual` / `cirque-3.2-global-residual.json`, and `Cirque-3.0-Edge-Global` / `cirque-3.0-global.json`)
- **Unseen Winter `2025–26` & Operational NOAA NBM `2.5 km` (`11,654` storms, `506` SNOTEL stations, `169` days):** `Cirque-3.0-Edge-CONUS` achieves **`2.70 cm` CRPS** (`4.29 cm` MAE, `80.4%` coverage, `40.4%` `>= 30 cm` coverage), beating `Cirque-2.4-Edge-CONUS`, `NOAA NBM 2.5 km` (`6.26 cm` CRPS, `7.49 cm` MAE, `35.2%` coverage), `HRRR ASNOW` (`5.45 cm`), `HRRR Kuchera` (`5.61 cm`), `EMOS` (`3.00 cm`), and `LQR` (`2.85 cm`) — see [scientific_benchmark_conus_c30.md](../../apps/engine/experiments/scientific_benchmark_conus_c30.md) and [CITATION.cff](../../CITATION.cff).
- **CONUS Multi-Horizon `24h/48h/72h` (`Cirque-3.1-Edge-CONUS-MH`, unseen `2025–26` MH holdout, `n=16,278` storms):** `Cirque-3.1-Edge-CONUS-MH` (`365.96 KB`) achieves **`3.44 cm` MH CRPS** (`5.42 cm` MAE, `79.8%` coverage, `64.4%` `>= 30 cm` coverage) vs. `Cirque-3.0-Edge-CONUS` (`3.74 cm` MH CRPS / `5.82 cm` MAE / `79.5%` coverage), with major `48h` (`4.73 vs. 5.54 cm`) and `72h` (`6.46 vs. 9.42 cm`) gains. Because `24h` CRPS is **`2.78 cm`** (`4.42 cm` MAE, `78.2%` coverage) vs. `Cirque-3.0-Edge-CONUS` (`2.70 cm`), live production routes US `< 48h` to `cirque-3.0-conus.json` and US `>= 48h` to `cirque-3.1-conus-mh.json` — see [scientific_benchmark_conus_mh_c31.md](../../apps/engine/experiments/scientific_benchmark_conus_mh_c31.md) and [scientific_benchmark_conus_mh_c31.json](../../apps/engine/experiments/scientific_benchmark_conus_mh_c31.json).
- **Global Residual-over-Kuchera Holdout (`Cirque-3.2-Edge-Global-Residual`, `global_mountain_era5_v6_10yr`, `292` stations, `151,976` rows, `15,074` `2024–25` holdout storms):** `Cirque-3.2-Edge-Global-Residual` (`270.06 KB`, 5-fold `CB+LGBM+XGB` Kuchera-residual teacher at `3.10 cm` OOF CRPS -> 5-seed distilled Quantile MLP) achieves **`3.12 cm` CRPS** (`4.71 cm` MAE, `81.3%` coverage on `v5`/`v6`; `3.29 cm` CRPS, `4.93 cm` MAE, `81.0%` coverage on `v4`), beating `Cirque-3.0-Edge-Global` (`3.15 cm` CRPS / `4.75 cm` MAE / `81.6%` coverage on `CirqueBench-Global-v5`, `286` stations, `106,275` rows) and `Raw ERA5` (`5.75 cm`) — promoted to Cloudflare R2 for non-US global resorts (`models/cirque-3.2-global-residual.json`, with `models/cirque-3.0-global.json` fallback). See [scientific_benchmark_global_residual_c32.md](../../apps/engine/experiments/scientific_benchmark_global_residual_c32.md), [scientific_benchmark_global_residual_c32.json](../../apps/engine/experiments/scientific_benchmark_global_residual_c32.json), and [scientific_benchmark_global_v6_c30.md](../../apps/engine/experiments/scientific_benchmark_global_v6_c30.md).

<details>
<summary>Reading the weather feeds, mountain physics, and ML metrics</summary>

- **Weather Feeds (Inputs & Ground Truth):** `HRRR` (`3 km`, NOAA US short-range), `NBM` (`2.5 km`, NOAA National Blend of Models), `ECMWF IFS` (`9 km`, European global model), `GFS` (`13 km`, NOAA global model), and `ERA5-Land` (historical reanalysis). Real snow-stake measurements come from `SNOTEL` (Western US mountain sensors) and `GHCN-Daily` (global stations).
- **Mountain Snow Physics:** `SWE` is liquid water inside snow; `SLR` (Snow-to-Liquid Ratio) measures fluffiness (`15:1` powder vs `7:1` dense snow, with `Kuchera` as the classic temperature baseline). `700 hPa` (~`10,000 ft`) inside the `DGZ` (Dendritic Growth Zone, `-12°C` to `-18°C`) grows light crystal flakes, while `orographic lift` / `rain shadow` capture windward dumping vs downwind drying.
- **Accuracy Scores:** `p10 / p50 / p90` are low-end, median, and upside snowfall quantiles. `MAE` is the average miss in cm (lower is better). `CRPS` scores the full `p10–p90` range rather than one point (lower is better). `80% Cov` measures how often real snowfall lands inside `p10–p90` (target `80%`; raw NWP hits ~`21%`). `Brier 12"` scores yes/no big-storm probability calls (`0.000` is perfect).
- **Edge Inference:** Heavy `CatBoost + LightGBM + XGBoost` teacher ensembles trained on Colab GPUs are distilled into compact Quantile MLP JSON weights (`~270–366 KB`) with Mondrian split-conformal calibration, running in `< 5 ms` in pure TypeScript on Cloudflare Workers.

</details>

### Current Production Benchmark Series (`Cirque-3.0` / `Cirque-3.1-MH` / `Cirque-3.2-Global-Residual`)

| Model | Dataset | MAE (cm) | CRPS (cm) | 80% Cov |
|---|---|---:|---:|---:|
| **`Cirque-3.0-Edge-CONUS`** (`models/cirque-3.0-conus.json`, US `< 48h`) | Unseen `2025–26` `24h` (`11,654` storms, `506` stns) | **4.29** | **2.70** | **80.4%** |
| **`Cirque-3.1-Edge-CONUS-MH`** (`models/cirque-3.1-conus-mh.json`, US `>= 48h`) | Unseen `2025–26` `24–72h` MH (`16,278` storms; `24h` `2.78`, `48h` `4.73`, `72h` `6.46` cm CRPS) | **5.42** | **3.44** | **79.8%** |
| `Cirque-3.0-Edge-CONUS` (MH baseline) | Unseen `2025–26` `24–72h` MH (`16,278` storms) | 5.82 | 3.74 | 79.5% |
| Operational `NOAA NBM 2.5 km` | Unseen `2025–26` (`11,654` storms, `169` days) | 7.49 | 6.26 | 35.2% |
| **`Cirque-3.2-Edge-Global-Residual`** (`models/cirque-3.2-global-residual.json`, non-US) | `global_mountain_era5_v6_10yr` (`15,074` holdout, `292` stns) | **4.71** | **3.12** | **81.3%** |
| `Cirque-3.0-Edge-Global` (`models/cirque-3.0-global.json`, fallback) | `CirqueBench-Global-v5` (`15,074` holdout, `286` stns) | 4.75 | 3.15 | 81.6% |
| Raw `ERA5` | `CirqueBench-Global-v4` (`11,886` holdout) | 6.78 | 5.75 | 22.0% |

Live Cloudflare R2 routing in `@cirque/weather-core`: `models/cirque-3.0-conus.json` (US `< 48h`), `models/cirque-3.1-conus-mh.json` (US `>= 48h`), and `models/cirque-3.2-global-residual.json` (outside US, with `models/cirque-3.0-global.json` fallback).

### Phase 7 (Historical Checkpoint): Global Multi-Horizon Mountain Snow Benchmark (`global_mountain_era5_v3`)

Evaluated on `global_mountain_era5_v3` across 5 global mountain regions (North America, Europe/Alps, Japan, Nordics, and Southern Hemisphere):

| Model / Horizon | MAE (cm) | CRPS (cm) | 80% Cov |
|---|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v6`, 24h)** | **5.04** | **3.46** | **79.5%** |

*Historical / superseded research checkpoint:* `edge_model_global_v6.json` (with `edge_model_global_v5.json` -> `edge_model_global_v4.json` fallbacks) and `edge_model_v4.json` (`2.61 cm` CRPS / `4.13 cm` MAE on CONUS 3 km HRRR) were earlier Phase 6–7 R2 artifacts and have since been superseded by `Cirque-3.0-Edge-CONUS`, `Cirque-3.1-Edge-CONUS-MH`, and `Cirque-3.2-Edge-Global-Residual`.

### Phase 6 (Historical Checkpoint): 487-Station 3km NOAA HRRR Benchmark (10 States, 79,421 Storms)

Evaluated on [`snotel_hrrr_3km_v3`](../../apps/engine/experiments/datasets/snotel_hrrr_3km_v3.json) (`79,421` storm rows across `487` USDA NRCS SNOTEL stations in `10` Western US states (`CA`, `CO`, `ID`, `MT`, `NM`, `NV`, `OR`, `UT`, `WA`, `WY`) paired with 3 km NOAA HRRR forecasts; `47,527` train / `15,961` val / `15,933` `2024–25` chronological holdout storms, run [`run-20261213-055514-hrrr3km-p6`](../../apps/engine/experiments/runs/run-20261213-055514-hrrr3km-p6.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Distilled Quantile MLP (`edge_model_v4`)** | **4.13** | **6.14** | **-1.09** | **2.61** | **0.0214** | **80.8%** |
| Cirque Physics-18 Distilled Residual MLP | 4.12 | 6.16 | -1.10 | 2.60 | 0.0220 | 81.2% |
| Cirque Teacher Ensemble (CatBoost+LGBM 18-feat) | 4.11 | 6.13 | -1.10 | 2.59 | 0.0217 | 81.4% |
| Cirque EdgeModelV3 (LGBM+Conformal) | 4.66 | 6.78 | -0.54 | 3.30 | 0.0274 | 81.8% |
| NOAA HRRR 3km + Kuchera (raw) | 6.80 | 10.07 | +2.52 | 5.47 | 0.0543 | 20.8% |

*Historical / superseded research checkpoint:* `edge_model_v4.json` (with `edge_model_v3.json` fallback) and `edge_model_global_v6.json` were retired after Phase 6–7 and superseded in Cloudflare R2 by `Cirque-3.0-Edge-CONUS`, `Cirque-3.1-Edge-CONUS-MH`, and `Cirque-3.2-Edge-Global-Residual`.

### Phase 5 (Historical Checkpoint): Global Multi-Horizon Mountain Snow Benchmark (`20,004` Storms, `24h / 48h / 72h`)

Evaluated on [`global_mountain_era5_v2`](../../apps/engine/experiments/datasets/global_mountain_era5_v2.json) (`20,004` multi-horizon storm rows across `62` mountain stations in North America, Europe/Alps, Japan, Nordics, and S. Hemisphere; `15,110` train / `2,813` val / `2,081` `2024–25` holdout, run [`run-20261213-033100-global-p5`](../../apps/engine/experiments/runs/run-20261213-033100-global-p5.json) on NVIDIA L4):

| Model / Horizon | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v5`, 24h)** | **5.05** | **10.04** | **-1.21** | **3.49** | **0.0328** | **79.2%** |
| ERA5 Snowfall (raw baseline, 24h) | 6.48 | 11.73 | -4.89 | 6.09 | 0.0346 | 11.5% |
| **Cirque Global Quantile MLP (`edge_model_global_v5`, 24–72h all)** | **5.96** | **11.23** | **-2.18** | **4.08** | **0.0534** | **79.8%** |
| ERA5 Snowfall (raw baseline, 24–72h all) | 7.67 | 13.04 | -5.11 | 6.93 | 0.0658 | 14.8% |
| ERA5 + Kuchera (global baseline, 24–72h all) | 10.49 | 18.05 | +2.82 | 8.78 | 0.1139 | 17.8% |

*Historical / superseded research checkpoint:* `edge_model_global_v5.json` (`121,952` bytes, `edge_model_global_v4.json` fallback) and `edge_model_v3.json` (`2.76 cm` CRPS / `4.38 cm` MAE on CONUS 3 km HRRR, run [`run-20261213-003649-hrrr3km-p3b`](../../apps/engine/experiments/runs/run-20261213-003649-hrrr3km-p3b.json)) were retired Phase 3b–5 checkpoints and are no longer served live in Cloudflare R2.

### Phase 4 (Historical Checkpoint): Global Multi-Continent Mountain Snow Benchmark (5 Regions, 5,453 Storms)

Evaluated on [`global_mountain_era5_v1`](../../apps/engine/experiments/datasets/global_mountain_era5_v1.json) (`5,453` storm rows across North America, Europe/Alps, Japan, Nordics, and Southern Hemisphere; `4,084` train / `842` val / `527` `2024–25` holdout, run [`run-20261213-025354-global-p4`](../../apps/engine/experiments/runs/run-20261213-025354-global-p4.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque Global Quantile MLP (`edge_model_global_v4`)** | 5.06 | 10.74 | **-2.08** | 3.58 | 0.0320 | **78.6%** |
| **Cirque Global LightGBM Quantile (18-feature)** | **4.96** | 10.99 | -2.29 | **3.49** | 0.0316 | 81.6% |
| **Cirque Global CatBoost MultiQuantile (18-feature)** | 5.04 | **10.71** | -2.11 | 3.52 | **0.0310** | 77.4% |
| ERA5 Snowfall (raw baseline) | 6.64 | 12.75 | -5.44 | 6.31 | 0.0327 | 10.8% |
| ERA5 + Kuchera (global baseline) | 7.01 | 13.19 | -2.57 | 6.35 | 0.0453 | 13.9% |

*Historical / superseded research checkpoint:* `edge_model_global_v4.json` (`121,907` bytes) and `edge_model_v3.json` (`2.76 cm` CRPS / `4.38 cm` MAE on CONUS 3 km HRRR, run [`run-20261213-003649-hrrr3km-p3b`](../../apps/engine/experiments/runs/run-20261213-003649-hrrr3km-p3b.json)) were retired Phase 3b–4 checkpoints and are no longer served live in Cloudflare R2.

### Phase 3a (Historical Checkpoint): 197-Station 3km NOAA HRRR Benchmark (8 States, 33,522 Storms)

Evaluated on [`snotel_hrrr_3km_v2`](../../apps/engine/experiments/datasets/snotel_hrrr_3km_v2.json) (`33,522` storm rows across `197` USDA NRCS SNOTEL stations in `8` Western US states (`CA`, `CO`, `ID`, `MT`, `OR`, `UT`, `WA`, `WY`) paired with 3km NOAA HRRR forecasts; `20,127` train / `6,632` validation / `6,763` chronological holdout storms, run [`run-20261212-072358-hrrr3km-p3a`](../../apps/engine/experiments/runs/run-20261212-072358-hrrr3km-p3a.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (12") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque PyTorch Quantile MLP (CUDA)** | 4.46 | 6.73 | -1.43 | **2.85** | 0.0266 | **80.8%** |
| **Cirque Physics-18 Residual MLP (CUDA)** | 4.50 | 6.69 | -1.16 | 2.85 | **0.0255** | 80.7% |
| **Cirque CatBoost MultiQuantile (18-feature)** | **4.43** | **6.48** | -0.87 | 3.33 | 0.0256 | 97.3% |
| **Cirque EdgeModelV3 (LGBM + Conformal)** | 5.02 | 7.28 | **-0.56** | 3.52 | 0.0317 | 81.1% |
| NOAA HRRR 3km + Kuchera (raw) | 7.19 | 10.61 | +2.82 | 5.76 | 0.0607 | 21.6% |
| NOAA HRRR 3km 10:1 (raw) | 7.34 | 11.48 | +2.73 | 5.90 | 0.0652 | 20.9% |
| NOAA HRRR 3km ASNOW (raw) | 7.40 | 11.05 | +3.04 | 5.92 | 0.0628 | 20.5% |

*Historical / superseded research checkpoint:* `EdgeModelV3` originally exported to `models/edge_model_v3.json` (`105,280` bytes) and has since been superseded in Cloudflare R2 by `Cirque-3.x`.

### 10-Winter Multi-State Benchmark (Historical Checkpoint, 2016–2025, 2024–25 Holdout)

Evaluated on [`snotel_era5_western_us_v1`](../../apps/engine/experiments/datasets/snotel_era5_western_us_v1.json) (`4,180` storm rows across `10` winters from `10` USDA NRCS SNOTEL stations in `ID`, `MT`, `UT`, and `WY` paired with Open-Meteo ERA5-Land reanalysis; `3,315` train / `443` validation / `422` `2024–25` holdout rows, run [`run-20261212-012203-era5-10yr`](../../apps/engine/experiments/runs/run-20261212-012203-era5-10yr.json) on NVIDIA L4):

| Model | MAE (cm) | RMSE (cm) | Bias (cm) | CRPS (cm) | Brier (6") | 80% Cov |
|---|---:|---:|---:|---:|---:|---:|
| **Cirque PyTorch Quantile MLP (GPU)** | 4.61 | 6.45 | -0.54 | **2.90** | 0.1217 | 76.5% |
| **Cirque CatBoost MultiQuantile** | **4.38** | **6.10** | -0.89 | 3.34 | **0.1208** | 96.9% |
| **Cirque EdgeModelV3 (LGBM + Conformal)** | 4.53 | 6.29 | **+0.23** | 3.34 | 0.1235 | **78.4%** |
| ERA5 10:1 (raw) | 4.99 | 7.00 | -2.96 | 4.16 | 0.1580 | 25.1% |
| ERA5 + Kuchera (raw) | 5.25 | 7.30 | -2.41 | 4.37 | 0.1695 | 23.9% |
| ERA5-Land Snowfall (raw) | 5.97 | 8.38 | -5.29 | 5.35 | 0.2054 | 14.5% |

*Historical / superseded research checkpoint:* `EdgeModelV3` originally exported to `models/edge_model_v3.json` (`79,562` bytes) and has since been superseded in Cloudflare R2 by `Cirque-3.x`.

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
