# Cirque ML Roadmap (Real Atmospheric Science, Open Data, GPL-3.0)

Cirque's forecasting engine is built as a reproducible, open-source meteorological ML project — inspired by **WeatherBench 2 / WeatherBench-X**, **Pletcher/Steenburgh Snow-to-Liquid Ratio (SLR) research**, **`blaylockbk/Herbie`**, **`ecmwf/anemoi`**, **`NVIDIA/earth2studio`**, and **`SnoLIMIT`**.

## Core Principles
1. **Strict Zero-Leakage Verification**: Chronological seasonal splits (`train <= 2022–23`, `val = 2023–24`, `holdout = 2024–25`) plus **Leave-Region-Out (LRO)** spatial cross-validation across distinct mountain climates (Wasatch, Colorado Rockies, Tetons, Sierra Nevada, Cascades).
2. **Proper Probabilistic Scoring**: Every model is evaluated head-to-head against raw NWP using **CRPS**, **MAE**, **RMSE**, **Brier Score** (`>= 6"` & `>= 12"` powder thresholds), and **split-conformal 80% interval coverage**.
3. **3D Upper-Air & Terrain Physics**: Surface `2m` temperature fails in mountain storms. Cirque pairs SNOTEL snowpack observations (`WTEQ` SWE, `SNWD` snow depth) with `700 hPa` Dendritic Growth Zone (`-12°C..-18°C`) temperatures, `700 hPa` U/V ridge-level wind vectors, `500 hPa` lapse rates, and true station-to-grid elevation anomalies.
4. **Open Lineage & Copyleft**: Datasets are versioned as Parquet in Cloudflare R2 with SHA-256 manifests (`experiments/datasets/`), every training run is tracked in `experiments/runs/` + `experiments/leaderboard.md`, code & weights are `GPL-3.0`, and public dataset releases target `CC-BY-SA-4.0` on Hugging Face.

## Phases
- **Phase 1 — 10-Winter Multi-Region 3D ARCO-ERA5 + USDA SNOTEL** *(Active)*
  - Join 10 winters (`2015–16` → `2024–25`) of active Western US USDA SNOTEL stations with Google Cloud **ARCO-ERA5 3D Zarr** on Colab GPU.
  - Benchmark `EdgeModelV3` (LightGBM Joint Quantile + Split-Conformal, `< 200 KB` Cloudflare Worker weights) and `CatBoost GPU MultiQuantile` against raw ERA5 `10:1` and ERA5 `Kuchera`.
- **Phase 2 — Operational 3 km NOAA HRRR + NBM Forecast Archive (`Herbie`)**
  - Pull real historical 24h/48h/72h operational `s3://hrrrzarr` and NBM forecasts via `Herbie` across 500–800+ SNOTEL stations on Colab A100 so Cirque is scored head-to-head against real operational NWP forecast errors.
- **Phase 3 — Elevation-Band Microclimates & Hugging Face Open Release**
  - Model Base / Mid / Summit vertical profiles (inversions, rain-snow snowline transitions, ridge wind-scour) and publish the versioned `CC-BY-SA-4.0` Parquet dataset + `GPL-3.0` model cards to Hugging Face.
- **Phase 4 — Continuous Live WeatherBench-Style Verification**
  - Automated Cloudflare Cron + D1 SNOTEL verification ledger scoring Cirque vs. raw HRRR, ECMWF IFS, NBM, ICON, and GFS every day of the winter season.
