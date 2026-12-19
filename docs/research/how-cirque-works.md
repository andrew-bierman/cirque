# How Cirque Forecasts Mountain Snow

Ski resorts sit on ridgelines and cirques that standard weather models smooth over. A 3 km weather grid averages a steep 3,200 m peak with the 2,400 m valley beside it, and then applies a flat 10:1 snow-to-liquid ratio regardless of temperature, crystal growth, or ridge wind. Cirque fixes both problems using free public weather feeds, mountain physics, and a compact neural network that runs directly at the edge.

---

## 1. The Raw Weather Feeds

Cirque blends multiple free numerical weather prediction (NWP) models without relying on paid third-party weather APIs:

- **North America:** 3 km **NOAA HRRR** (High-Resolution Rapid Refresh), **NOAA NBM** (National Blend of Models), **NOAA GFS**, and **MSC GEM**.
- **Europe & Global:** **ECMWF IFS**, **DWD ICON**, **Météo-France AROME/ARPEGE**, and **JMA GSM/MSM**.

Instead of trusting a single forecast, Cirque compares model spread across available feeds at each resort's Base, Mid, and Summit elevations.

---

## 2. Mountain Physics Between the Grid Cells

Before any machine learning runs, Cirque computes four physical adjustments from elevation, upper-air temperature, and terrain geometry:

- **Elevation Lapse-Rate Downscaling:** Adjusts temperature from the coarse weather-model grid elevation to each resort's true Base, Mid, and Summit elevations using the modeled atmospheric lapse rate (`2 m` to `700 hPa`).
- **Dendritic Growth Zone (DGZ):** Snowflakes grow largest and fluffiest when saturated air sits between `-12 °C` and `-18 °C` (`700 hPa`). High moisture overlap in this zone increases snow-to-liquid ratio (`SLR`) well above 10:1.
- **Windward Lift & Barrier Shadowing:** Uses terrain slope, aspect, and ridge-level wind direction to model orographic enhancement on windward faces and rain-shadow drying downwind of major barriers.
- **Ridge Wind Scour:** Strong winds (`> 18 kph`) shatter dendritic crystals and scour snow off exposed windward ridgelines.

---

## 3. From Multi-Family Teachers to Compact Edge Models (`Cirque-3.x`)

Large gradient-boosted tree ensembles are accurate over complex terrain, but they are too heavy to run inside serverless edge workers in under 5 milliseconds. Cirque uses **teacher–student conformal distillation** to compress 5-fold `CatBoost + LightGBM + XGBoost` teachers into compact monotonic Quantile Multilayer Perceptrons (`~270–366 KB` JSON weights) running in pure TypeScript on Cloudflare Workers. Because the output layers use cumulative `softplus` steps, the low (`p10`), median (`p50`), and high (`p90`) estimates can never cross:

1. **CONUS Short-Horizon (`Cirque-3.0-Edge-CONUS`, `models/cirque-3.0-conus.json`, US `< 48h`):** Distilled from a 5-fold 18-feature `CatBoost + LightGBM + XGBoost` teacher trained on **79,421 storms** across **487 Western US SNOTEL stations** (`CirqueBench-CONUS-v3`) with Mondrian split-conformal calibration. On the unseen `2025–26` winter (`11,654` storms across `506` SNOTEL stations), it reaches **2.70 cm** CRPS (**4.29 cm** MAE, **80.4%** empirical 80% coverage).
2. **CONUS Multi-Horizon (`Cirque-3.1-Edge-CONUS-MH`, `models/cirque-3.1-conus-mh.json`, US `>= 48h`, `365.96 KB`):** Trained on multi-horizon `24h/48h/72h` storm accumulations (`90,595` training rows). On the unseen `2025–26` multi-horizon holdout (`16,278` storms), it reaches **3.44 cm** MH CRPS (**5.42 cm** MAE, **79.8%** coverage; `4.73 cm` at `48h`, `6.46 cm` at `72h`) versus `3.74 cm` for `Cirque-3.0-Edge-CONUS`, while `24h` (`2.78 cm` vs `2.70 cm`) stays on `Cirque-3.0-Edge-CONUS`.
3. **Global Residual Model (`Cirque-3.2-Edge-Global-Residual`, `models/cirque-3.2-global-residual.json`, non-US resorts, `270.06 KB`):** Trained on **151,976 rows** across **292 mountain stations** in Europe, Japan, North America, Nordics, and the Southern Hemisphere via Google Cloud **ARCO-ERA5** (`global_mountain_era5_v6_10yr`) using a 5-fold `CatBoost + LightGBM + XGBoost` residual-over-Kuchera teacher (`3.10 cm` OOF CRPS) distilled into a 5-seed Quantile MLP. On `15,074` `2024–25` holdout storms, it reaches **3.12 cm** CRPS (**4.71 cm** MAE, **81.3%** coverage), improving on `Cirque-3.0-Edge-Global` (`3.15 cm` CRPS / `4.75 cm` MAE / `81.6%` coverage, retained as fallback).

---

## 4. Calibrated Ranges Instead of False Precision

A single number like `"8 inches"` hides forecast uncertainty. Cirque uses **Mondrian split-conformal calibration** on a held-out winter to widen or tighten the predicted `[p10, p90]` range toward a nominal **80%** empirical interval target (`80.4%` on unseen `2025–26` CONUS `24h`, `79.8%` on unseen `2025–26` CONUS `24–72h` multi-horizon, and `81.3%` on `global_mountain_era5_v6_10yr` holdout).

On the full-season unseen `2025–26` winter (`11,654` storms across `506` SNOTEL stations and `169` days), **Cirque-3.0-Edge-CONUS** reaches **2.70 cm** CRPS (**4.29 cm** MAE, **80.4%** coverage) versus **6.26 cm** CRPS for operational **NOAA NBM 2.5 km** (`7.49 cm` MAE, `35.2%` coverage) and **5.61 cm** for **HRRR Kuchera**. These figures are offline chronological holdout benchmarks, not live production forecast accuracy.

---

## 5. Continuous Live Verification

Historical benchmarks are necessary, but live weather forecasts also need daily accountability. Every day, Cirque's worker archives issued forecasts in Cloudflare D1 and scores them against real **USDA SNOTEL** snow pillows (`WTEQ`) and snow-depth sensors (`SNWD`) plus international mountain stations alongside ECMWF, GFS, NBM, and HRRR. The public results live on [`/accuracy`](https://cirque.ski/accuracy) and [`api.cirque.ski/v1/accuracy/live-summary`](https://api.cirque.ski/v1/accuracy/live-summary).
