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

## 3. From 18-Feature Teacher to Sub-200 KB Edge Models (`Cirque-2`)

Large tree ensembles are accurate over complex terrain, but they are too heavy to run inside serverless edge workers in under 5 milliseconds. Cirque uses **teacher–student distillation**:

1. **Teacher Ensemble (`Cirque-1.4-Teacher-CONUS`):** An 18-feature CatBoost + LightGBM ensemble trained on **79,421 storms** across **487 Western US SNOTEL stations** (`CirqueBench-CONUS-v3`, `2021–2025`) learns non-linear terrain and upper-air interactions.
2. **CONUS Edge Student (`Cirque-2.0-Edge-CONUS`, `202 KB`):** A compact monotonic Quantile Multilayer Perceptron (`14 -> 128 -> 64 -> 32 -> 3`) distills the teacher's `p10`, `p50`, and `p90` snowfall quantiles into pure TypeScript math with Mondrian conformal calibration. Because the output layers use cumulative `softplus` steps, the low (`p10`), median (`p50`), and high (`p90`) estimates can never cross.
3. **Global Counterpart (`Cirque-2.1-Edge-Global`):** Trained on **84,986 rows** across **227 mountain stations** in Europe, Japan, North America, Nordics, and the Southern Hemisphere via Google Cloud **ARCO-ERA5** (`CirqueBench-Global-v4`), reaching **3.36 cm** CRPS (`81.7%` coverage) on `11,886` `2024–25` holdout storms.

---

## 4. Calibrated Ranges Instead of False Precision

A single number like `"8 inches"` hides forecast uncertainty. Cirque uses **Mondrian split-conformal calibration** on a held-out winter (`2023–24`) to widen or tighten the predicted `[p10, p90]` range so that real storm totals land inside the shaded range **~80% of the time** (`80.6%` on unseen `2025–26` CONUS, `81.7%` on `CirqueBench-Global-v4`).

On the full-season unseen `2025–26` winter (`11,654` storms across `506` SNOTEL stations and `169` days), **Cirque-2.0-Edge-CONUS** reaches **2.71 cm** CRPS (`4.31 cm` MAE, `80.6%` coverage) versus **6.26 cm** CRPS for operational **NOAA NBM 2.5 km** (`DM = -15.59, p = 1.78e-34`) and **5.61 cm** for **HRRR Kuchera**.

---

## 5. Continuous Live Verification

Historical benchmarks are necessary, but live weather forecasts also need daily accountability. Every day, Cirque's worker archives issued forecasts in Cloudflare D1 and scores them against real **USDA SNOTEL** snow pillows (`WTEQ`) and snow-depth sensors (`SNWD`) plus international mountain stations alongside ECMWF, GFS, NBM, and HRRR. The public results live on [`/accuracy`](https://cirque.ski/accuracy) and [`api.cirque.ski/v1/accuracy/live-summary`](https://api.cirque.ski/v1/accuracy/live-summary).
