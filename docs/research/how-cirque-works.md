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

## 3. From 18-Feature Teacher to 171 KB Edge Model (`Cirque-1`)

Large tree ensembles are accurate over complex terrain, but they are too heavy to run inside serverless edge workers in under 5 milliseconds. Cirque uses **teacher–student distillation**:

1. **Teacher Ensemble (`Cirque-1.4-Teacher-CONUS`):** An 18-feature CatBoost + LightGBM ensemble trained on **79,421 storms** across **487 Western US SNOTEL stations** (`CirqueBench-CONUS-v3`, `2021–2025`) learns non-linear terrain and upper-air interactions.
2. **Edge Student (`Cirque-1.4-Edge-CONUS`, `171 KB`):** A compact monotonic Quantile Multilayer Perceptron (`14 -> 128 -> 64 -> 32 -> 3`) distills the teacher's `p10`, `p50`, and `p90` snowfall quantiles into pure TypeScript math. Because the output layers use cumulative `softplus` steps, the low (`p10`), median (`p50`), and high (`p90`) estimates can never cross.
3. **Global Counterpart (`Cirque-1.6-Edge-Global`, `122 KB`):** Trained on **21,129 multi-horizon (`24h/48h/72h`) rows** across **65 mountain stations** in Europe, Japan, North America, Nordics, and the Southern Hemisphere (`CirqueBench-Global-v3`).

---

## 4. Calibrated Ranges Instead of False Precision

A single number like `"8 inches"` hides forecast uncertainty. Cirque uses **split-conformal calibration** on a held-out winter (`2023–24`) to widen or tighten the predicted `[p10, p90]` range so that real storm totals land inside the shaded range **~80% of the time** (`80.8%` on CONUS holdout, `80.7%` on Global holdout).

On the strict `2024–25` chronological holdout (`15,933` storms, `486` stations), **Cirque-1.4-Edge-CONUS** reduces Continuous Ranked Probability Score (CRPS) from **5.63 cm** (Raw HRRR 10:1) and **2.79 cm** (Censored-Normal EMOS) down to **2.61 cm**, with date-clustered Diebold–Mariano significance (`p = 2.20e-21` vs. EMOS).

---

## 5. Continuous Live Verification

Historical benchmarks are necessary, but live weather forecasts also need daily accountability. Every day, Cirque's worker archives issued forecasts in Cloudflare D1 and scores them against real **USDA SNOTEL** snow pillows (`WTEQ`) and snow-depth sensors (`SNWD`) plus international mountain stations alongside ECMWF, GFS, NBM, and HRRR. The public results live on [`/accuracy`](https://cirque.ski/accuracy) and [`api.cirque.ski/v1/accuracy/live-summary`](https://api.cirque.ski/v1/accuracy/live-summary).
