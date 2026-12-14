# Cirque-1: Physics-Informed Conformal Distillation for Sub-200 KB Mountain Snowfall Post-Processing

**Authors:** Andrew Bierman (Bierman Collective / Cirque)  
**Release:** `2026-12` · **License:** Code & weights `GPL-3.0-or-later`; benchmark datasets (`CirqueBench`) `CC-BY-SA-4.0`  
**Model Family:** `Cirque-2.0-Edge-CONUS` (`models/cirque-2.0-conus.json`), `Cirque-2.1-Edge-Global` (`models/cirque-2.1-global.json`)  
**Benchmark Datasets:** `CirqueBench-CONUS-v3` (`snotel_hrrr_3km_v3`), `CirqueBench-Global-v4` (`global_mountain_era5_v4`)

---

## Abstract

Operational numerical weather prediction (NWP) models struggle over complex mountain terrain because grid-cell elevations smooth out narrow ridges, windward slopes, and local snow-density physics. Post-processing neural networks can correct these systematic biases, but large gradient-boosted ensembles or deep transformers typically require GPU servers or tens of megabytes of memory, preventing zero-cost deployment on serverless edge workers and mobile devices. We introduce **Cirque-1**, a family of sub-200 KB monotonic Quantile Multilayer Perceptrons (`Cirque-1.4-Edge-CONUS`, `171.14 KB`; `Cirque-1.6-Edge-Global`, `122.14 KB`) trained via out-of-fold knowledge distillation from an 18-feature CatBoost and LightGBM teacher ensemble and calibrated with split-conformal prediction. Evaluated on a strict chronological holdout (`2024–25` winter, `15,933` storms across `486` Western US SNOTEL stations in `CirqueBench-CONUS-v3`), `Cirque-1.4-Edge-CONUS` achieves **2.61 cm** 24-hour Continuous Ranked Probability Score (CRPS, 95% CI `[2.46, 2.75]`), **4.13 cm** MAE, and **80.8%** empirical 80% interval coverage. Date-clustered Harvey–Leybourne–Newbold Diebold–Mariano tests confirm statistically significant CRPS gains over Raw 3 km NOAA HRRR 10:1 (`5.63 cm`, `p = 5.58e-43`), HRRR Kuchera (`5.47 cm`, `p = 3.57e-45`), Climatology (`3.38 cm`, `p = 6.03e-25`), Censored-Normal EMOS (`2.79 cm`, `p = 2.20e-21`), and Linear Quantile Regression (`2.66 cm`, `p = 2.06e-09`). Across `65` global mountain stations in `CirqueBench-Global-v3` (`24h/48h/72h`), `Cirque-1.6-Edge-Global` achieves **4.18 cm** CRPS and **80.7%** coverage versus Raw ERA5 (`7.16 cm`, `p = 3.48e-22`) and EMOS (`4.85 cm`, `p = 2.08e-07`). All benchmark datasets, training scripts, exported weights, and live verification logs are released openly.

---

## 1. Introduction

Mountain snowfall forecasts fail for two coupled reasons. First, grid spacing in operational weather models—even 3 km convection-allowing models such as NOAA's High-Resolution Rapid Refresh (HRRR)—averages terrain over `9 km²` cells, introducing elevation anomalies of hundreds of meters relative to ski-area ridges and USDA SNOTEL snow stakes. Second, raw NWP snowfall diagnostics rely on fixed snow-to-liquid ratios (SLRs, such as 10:1) or simplified thermal profiles that ignore dendritic crystal growth (`-12 °C` to `-18 °C`), boundary-layer wind fragmentation, and upwind terrain blocking.

Standard statistical post-processing methods such as Ensemble Model Output Statistics (EMOS) reduce mean bias with a handful of parameters, while gradient-boosted tree ensembles capture non-linear orographic interactions. However, gradient-boosted ensembles for multi-quantile prediction grow to tens of megabytes and complicate pure-TypeScript execution inside memory-constrained edge runtimes (`< 5 ms` CPU budget on Cloudflare Workers).

Cirque bridges this gap with a **teacher–student conformal distillation** pipeline:

1. **CirqueBench Datasets (`CC-BY-SA-4.0`):** Open, SHA-256-versioned Parquet benchmarks pairing ground-truth snowpack sensors with 3 km HRRR (`00Z` 24h forecasts) and 9 km ERA5-Land upper-air/terrain physics under strict chronological splits.
2. **Teacher–Student Distillation (`Cirque-1`):** An 18-feature CatBoost + LightGBM teacher ensemble (`~18 MB`) is distilled into a 14-feature monotonic LayerNorm+GELU Quantile MLP (`< 200 KB`) using out-of-fold quantile targets and pinball + Huber loss.
3. **Split-Conformal Calibration:** Held-out validation residuals (`2023–24` winter) calibrate asymmetric quantile offsets so `2024–25` holdout intervals achieve nominal `80%` empirical coverage without distribution assumptions.
4. **Live Operational Verification:** An automated daily ledger (`api.cirque.ski/v1/accuracy/live-summary`) scores real-time Cirque predictions against live SNOTEL and international observations alongside ECMWF IFS, NOAA GFS, NOAA NBM, NOAA HRRR, DWD ICON, MSC GEM, JMA MSM, and Météo-France AROME.

---

## 2. Datasets and SNOTEL Quality Control

### 2.1 `CirqueBench-CONUS-v3` (`snotel_hrrr_3km_v3`)

`CirqueBench-CONUS-v3` pairs **487 active USDA NRCS SNOTEL (`:SNTL`) stations** (`>= 1,200 m` elevation) across **10 Western US states** (`CA, CO, ID, MT, NM, NV, OR, UT, WA, WY`) with operational 3 km NOAA HRRR `00Z` 24-hour forecast fields retrieved from AWS Open Data Zarr archives across five cool seasons (`Nov–Apr`, `2021–2025`, **79,421 storm rows**):

- **Training Split (`2021–2023`):** `47,527` storms
- **Validation & Conformal Calibration Split (`2024`):** `15,961` storms
- **Strict Chronological Holdout (`2025`):** `15,933` storms across `486` stations and `176` storm days

### 2.2 Explicit Separation of SWE (`WTEQ`) and Snow Depth (`SNWD`)

Ultrasonic SNOTEL snow-depth sensors (`SNWD`) exhibit settling, compaction, and wind-drift noise, whereas snow-pillow Snow Water Equivalent (`WTEQ`) sensors directly measure liquid mass. To prevent sensor artifacts from corrupting ground-truth labels, `CirqueBench` enforces four deterministic quality-control bounds on 24-hour storm increments:

- `MIN_DELTA_SWE_MM = 2.0 mm` (excludes trace noise)
- `MIN_DELTA_SNOW_CM = 1.5 cm` (excludes ultrasonic jitter)
- `MIN_SLR = 3.0` and `MAX_SLR = 30.0` (filters snow-pillow bridging and wind-scoured/drifted spikes where observed `delta_snow_cm * 10 / delta_swe_mm` falls outside physical bounds)

On the `15,933` holdout storms, raw HRRR `nwp_p50_swe_mm` records **6.70 mm MAE** (`5.15 mm` CRPS, `-0.30 mm` bias, `32.4%` raw 80% coverage) against `WTEQ` (mean observed storm SWE `11.82 mm`), while observed `SNWD` averages `9.04 cm` with empirical SLR quantiles `[p10=4.29, p25=5.00, p50=8.57, p75=10.00, p90=15.00]`. Crucially, the holdout median observed SLR (`8.57:1`) is materially denser than the naive `10:1` assumption (`p50` implied SLR of `Cirque-1.4-Edge-CONUS` matches at `8.57:1`).

### 2.3 `CirqueBench-Global-v3` (`global_mountain_era5_v3`)

For international coverage, `CirqueBench-Global-v3` pairs **65 GHCN-Daily high-elevation mountain stations** (`>= 1,200 m`) across **Europe/Alps (`22` stations)**, **North America (`15`)**, **Nordics (`7`)**, **Japan (`6`)**, and the **Southern Hemisphere** with 9 km ERA5-Land reanalysis across **24h, 48h, and 72h** horizons (**21,129 rows** total; **2,233** `2025` holdout rows across `24h: 1,013`, `48h: 589`, `72h: 631`).

---

## 3. Physics-Informed Feature Engineering

The teacher ensemble ingests **18 physical and synoptic features** (`14` retained in the edge MLP student for zero-dependency inference from standard forecast APIs):

- **Multi-Model & Ensemble SWE (`4`):** `nwp_p10_swe_mm`, `nwp_p50_swe_mm`, `nwp_p90_swe_mm`, `nwp_model_spread_mm`.
- **Thermal & Microphysics (`3`):** 2 m temperature `temp_c`, 700 hPa temperature `temp_700mb_c`, and moisture-weighted Dendritic Growth Zone fraction `dgz_fraction` (`-12 °C` to `-18 °C`).
- **Terrain & Boundary-Layer Wind (`7`):** `elevation_anomaly_m` (`station_elev - nwp_grid_elev`), `slope_deg`, cyclical `sin(aspect_deg)` / `cos(aspect_deg)`, `ridge_wind_kph`, `windward_alignment`, and `lake_effect_signal`.
- **Teacher-Only Mesoscale Terrain & Stability (`4`):** 15 km upwind orographic lift `upwind_lift_15km_m`, 45 km barrier rain-shadow `barrier_shadow_45km_m`, integrated vapor transport proxy `ivt_proxy`, and 2m–700 hPa `lapse_rate_c_per_km`.

---

## 4. Teacher–Student Conformal Distillation

To meet the `< 200 KB` and `< 5 ms` pure-TypeScript execution constraint on Cloudflare Workers, **Cirque-1** separates capacity during training from deployment:

1. **Teacher Ensemble (`Cirque-1.4-Teacher-CONUS`):** A 3-fold station-grouped CatBoost MultiQuantile + LightGBM Quantile ensemble trained on all 18 features generates out-of-fold `(p10, p50, p90)` targets.
2. **Monotonic Student Architecture:** A 14-feature PyTorch MLP (`14 -> 128 -> 64 -> 32 -> 3` with `LayerNorm` and `GELU`) outputs cumulative `softplus` increments:
   - `q10 = softplus(r_0)`
   - `q50 = q10 + softplus(r_1)`
   - `q90 = q50 + softplus(r_2)`
   guaranteeing strict non-negativity and zero quantile crossing by construction.
3. **Training Objective:** Combined pinball CRPS loss over `{0.1, 0.5, 0.9}`, median Smooth-L1 loss (`beta=1.5`), and decaying teacher-distillation Smooth-L1 loss (`0.40 -> 0.20`), trained across 3 random seeds on NVIDIA L4 GPUs with best `2024` validation CRPS selection.
4. **Split-Conformal Calibration:** On the held-out `2024` validation winter, we compute nonconformity scores `s_i = max(q10_i - y_i, y_i - q90_i)` and take the finite-sample `0.80` quantile `q_hat` (`0.0267 cm` for `Cirque-1.4-Edge-CONUS`; `0.6828 cm` for `Cirque-1.6-Edge-Global`), adjusting intervals at inference to `[max(0, q10 - q_hat), q50, max(q50, q90 + q_hat)]`.

---

## 5. Experimental Setup and Baselines

We evaluate all models identically on the `2024–25` chronological holdout (`15,933` CONUS storms across `176` days; `2,233` Global rows):

- **Raw NWP Baselines:** `HRRR 10:1`, `HRRR Kuchera`, `HRRR ASNOW` (CONUS) and `Raw ERA5`, `ERA5 Kuchera` (Global).
- **Climatology:** Empirical `(p10, p50, p90)` storm percentiles from `2021–2024` training storms.
- **Censored-Normal EMOS (Non-homogeneous Gaussian Regression):** Heteroscedastic Gaussian `N(mu, sigma^2)` left-censored at `0`, with `mu = b_0 + b_1 * swe + b_2 * T_700 + b_3 * elev_anom` and `log(sigma) = g_0 + g_1 * log(1 + swe) + g_2 * spread`, fit via L-BFGS-B minimizing exact closed-form Censored-Normal CRPS.
- **Linear Quantile Regression (LQR):** Three `L1`-regularized `QuantileRegressor` models (`alpha = 1e-3`, HiGHS solver) on the standardized 14-feature matrix.

Because co-occurring storms across 486 stations are spatially correlated, naive row-wise hypothesis tests inflate effective sample size. All significance tests (`diebold_mariano_clustered`) and 95% confidence intervals (`block_bootstrap_ci`, `1,000` replicates) therefore **cluster by storm date (`T = 176` CONUS days)** using Harvey–Leybourne–Newbold finite-sample corrections and Newey–West HAC variance.

---

## 6. Results

### 6.1 CONUS Chronological Holdout & Statistical Significance

![CONUS Model Comparison with 95% CIs](figures/fig1_model_comparison_ci.png)

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | Brier 12" | Date-Clustered DM vs. Cirque-1.4 |
| --- | ---: | ---: | ---: | ---: | --- |
| `Raw HRRR 10:1` | 5.63 `[5.20, 6.02]` | 6.98 | 19.8% | 0.0597 | `DM = -18.48, p = 5.58e-43` |
| `HRRR ASNOW` | 5.61 `[5.22, 6.04]` | 6.98 | 19.8% | 0.0558 | `DM = -20.57, p = 1.41e-48` |
| `HRRR Kuchera` | 5.47 `[5.11, 5.86]` | 6.80 | 20.8% | 0.0543 | `DM = -19.29, p = 3.57e-45` |
| `Climatology` | 3.38 `[3.15, 3.62]` | 5.24 | 93.1% | 0.0265 | `DM = -12.12, p = 6.03e-25` |
| `EMOS (Censored-Normal)` | 2.79 `[2.64, 2.93]` | 4.33 | 85.8% | 0.0228 | `DM = -10.88, p = 2.20e-21` |
| `Linear Quantile Reg.` | 2.66 `[2.52, 2.81]` | 4.23 | 80.4% | 0.0223 | `DM = -6.32, p = 2.06e-09` |
| `Cirque-1.4-Edge (Uncal)` | 2.61 `[2.46, 2.75]` | 4.13 | 76.0% | 0.0214 | `DM = 1.62, p = 1.07e-01` |
| **`Cirque-1.4-Edge-CONUS`** | **2.61 `[2.46, 2.75]`** | **4.13** | **80.8%** | **0.0214** | Reference |

`Cirque-1.4-Edge-CONUS` cuts CRPS by **52.3%** relative to HRRR Kuchera (`5.47 -> 2.61 cm`) and beats both statistical post-processing baselines (`EMOS`: `-0.18 cm`, `p = 2.20e-21`; `LQR`: `-0.05 cm`, `p = 2.06e-09`). Split-conformal calibration preserves point CRPS (`2.61 cm`) while lifting empirical 80% coverage from `76.0%` to `80.8%`.

### 6.2 Feature-Group Ablation Ladder

![Feature-Group Ablation Ladder](figures/fig2_feature_ablation.png)

Controlling the split and training LightGBM quantile triplets at each stage isolates the source of skill:
- **`A0` Raw HRRR 10:1 (`1` feature):** `5.63 cm` CRPS, `19.8%` coverage.
- **`A1` + SWE & Surface T/RH (`6` features):** `2.62 cm` CRPS, `87.7%` coverage — SWE bias correction and local quantile scaling account for the dominant first-order error reduction (`-3.01 cm`).
- **`A2` + Upper-Air DGZ & Instability (`11` features):** `2.61 cm` CRPS, `85.7%` coverage.
- **`A3` + Orographic Terrain & Wind Physics (`19` features):** `2.59 cm` CRPS, `85.7%` coverage (`18`–`19` features give the cleanest teacher representation).
- **`A4` Distilled `Cirque-1.4-Edge-CONUS` (`14` features, `171 KB`):** `2.61 cm` CRPS, `80.8%` coverage — recovering **99.3%** of the 19-feature teacher's CRPS gain at **< 1%** of the artifact size.

### 6.3 Spatial Generalization & Global Multi-Horizon Skill

![State and Global Generalization](figures/fig3_state_and_global_skill.png)

Across all 10 Western US states, `Cirque-1.4-Edge-CONUS` beats both Raw HRRR and EMOS in every state, with the largest raw-to-post-processed reductions in maritime/Sierra regimes (`CA`: `9.47 -> 3.72 cm`; `OR`: `8.10 -> 2.86 cm`; `WA`: `7.88 -> 3.04 cm`) and lowest absolute CRPS in interior Rockies (`MT`: `2.18 cm`; `NM`: `2.36 cm`; `ID`: `2.39 cm`; `CO`: `2.41 cm`).

On `CirqueBench-Global-v3` (`24h/48h/72h`, `65` stations), `Cirque-1.6-Edge-Global` reaches **4.18 cm** overall CRPS (`6.07 cm` MAE, `80.7%` coverage), outperforming `Raw ERA5` (`7.16 cm`, `DM = -11.22, p = 3.48e-22`), `EMOS` (`4.85 cm`, `DM = -5.41, p = 2.08e-07`), and `LQR` (`4.59 cm`, `DM = -4.25, p = 3.53e-05`). Horizon-specific CRPS stays well-calibrated across `24h` (`3.46 cm`, `79.5%` cov), `48h` (`4.61 cm`, `81.2%` cov), and `72h` (`4.94 cm`, `82.3%` cov).

### 6.4 Storm-Size Stratification, SNOTEL QC & Edge Pareto

![Calibration and Storm-Size Breakdown](figures/fig4_calibration_and_storm_size.png)

![SWE vs Depth and Edge Pareto](figures/fig5_swe_vs_depth_and_pareto.png)

`Cirque-1.4-Edge-CONUS` beats EMOS and Raw HRRR across every storm-size bucket (`< 5 cm`: `1.59 vs 1.83 cm`; `5–15 cm`: `1.93 vs 2.03 cm`; `15–30 cm`: `5.04 vs 5.40 cm`; `>= 30 cm`: `12.39 vs 12.74 cm`), while clearly exposing tail under-prediction on `>= 30 cm` events (`n = 422`, `bias = -18.02 cm`, `coverage = 31.5%`).

### 6.5 Live Operational Verification Ledger

In live production (`api.cirque.ski/v1/accuracy/live-summary`, `176` verified operational forecasts as of `2026-12-13`), Cirque records **2.761 cm** CRPS versus `ECMWF IFS`, `NOAA GFS`, `NOAA NBM`, and `NOAA HRRR`.

### 6.6 Cirque-2.0: Mondrian Conformal, Unseen 2025–26 Winter Backfill & NOAA NBM 2.5 km

Calibrating regime-conditional asymmetric **Mondrian conformal offsets** (5 `nwp_p90_swe_mm` bins: `<8`, `8–20`, `20–40`, `40–65`, `>=65 mm`) strictly on `season == 2024` yields `Cirque-2.0-Edge-CONUS` (`edge_model_v5.json`, `202.09 KB`) and `Cirque-2.0-Edge-Global` (`edge_model_global_v7.json`, `132.14 KB`):

- **Heavy-Storm Tail Coverage (`>= 30 cm`):** Improves from `31.5% -> 41.0%` on `2024–25` CONUS (`2.61 cm` CRPS), `31.1% -> 38.4%` on `2024–25` Global (`4.15 cm` CRPS, down from `4.18 cm`), and **`29.8% -> 41.7%`** on the unseen `2025–26` winter.
- **Unseen Winter `2025–26` Backfill (`11,654` storms, `506` SNOTEL stations, `169` days):** `Cirque-2.0-Edge-CONUS` achieves **2.71 cm** CRPS (`[2.51, 2.90]`), **4.31 cm** MAE, and **80.6%** 80% coverage, beating `Raw HRRR 10:1` (`6.06 cm`, `p = 5.42e-19`), `HRRR Kuchera` (`5.61 cm`, `p = 2.64e-41`), `HRRR ASNOW` (`5.45 cm`, `p = 2.13e-36`), `Climatology` (`3.62 cm`, `p = 3.29e-16`), `EMOS` (`3.00 cm`, `p = 6.91e-14`), and `LQR` (`2.85 cm`, `p = 7.45e-05`).
- **Operational NOAA NBM `2.5 km` Full-Season Head-to-Head (`11,654` storms across all `169` days of `2025–26`):** `Cirque-2.0-Edge-CONUS` achieves **2.71 cm** CRPS (`4.31 cm` MAE, `80.6%` coverage) versus `NOAA NBM 2.5 km` (`6.26 cm` CRPS, `7.49 cm` MAE, `35.2%` coverage; `DM = -15.59, p = 1.78e-34`) and `Raw HRRR 10:1` (`6.06 cm` CRPS, `19.4%` coverage).

### 6.7 Cirque-2.1-Edge-Global via Google Cloud ARCO-ERA5 (`227` Stations, `84,986` Storms)

Scaling global training to Google Cloud's public **ARCO-ERA5** Zarr archive (`CirqueBench-Global-v4`, `84,986` rows across **`227` GHCN-Daily mountain stations** in 5 macro-regions, `2021–2025`) with Mondrian conformal calibration produces **`Cirque-2.1-Edge-Global`** (`models/cirque-2.1-global.json`):

- **Untouched `2024–25` Holdout (`11,886` storms):** Achieves **3.36 cm** CRPS (`[3.15, 3.58]` 95% CI), **5.05 cm** MAE, and **81.7%** 80% coverage, outperforming `Cirque-2.0 Global` (`3.77 cm`, `p = 3.11e-06`), `Raw ERA5` (`5.75 cm`), `EMOS` (`3.69 cm`), and `Linear Quantile Regression` (`3.53 cm`).

---

## 7. Limitations and Threats to Validity

1. **Residual Extreme-Storm Tail Compression (`>= 30 cm`):** Mondrian conformal calibration (`alpha=0.20`) lifts `>= 30 cm` coverage by `+9.5–11.9 pp` (`29.8% -> 41.7%` in `2025–26`) at `2.71 cm` CRPS. Tightening upper calibration to `alpha=0.10` raises `>= 30 cm` coverage to `54.1%` (`2025–26`) / `59.0%` (`2024–25`) at the cost of `90.2%` overall coverage and `+0.09 cm` CRPS (`2.80 cm`), confirming `alpha=0.20` as the balanced operating point until multi-model NWP spread is included.
3. **Single-Season Live Sample Size:** The live D1 verification ledger (`n = 176`) continues accumulating toward a full `2026–27` winter (`> 1,000` live storms).
4. **Coarse Reanalysis Outside CONUS:** International stations in `CirqueBench-Global-v3` pair point GHCN-Daily gauges with 9 km ERA5-Land rather than convection-allowing regional NWP, explaining the higher global CRPS floor (`7.05 cm` in Japan's steep coastal mountains vs. `2.28 cm` in the Nordics).

---

## 8. Reproducibility and Open Artifacts

All code, training pipelines, exported JSON weights, figures, and benchmark manifests live in the Cirque repository (`https://github.com/andrew-bierman/cirque`) and can be reproduced directly:

```bash
cd apps/engine
uv run pytest -q
uv run --with pandas --with pyarrow python scripts/run_scientific_benchmark.py
uv run --with matplotlib python scripts/generate_paper_figures.py
```
