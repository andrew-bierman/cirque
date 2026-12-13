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

## License

`GPL-3.0-or-later`
