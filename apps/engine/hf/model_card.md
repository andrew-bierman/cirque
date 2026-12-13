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
  - andrew-bierman/cirque-snotel-hrrr-3km
library_name: pytorch
---

# Cirque `EdgeModelV3` — Distilled Mountain Snow Quantile MLP (`edge-ml-v3b`)

`EdgeModelV3` is Cirque's sub-200 KB (`171.17 KB`) probabilistic mountain snowfall post-processing model, designed for `< 5 ms` pure-TypeScript inference on Cloudflare Workers (`apps/api/src/services/edge-ml.ts`).

In **Phase 3b**, an 18-feature **CatBoost MultiQuantile + LightGBM Quantile Teacher Ensemble** (incorporating 3 km HRRR DEM upwind orographic lift, 45 km barrier rain-shadowing, integrated vapor transport proxy, and 2m–700 hPa lapse rate) is distilled via 3-fold out-of-fold quantile targets into a **14-feature PyTorch Quantile MLP** (`14 -> 128 -> 64 -> 32 -> 3`, `LayerNorm + GELU`, cumulative `softplus` monotonic quantiles) with split-conformal calibration on the `2024` validation winter.

## Strict Zero-Leakage Chronological Holdout (`2024–25` Winter, `6,763` Storms, `197` SNOTEL Stations)

| Model | MAE (cm) | RMSE (cm) | CRPS (cm) | Brier 12" | 80% Coverage |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Cirque Distilled Quantile MLP (`edge_model_v3.json`, Phase 3b)** | **4.38** | **6.40** | **2.76** | **0.0236** | **81.5%** |
| Cirque Physics-18 Distilled Residual MLP (ablation) | 4.38 | 6.41 | 2.76 | 0.0242 | 81.4% |
| Cirque Teacher Ensemble (CatBoost+LGBM 18-feat) | 4.37 | 6.46 | 2.76 | 0.0242 | 81.5% |
| Cirque PyTorch Quantile MLP (Phase 3a) | 4.46 | 6.73 | 2.85 | 0.0266 | 80.8% |
| Cirque EdgeModelV3 (LGBM+Conformal baseline) | 5.02 | 7.28 | 3.52 | 0.0317 | 81.1% |
| NOAA HRRR 3km + Kuchera (raw) | 7.19 | 10.61 | 5.76 | 0.0607 | 21.6% |
| NOAA HRRR 3km 10:1 (raw) | 7.34 | 11.48 | 5.90 | 0.0652 | 20.9% |
| NOAA HRRR 3km ASNOW (raw) | 7.40 | 11.04 | 5.92 | 0.0628 | 20.5% |

## 8-State Leave-Region-Out (LRO) Generalization (Phase 3b Distilled Quantile MLP)

| Held-Out State | MAE (cm) | CRPS (cm) | Bias (cm) | 80% Coverage |
| --- | ---: | ---: | ---: | ---: |
| `MT` | 3.60 | 2.27 | -0.72 | 82.2% |
| `ID` | 3.96 | 2.48 | -1.42 | 81.7% |
| `CO` | 4.13 | 2.64 | -1.01 | 74.2% |
| `OR` | 4.44 | 2.77 | -0.81 | 79.7% |
| `WY` | 4.31 | 2.79 | -2.21 | 76.3% |
| `WA` | 5.17 | 3.33 | -2.07 | 74.3% |
| `UT` | 5.58 | 3.64 | -2.94 | 76.1% |
| `CA` | 6.83 | 4.51 | -2.33 | 74.1% |

## Phase 6 CONUS Scale-Up (`edge_model_v4.json`, `snotel_hrrr_3km_v3`)

Trained on `snotel_hrrr_3km_v3` (`79,421` storms across `487` SNOTEL stations in `10` Western US states; `47,527` train / `15,961` val / `15,933` `2024–25` chronological holdout storms):

| Model | MAE (cm) | RMSE (cm) | CRPS (cm) | Brier 12" | 80% Coverage |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Cirque Distilled Quantile MLP (`edge_model_v4.json`, Phase 6)** | **4.13** | **6.14** | **2.61** | **0.0214** | **80.8%** |
| Cirque Physics-18 Distilled Residual MLP | 4.12 | 6.16 | 2.60 | 0.0220 | 81.2% |
| Cirque Teacher Ensemble (CatBoost+LGBM 18-feat) | 4.11 | 6.13 | 2.59 | 0.0217 | 81.4% |
| Cirque EdgeModelV3 (LGBM+Conformal) | 4.66 | 6.78 | 3.30 | 0.0274 | 81.8% |
| NOAA HRRR 3km + Kuchera (raw) | 6.80 | 10.07 | 5.47 | 0.0543 | 20.8% |

## Global Multi-Horizon Extension (`edge_model_global_v5.json`, Phase 5)

Evaluated on `global_mountain_era5_v2` (`20,004` storms across North America, Europe/Alps, Japan, Nordics, and S. Hemisphere; `2,081` chronological `2024–25` holdout storms):

- **24h Horizon**: **`3.49 cm` CRPS / `5.05 cm` MAE / `79.2%` 80% Coverage** (vs. raw ERA5 `6.09 cm` CRPS / `6.48 cm` MAE / `11.5%` Cov)
- **All Horizons (`24h–72h`)**: **`4.08 cm` CRPS / `5.96 cm` MAE / `79.8%` 80% Coverage** (vs. raw ERA5 `6.93 cm` CRPS / `7.67 cm` MAE / `14.8%` Cov)
- **Per-Continent Holdout**: Nordics `2.30 cm` CRPS, Europe `4.08 cm` CRPS (`82.4%` Cov), North America `4.16 cm` CRPS, Japan `7.34 cm` CRPS.

## License

`GPL-3.0-or-later`
