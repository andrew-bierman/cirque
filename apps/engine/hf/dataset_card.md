---
license: cc-by-sa-4.0
task_categories:
  - tabular-regression
language:
  - en
tags:
  - meteorology
  - snow
  - mountain-weather
  - hrrr
  - snotel
  - ghcn-daily
  - arco-era5
  - probabilistic-forecasting
pretty_name: CirqueBench Mountain Snowfall & 3km NOAA HRRR / ARCO-ERA5 Benchmark
size_categories:
  - 100K<n<1M
---

# CirqueBench Mountain Snowfall Datasets (`CirqueBench-CONUS-v3` & `global_mountain_era5_v6_10yr`)

Open, zero-leakage mountain snowfall benchmark datasets pairing ground-truth snowpack observations (**USDA NRCS SNOTEL** `WTEQ` SWE and `SNWD` depth; **NOAA GHCN-Daily** mountain stations) with operational **3 km NOAA HRRR** (`00Z` 24h forecast Zarr on AWS Open Data), **2.5 km NOAA NBM**, and **Google Cloud ARCO-ERA5** upper-air/terrain physics features.

> **Evaluation Scope:** All metrics derived from these datasets are **offline chronological holdout benchmarks**, not live production forecast accuracy.

## 1. `CirqueBench-CONUS-v3` (`snotel_hrrr_3km_v3.parquet` & `snotel_hrrr_3km_2026_backfill`)

- **Core `24h` Dataset (`snotel_hrrr_3km_v3.parquet`):** `79,421` storm events across **5 cool seasons (`Nov–Apr`, `2021–2025`)** and `487` active `:SNTL` stations (`>= 1,200 m`) across **10 Western US states** (`CA, CO, ID, MT, NM, NV, OR, UT, WA, WY`).
  - Chronological splits: `47,527` train (`2021–2023`) · `15,961` conformal calibration (`2024`) · `15,933` strict holdout (`2025`, `486` stations, `176` storm days).
- **Multi-Horizon Dataset (`snotel_hrrr_3km_v3_multihorizon`):** `113,570` rows (`24h: 79,421`, `48h: 25,876`, `72h: 8,273`; `90,595` train `<= 2024` / `22,975` calibration `2025`) used to train `Cirque-3.1-Edge-CONUS-MH`.
- **Unseen `2025–26` Backfill (`snotel_hrrr_3km_2026_backfill`):** `11,654` `24h` storms (`16,278` multi-horizon `24h/48h/72h` rows: `11,654` `24h`, `3,646` `48h`, `978` `72h`) across `506` SNOTEL stations (`2025-11-01` to `2026-04-30`), matched against operational `3 km` NOAA HRRR and `2.5 km` NOAA NBM for strict unseen holdout evaluation of `Cirque-3.0-Edge-CONUS` and `Cirque-3.1-Edge-CONUS-MH`.
- **SNOTEL QC Bounds (Explicit `WTEQ` vs. `SNWD` Separation):**
  - `MIN_DELTA_SWE_MM = 2.0 mm`, `MIN_DELTA_SNOW_CM = 1.5 cm`, `3.0 <= obs_slr <= 30.0`.
  - Holdout raw HRRR SWE MAE: `6.70 mm` (`32.4%` raw 80% coverage); holdout median observed SLR: `8.57:1` (`p10=4.29`, `p90=15.00`).

## 2. `CirqueBench-Global-v6` (`global_mountain_era5_v6_10yr.parquet`)

- **Rows:** `151,976` multi-horizon (`24h`, `48h`, `72h`) storm rows across **`292` GHCN-Daily mountain stations** in **5 macro-regions** (`North America`, `Nordics`, `Europe`, `Japan`, `S. Hemisphere`).
- **Source & Lineage:** Paired against Google Cloud `gs://gcp-public-data-arco-era5` Zarr (`noaa-ghcn-daily+gcp-public-data-arco-era5-zarr`), seasons `2019–2025` (`4,464,521` bytes, R2 key `datasets/global_mountain_era5_v6_10yr.parquet`, manifest `experiments/datasets/global_mountain_era5_v6_10yr.json`).
- **Chronological Holdout (`2024–25`, `n=15,074`):** North America (`6,947`), Nordics (`6,298`), Europe (`1,730`), and Japan (`99`), used to validate `Cirque-3.0-Edge-Global` and `Cirque-3.2-Edge-Global-Residual` alongside the legacy `v4` (`n=11,886`) and `v5` (`106,275` rows, `286` stations) benchmarks.
- **Known Coverage Gaps:** Japan (`n=99` holdout, `0` rows in the `2023–24` calibration split) and S. Hemisphere remain sparse and are prioritized for future station backfill.

## License & Citation

- **Datasets:** `CC-BY-SA-4.0`
- **Code & Weights (`Cirque-3`):** `GPL-3.0-or-later` (`https://github.com/andrew-bierman/cirque`)
- **Technical White Paper:** `docs/research/cirque-mountain-snowfall-paper.md` (and `https://cirque.ski/research`)
