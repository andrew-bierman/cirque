---
license: gpl-3.0
tags:
  - meteorology
  - snow
  - mountain-weather
  - quantile-regression
  - conformal-prediction
  - knowledge-distillation
  - pytorch
  - cloudflare-workers
datasets:
  - cirque-snotel-hrrr-3km
library_name: pytorch
---

# Cirque-3 (`Cirque-3.0-Edge-CONUS`, `Cirque-3.1-Edge-CONUS-MH` & `Cirque-3.2-Edge-Global-Residual`)

**Cirque-3** is a family of compact (`< 400 KB`) monotonic Quantile Multilayer Perceptrons (`14 -> 128 -> 64 -> 32 -> 3`, `LayerNorm + GELU`, cumulative `softplus` quantiles) distilled from 5-fold 3-family (`CatBoost + LightGBM + XGBoost`) teacher ensembles and calibrated with Mondrian split-conformal prediction for `< 5 ms` pure-TypeScript edge inference on Cloudflare Workers.

> **Evaluation Scope:** All metrics below are **offline chronological holdout benchmarks** (strict zero future leakage), not live production forecast accuracy. Live operational verification is tracked separately via `GET /v1/accuracy/live-summary`.

## Promoted & Historical Edge Models

| Model | Artifact | Size | Domain / Routing | Holdout CRPS | MAE | 80% Cov |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| **`Cirque-3.2-Edge-Global-Residual`** *(Live Global)* | `cirque-3.2-global-residual.json` | `270.06 KB` | Global (`292` GHCN + ARCO-ERA5 `v6_10yr`, `2024–25`, `n=15,074`) | **3.12 cm** | **4.71 cm** | **81.3%** |
| **`Cirque-3.1-Edge-CONUS-MH`** *(Live US `>= 48h`)* | `cirque-3.1-conus-mh.json` | `365.96 KB` | Western US (`506` SNOTEL, unseen `2025–26` `24–72h` MH, `n=16,278`) | **3.44 cm** | **5.42 cm** | **79.8%** |
| **`Cirque-3.0-Edge-CONUS`** *(Live US `< 48h`)* | `cirque-3.0-conus.json` | `366.34 KB` | Western US (`506` SNOTEL, unseen `2025–26` `24h`, `n=11,654`) | **2.70 cm** | **4.29 cm** | **80.4%** |
| `Cirque-3.0-Edge-Global` *(Superseded)* | `cirque-3.0-global.json` | `271.29 KB` | Global (`286` GHCN + ARCO-ERA5 `v5`, `2024–25`, `n=15,074`) | 3.15 cm | 4.75 cm | 81.6% |
| `Cirque-2.1-Edge-Global` | `cirque-2.1-global.json` | `161.93 KB` | Global (`227` GHCN + ARCO-ERA5 `v4`, `2024–25`, `n=11,886`) | 3.36 cm `[3.15, 3.58]` | 5.05 cm | 81.7% |
| `Cirque-2.0-Edge-CONUS` | `edge_model_v5.json` | `202.09 KB` | Western US (`506` SNOTEL, unseen `2025–26`, `n=11,654`) | 2.71 cm `[2.49, 2.89]` | 4.31 cm | 80.6% |
| `Cirque-1.4-Edge-CONUS` | `edge_model_v4.json` | `171.14 KB` | Western US (`486` SNOTEL, `2024–25`, `n=15,933`) | 2.61 cm `[2.46, 2.75]` | 4.13 cm | 80.8% |

## Unseen CONUS Chronological Holdout (`2025–26`, `506` SNOTEL Stations)

Evaluated strictly out-of-sample on `snotel_hrrr_3km_2026_backfill` (`Nov 2025 – Apr 2026`, `169` storm days):

| Horizon Slice | Model | CRPS (cm) | MAE (cm) | 80% Cov | Heavy (`>= 30 cm`) Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| `24h` (`n=11,654`) | **`Cirque-3.0-Edge-CONUS`** | **2.6967** | **4.2903** | **80.4%** | **40.4%** |
| `24h` (`n=11,654`) | `Cirque-3.1-Edge-CONUS-MH` | 2.7760 | 4.4167 | 78.2% | 50.9% |
| `48h` (`n=3,646`) | `Cirque-3.0-Edge-CONUS` | 5.5368 | 8.4918 | 79.7% | 43.8% |
| `48h` (`n=3,646`) | **`Cirque-3.1-Edge-CONUS-MH`** | **4.7336** | **7.3981** | **84.3%** | **65.4%** |
| `72h` (`n=978`) | `Cirque-3.0-Edge-CONUS` | 9.4163 | 14.1461 | 67.6% | 45.0% |
| `72h` (`n=978`) | **`Cirque-3.1-Edge-CONUS-MH`** | **6.4577** | **10.0529** | **82.7%** | **73.5%** |
| **All MH** (`n=16,278`) | `Cirque-3.0-Edge-CONUS` | 3.7366 | 5.8235 | 79.5% | 43.4% |
| **All MH** (`n=16,278`) | **`Cirque-3.1-Edge-CONUS-MH`** | **3.4357** | **5.4231** | **79.8%** | **64.4%** |

Because `Cirque-3.0-Edge-CONUS` leads at `24h` while `Cirque-3.1-Edge-CONUS-MH` cuts `48h` and `72h` CRPS by `14.5%` and `31.4%`, edge routing selects `cirque-3.0-conus` for US `< 48h` and `cirque-3.1-conus-mh` for US `>= 48h`.

## Global Chronological Holdout (`global_mountain_era5_v6_10yr`, `2024–25`, `292` Stations)

`Cirque-3.2-Edge-Global-Residual` distills a 5-fold `CB+LGBM+XGB` residual-over-ERA5-Kuchera teacher (`3.1007 cm` OOF CRPS) into a 5-seed `QuantileMLP` (`best_seed = 314`, `270.06 KB`) and beats `Cirque-3.0-Edge-Global` across both `v4` (`n=11,886`: `3.2938` vs `3.3147 cm` CRPS, `4.9324` vs `4.9749 cm` MAE, `81.0%` cov) and `v5`/`v6` (`n=15,074`: `3.1218` vs `3.1465 cm` CRPS, `4.7120` vs `4.7508 cm` MAE, `81.3%` cov):

| Macro-Region (`v6`, `2024–25`) | Holdout Rows | `Cirque-3.0-Global` CRPS | **`Cirque-3.2-Global-Residual` CRPS** | `Cirque-3.2` MAE | `Cirque-3.2` 80% Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| North America | 6,947 | 3.2106 cm | **3.1644 cm** | 4.8404 cm | 81.4% |
| Nordics | 6,298 | 2.8580 cm | **2.8475 cm** | 4.3004 cm | 81.5% |
| Europe | 1,730 | 3.6122 cm | **3.6020 cm** | 5.3029 cm | 81.8% |
| Japan *(sparse calibration)* | 99 | 8.8684 cm | 9.1833 cm | 11.5532 cm | 55.6% |

## Reference Baseline Comparison (CONUS `2024–25`, `15,933` Storms, `176` Days)

Date-clustered Harvey–Leybourne–Newbold Diebold–Mariano tests (`T = 176` storm days) on `CirqueBench-CONUS-v3` confirm statistically significant CRPS gains over raw NWP and statistical post-processing baselines:

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | Brier 12" | DM vs. `Cirque-1.4` |
| --- | ---: | ---: | ---: | ---: | --- |
| `Raw HRRR 10:1` | 5.63 `[5.20, 6.02]` | 6.98 | 19.8% | 0.0597 | `DM = -18.48, p = 5.58e-43` |
| `HRRR ASNOW` | 5.61 `[5.22, 6.04]` | 6.98 | 19.8% | 0.0558 | `DM = -20.57, p = 1.41e-48` |
| `HRRR Kuchera` | 5.47 `[5.11, 5.86]` | 6.80 | 20.8% | 0.0543 | `DM = -19.29, p = 3.57e-45` |
| `Climatology` | 3.38 `[3.15, 3.62]` | 5.24 | 93.1% | 0.0265 | `DM = -12.12, p = 6.03e-25` |
| `EMOS (Censored-Normal)` | 2.79 `[2.64, 2.93]` | 4.33 | 85.8% | 0.0228 | `DM = -10.88, p = 2.20e-21` |
| `Linear Quantile Reg.` | 2.66 `[2.52, 2.81]` | 4.23 | 80.4% | 0.0223 | `DM = -6.32, p = 2.06e-09` |
| **`Cirque-1.4-Edge-CONUS`** | **2.61 `[2.46, 2.75]`** | **4.13** | **80.8%** | **0.0214** | Reference |

## License & White Paper

- **License:** `GPL-3.0-or-later`
- **Repository & White Paper:** `https://github.com/andrew-bierman/cirque` · `https://cirque.ski/research`
