# Cirque ML Roadmap (Real Atmospheric Science, Open Data, GPL-3.0)

Cirque's forecasting engine is built as a reproducible, open-source meteorological ML project — inspired by **WeatherBench 2 / WeatherBench-X**, **Pletcher/Steenburgh Snow-to-Liquid Ratio (SLR) research**, **`blaylockbk/Herbie`**, **`ecmwf/anemoi`**, **`NVIDIA/earth2studio`**, and **`SnoLIMIT`**.

## Core Principles
1. **Strict Zero-Leakage Verification**: Chronological seasonal splits (`train <= 2022–23`, `val = 2023–24`, `holdout = 2024–25`) plus **Leave-Region-Out (LRO)** spatial cross-validation across distinct mountain climates (Wasatch, Colorado Rockies, Tetons, Sierra Nevada, Cascades).
2. **Proper Probabilistic Scoring**: Every model is evaluated head-to-head against raw NWP using **CRPS**, **MAE**, **RMSE**, **Brier Score** (`>= 6"` & `>= 12"` powder thresholds), and **split-conformal 80% interval coverage**.
3. **3D Upper-Air & Terrain Physics**: Surface `2m` temperature fails in mountain storms. Cirque pairs SNOTEL snowpack observations (`WTEQ` SWE, `SNWD` snow depth) with `700 hPa` Dendritic Growth Zone (`-12°C..-18°C`) temperatures, `700 hPa` U/V ridge-level wind vectors, `500 hPa` lapse rates, and true station-to-grid elevation anomalies.
4. **Open Lineage & Copyleft**: Datasets are versioned as Parquet in Cloudflare R2 with SHA-256 manifests (`experiments/datasets/`), every training run is tracked in `experiments/runs/` + `experiments/leaderboard.md`, code & weights are `GPL-3.0`, and public dataset releases target `CC-BY-SA-4.0` on Hugging Face.

## Phases
- **Phase 1 — 10-Winter Multi-Region 3D ARCO-ERA5 + USDA SNOTEL** *(Complete — `snotel_era5_western_us_v1`, `2.90 cm` CRPS)*
  - Joined 10 winters (`2015–16` → `2024–25`) of active Western US USDA SNOTEL stations with ERA5-Land on Colab L4 GPU.
- **Phase 2 & 3a/3b — Operational 3 km NOAA HRRR (`197` SNOTEL Stations, `33,522` Storms) + Distilled Quantile MLP** *(Complete & Live in R2 `models/edge_model_v3.json`)*
  - Teacher-distilled PyTorch Quantile MLP (`2.76 cm` CRPS / `4.38 cm` MAE / `81.5%` 80% coverage vs. raw 3 km HRRR `5.76 cm` CRPS / `7.19 cm` MAE) + `snotel_hrrr_3km_v2.parquet` archived in R2 and Hugging Face kit ready.
- **Phase 4 — Global Multi-Continent Mountain Snow ML + Live Verification** *(Complete & Live in R2 `models/edge_model_global_v4.json`)*
  - Trained on `global_mountain_era5_v1` (GHCN-Daily + ERA5-Land across North America, Europe/Alps, Japan, Nordics, and S. Hemisphere): **`3.58 cm` CRPS / `5.06 cm` MAE / `78.6%` Cov** vs. raw ERA5 **`6.31 cm` CRPS / `6.64 cm` MAE / `10.8%` Cov**.
  - Elevation-band microclimate physics (valley inversion damping + summit wind-scour) and automated D1 SNOTEL verification ledger live via `GET /v1/accuracy/live-summary`.
- **Phase 5 — Multi-Horizon Global Scaling (`20,004` Storms) & Hugging Face Kit** *(Complete & Live in R2 `models/edge_model_global_v5.json`)*
  - Expanded `global_mountain_era5_v2` (`20,004` multi-horizon 24h/48h/72h storm rows across `62` stations in North America, Europe/Alps, Nordics, Japan, and S. Hemisphere).
  - **`edge_model_global_v5.json` (`121,952` bytes)**: **`3.49 cm` CRPS / `5.05 cm` MAE / `79.2%` Cov** at `24h` (vs. raw ERA5 `6.09 cm` CRPS / `6.48 cm` MAE), **`4.08 cm` CRPS / `79.8%` Cov** across all `24h–72h` horizons (vs. raw ERA5 `6.93 cm` CRPS / `14.8%` Cov), and cut Europe holdout CRPS from `7.67 cm` to `4.08 cm` while adding Japan holdout verification (`7.34 cm` CRPS).
  - Hugging Face release kit (`publish_hf.py` + `hf/dataset_card.md` + `hf/model_card.md`) verified via `--dry-run`; ready for `HF_TOKEN` upload.
- **Phase 6 — 487-Station 10-State CONUS Scaling (`79,421` Storms) + `edge_model_v4.json`** *(Complete & Promoted to R2 `models/edge_model_v4.json`)*
  - Scaled `snotel_hrrr_3km_v3` to `487` active Western US SNOTEL stations across `10` states (`CA, CO, ID, MT, NM, NV, OR, UT, WA, WY`) and `79,421` storms (`15,933` strict `2024–25` holdout storms).
  - **`edge_model_v4.json` (`171.14 KB`)**: **`2.61 cm` CRPS / `4.13 cm` MAE / `80.8%` Cov / `0.0214` Brier 12"** (beating Phase 3b's `2.76 cm` CRPS / `4.38 cm` MAE and raw 3 km HRRR + Kuchera `5.47 cm` CRPS / `6.80 cm` MAE / `20.8%` Cov); `snotel_hrrr_3km_v3.parquet` + `edge_model_v4.json` promoted to R2.
- **Phase 7 — Global Station Expansion (`21,129` Storms) + `edge_model_global_v6.json`** *(Complete & Promoted to R2 `models/edge_model_global_v6.json`)*
  - Expanded `global_mountain_era5_v3` to `65` stations and `21,129` multi-horizon (`24h/48h/72h`) storm rows (`2,233` strict `2024–25` holdout rows) by seeding Phase 5's `om_cache` and adding 5 newly fetched European mountain stations before hitting Open-Meteo's daily archive quota.
  - **`edge_model_global_v6.json` (`122,136` bytes)**: **`3.46 cm` CRPS / `5.04 cm` MAE / `79.5%` Cov** at `24h` (beating Phase 5's `3.49 cm` CRPS / `5.05 cm` MAE and raw ERA5 `6.09 cm` CRPS / `6.48 cm` MAE), **`4.18 cm` CRPS / `80.7%` Cov** across all `24h–72h` horizons (vs. raw ERA5 `7.16 cm` CRPS / `14.9%` Cov), and improved Japan holdout CRPS from `7.34 cm` to **`7.06 cm`** (`65.9%` Cov) and Nordics CRPS from `2.30 cm` to **`2.28 cm`**. Next: continue remaining Japan/S. Hemisphere/Nordics Open-Meteo fetches after daily quota reset.
- **Phase 8 — Multi-Horizon Operational CONUS (`24h/48h/72h`, `113,570` Rows)** *(Complete — Kept `edge_model_v4.json` Live in R2)*
  - Derived consecutive `24h` (`79,421`), `48h` (`25,876`), and `72h` (`8,273`) storm windows across `487` active Western US SNOTEL stations (`snotel_hrrr_3km_v3_multihorizon`, `22,975` strict `2024–25` holdout rows) and trained the 18-feature CatBoost + LightGBM teacher ensemble and 14-feature distilled PyTorch Quantile MLP on Colab NVIDIA L4 GPU (`run-20261213-080127-hrrr3km-p8`).
  - **Multi-horizon holdout (`24h/48h/72h`)**: **`3.23 cm` CRPS / `5.12 cm` MAE / `81.0%` Cov** overall (vs. raw 3 km HRRR + Kuchera `6.69 cm` CRPS / `8.70 cm` MAE / `23.9%` Cov), **`4.11 cm` CRPS / `6.51 cm` MAE / `82.1%` Cov** at `48h` (vs. HRRR + Kuchera `8.63 cm` CRPS), and **`5.49 cm` CRPS / `8.65 cm` MAE / `79.4%` Cov** at `72h` (vs. HRRR + Kuchera `11.91 cm` CRPS).
  - **Promotion gate**: `24h` CRPS was **`2.6929 cm`** (`4.27 cm` MAE / `80.9%` Cov) vs. `edge_model_v4.json` (`2.6062 cm`), so `edge_model_v4.json` remains the live US model in R2 (`models/edge_model_v4.json`).
