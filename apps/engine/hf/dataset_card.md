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
  - probabilistic-forecasting
pretty_name: CirqueBench Mountain Snowfall & 3km NOAA HRRR Benchmark
size_categories:
  - 10K<n<100K
---

# CirqueBench Mountain Snowfall Datasets (`CirqueBench-CONUS-v3` & `CirqueBench-Global-v3`)

Open, zero-leakage mountain snowfall benchmark datasets pairing ground-truth snowpack observations (**USDA NRCS SNOTEL** `WTEQ` SWE and `SNWD` depth; **NOAA GHCN-Daily** mountain stations) with operational **3 km NOAA HRRR** (`00Z` 24h forecast Zarr on AWS Open Data) and **9 km ERA5-Land** upper-air/terrain physics features.

## 1. `CirqueBench-CONUS-v3` (`snotel_hrrr_3km_v3.parquet`)

- **Rows (Storm Events):** `79,421` across **5 cool seasons (`Nov–Apr`, `2021–2025`)**
- **Stations:** `487` active `:SNTL` stations (`>= 1,200 m`) across **10 Western US states** (`CA, CO, ID, MT, NM, NV, OR, UT, WA, WY`)
- **Chronological Splits:** `47,527` train (`2021–2023`) · `15,961` conformal calibration (`2024`) · `15,933` strict holdout (`2025`, `486` stations, `176` storm days)
- **SNOTEL QC Bounds (Explicit `WTEQ` vs. `SNWD` Separation):**
  - `MIN_DELTA_SWE_MM = 2.0 mm`, `MIN_DELTA_SNOW_CM = 1.5 cm`, `3.0 <= obs_slr <= 30.0`
  - Holdout raw HRRR SWE MAE: `6.70 mm` (`32.4%` raw 80% coverage); holdout median observed SLR: `8.57:1` (`p10=4.29`, `p90=15.00`)

## 2. `CirqueBench-Global-v3` (`global_mountain_era5_v3.parquet`)

- **Rows:** `21,129` multi-horizon (`24h`, `48h`, `72h`) rows across **65 GHCN-Daily mountain stations** in **Europe/Alps (`22`)**, **North America (`15`)**, **Nordics (`7`)**, **Japan (`6`)**, and **S. Hemisphere**
- **Holdout (`2025`):** `2,233` rows (`24h: 1,013` · `48h: 589` · `72h: 631`)
- **Index Manifest:** `ghcn_mountain_global_v1.json`

## License & Citation

- **Datasets:** `CC-BY-SA-4.0`
- **Code & Weights (`Cirque-1`):** `GPL-3.0-or-later` (`https://github.com/andrew-bierman/cirque`)
- **Technical White Paper:** `docs/research/cirque-mountain-snowfall-paper.md` (and `https://cirque.ski/research`)
