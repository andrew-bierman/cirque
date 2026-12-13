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

# Cirque-1 (`Cirque-1.4-Edge-CONUS` & `Cirque-1.6-Edge-Global`)

**Cirque-1** is a family of sub-200 KB monotonic Quantile Multilayer Perceptrons (`14 -> 128 -> 64 -> 32 -> 3`, `LayerNorm + GELU`, cumulative `softplus` quantiles) distilled from an 18-feature CatBoost + LightGBM teacher ensemble and calibrated with split-conformal prediction for `< 5 ms` pure-TypeScript edge inference.

| Model | Artifact | Size | Domain | Holdout CRPS | MAE | 80% Cov |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| **`Cirque-2.1-Edge-Global`** | `cirque-2.1-global.json` | `102 KB` | Global (`227` GHCN + ARCO-ERA5, `24h/48h/72h`) | **3.36 cm** `[3.15, 3.58]` | **5.05 cm** | **81.7%** |
| **`Cirque-2.0-Edge-CONUS`** | `edge_model_v5.json` | `202.09 KB` | Western US (`506` SNOTEL, unseen `2025–26`) | **2.71 cm** `[2.51, 2.90]` | **4.31 cm** | **80.6%** |
| **`Cirque-2.0-Edge-Global`** | `edge_model_global_v7.json` | `132.14 KB` | Global (`65` GHCN, `24h/48h/72h`) | **4.15 cm** | **6.07 cm** | **80.6%** |
| **`Cirque-1.4-Edge-CONUS`** | `edge_model_v4.json` | `171.14 KB` | Western US (`486` SNOTEL, `2024–25`) | **2.61 cm** `[2.46, 2.75]` | **4.13 cm** | **80.8%** |
| **`Cirque-1.6-Edge-Global`** | `edge_model_global_v6.json` | `122.14 KB` | Global (`65` GHCN, `24h/48h/72h`) | **4.18 cm** | **6.07 cm** | **80.7%** |

## CONUS Chronological Holdout (`2024–25`, `15,933` Storms, `176` Days)

Date-clustered Harvey–Leybourne–Newbold Diebold–Mariano tests (`T = 176` storm days) confirm statistically significant CRPS gains over every raw NWP and statistical post-processing baseline:

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | Brier 12" | DM vs. `Cirque-1.4` |
| --- | ---: | ---: | ---: | ---: | --- |
| `Raw HRRR 10:1` | 5.63 `[5.20, 6.02]` | 6.98 | 19.8% | 0.0597 | `DM = -18.48, p = 5.58e-43` |
| `HRRR ASNOW` | 5.61 `[5.22, 6.04]` | 6.98 | 19.8% | 0.0558 | `DM = -20.57, p = 1.41e-48` |
| `HRRR Kuchera` | 5.47 `[5.11, 5.86]` | 6.80 | 20.8% | 0.0543 | `DM = -19.29, p = 3.57e-45` |
| `Climatology` | 3.38 `[3.15, 3.62]` | 5.24 | 93.1% | 0.0265 | `DM = -12.12, p = 6.03e-25` |
| `EMOS (Censored-Normal)` | 2.79 `[2.64, 2.93]` | 4.33 | 85.8% | 0.0228 | `DM = -10.88, p = 2.20e-21` |
| `Linear Quantile Reg.` | 2.66 `[2.52, 2.81]` | 4.23 | 80.4% | 0.0223 | `DM = -6.32, p = 2.06e-09` |
| **`Cirque-1.4-Edge-CONUS`** | **2.61 `[2.46, 2.75]`** | **4.13** | **80.8%** | **0.0214** | Reference |

## Global Multi-Horizon Holdout (`2024–25`, `2,233` Rows, `65` Stations)

- **`Cirque-1.6-Edge-Global`**: **4.18 cm** CRPS (`6.07 cm` MAE, `80.7%` coverage) vs. `Raw ERA5` (`7.16 cm`, `p = 3.48e-22`), `EMOS` (`4.85 cm`, `p = 2.08e-07`), and `Linear Quantile Reg.` (`4.59 cm`, `p = 3.53e-05`).
- By horizon: `24h` `3.46 cm` (`79.5%` cov), `48h` `4.61 cm` (`81.2%` cov), `72h` `4.94 cm` (`82.3%` cov).

## License & White Paper

- **License:** `GPL-3.0-or-later`
- **Repository & White Paper:** `https://github.com/andrew-bierman/cirque` · `https://cirque.ski/research`
