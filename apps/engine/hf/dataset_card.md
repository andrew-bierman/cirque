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
pretty_name: Cirque Mountain Snowfall & 3km NOAA HRRR Benchmark Dataset
size_categories:
  - 10K<n<100K
---

# Cirque Mountain Snowfall Benchmark (`snotel_hrrr_3km_v2`)

An open, zero-leakage mountain snowfall dataset pairing **USDA NRCS SNOTEL** snowpack observations (`WTEQ` SWE, `SNWD` snow depth, `TOBS` temperature) with **3 km operational NOAA HRRR** (`00z` 24h forecast Zarr on AWS Open Data) and terrain/synoptic physics features across the Western United States.

## Dataset Summary

- **Dataset ID**: `snotel_hrrr_3km_v2`
- **Rows (Storm Events)**: `33,522`
- **Stations**: `197` active `:SNTL` stations (`>= 1,200 m` elevation)
- **States (8)**: `CA`, `CO`, `ID`, `MT`, `OR`, `UT`, `WA`, `WY`
- **Seasons (5 Cool Seasons, Nov–Apr)**: `2021`, `2022`, `2023`, `2024`, `2025`
  - **Train (`2021–2023`)**: `20,127` storms
  - **Validation / Conformal Calibration (`2024`)**: `6,632` storms
  - **Strict Chronological Holdout (`2025`)**: `6,763` storms
- **License**: `CC-BY-SA-4.0`

## Schema (`snotel_hrrr_3km_v2.parquet`)

| Column | Type | Description |
| --- | --- | --- |
| `date` | `string` | Storm date (`YYYY-MM-DD`, UTC) |
| `season` | `int64` | Cool season year (e.g., `2025` = Nov 2024 – Apr 2025) |
| `state` | `string` | US state code (`CA`, `CO`, `ID`, `MT`, `OR`, `UT`, `WA`, `WY`) |
| `station_id` | `string` | USDA SNOTEL station triplet (e.g., `766:UT:SNTL`) |
| `station_name` | `string` | Station name |
| `elevation_m` | `float64` | True station elevation (m) |
| `hrrr_elev_m` | `float64` | Nearest 3 km HRRR grid-cell elevation (m) |
| `elevation_anomaly_m` | `float64` | `elevation_m - hrrr_elev_m` (m) |
| `slope_deg` / `aspect_deg` | `float64` | Local terrain slope and aspect (degrees) |
| `nwp_p10_swe_mm`, `nwp_p50_swe_mm`, `nwp_p90_swe_mm`, `nwp_model_spread_mm` | `float64` | 3 km HRRR 24h precipitation / SWE proxy quantiles & spread (mm) |
| `temp_c`, `rh_pct` | `float64` | 2 m temperature (°C) and relative humidity (%) |
| `temp_700mb_c`, `temp_500mb_c` | `float64` | Upper-air 700 hPa and 500 hPa temperatures (°C) |
| `dgz_fraction` | `float64` | Dendritic Growth Zone (`-12°C..-18°C`) moisture-weighted fraction `[0, 1]` |
| `ridge_wind_kph`, `wind_dir_deg`, `windward_alignment` | `float64` | 700 hPa wind speed (kph), direction (deg), and aspect cosine alignment |
| `lake_effect_signal` | `float64` | Great Salt Lake NW-flow instability proxy `[0, 1]` |
| `upwind_lift_15km_m`, `barrier_shadow_45km_m` | `float64` | 3 km DEM upwind orographic lift (15 km) and barrier rain-shadow (45 km) |
| `ivt_proxy`, `lapse_rate_c_per_km` | `float64` | Integrated vapor transport proxy and 2m–700 hPa lapse rate (°C/km) |
| `obs_swe_mm`, `obs_slr`, `obs_snow_cm` | `float64` | Ground-truth 24h SNOTEL delta SWE (mm), SLR, and delta snow depth (cm) |
| `hrrr_asnow_cm`, `hrrr_kuchera_cm`, `hrrr_10to1_cm` | `float64` | Raw 3 km HRRR baseline snowfall forecasts (cm) |

## Global Multi-Horizon & Phase 6 Extensions (`snotel_hrrr_3km_v3` + `global_mountain_era5_v2` + `ghcn_mountain_global_v1.json`)

- **`snotel_hrrr_3km_v3.parquet` (Phase 6)**: `79,421` storm rows across `487` active `:SNTL` stations (`>= 1,200 m`) in `10` Western US states (`CA`, `CO`, `ID`, `MT`, `NM`, `NV`, `OR`, `UT`, `WA`, `WY`) paired with 3 km NOAA HRRR (`47,527` train / `15,961` val / `15,933` `2024–25` holdout; manifest `apps/engine/experiments/datasets/snotel_hrrr_3km_v3.json`).
- **`global_mountain_era5_v2.parquet` (Phase 5)**: `20,004` multi-horizon (`24h`, `48h`, `72h`) storm rows across `62` active GHCN-Daily mountain stations in **North America**, **Europe/Alps**, **Nordics**, **Japan**, and **S. Hemisphere** paired with 9 km ERA5-Land (`15,110` train / `2,813` val / `2,081` `2024–25` holdout; manifest `apps/engine/experiments/datasets/global_mountain_era5_v2.json`).
- **`ghcn_mountain_global_v1.json`**: Indexes `19` high-elevation (`>= 1,200 m`) NOAA GHCN-Daily stations from anonymous AWS Open Data (`s3://noaa-ghcn-pds/`) across the **Alps (`CH`, `AT`, `IT`)**, **Canada (`CA`)**, **Japan (`JP`)**, and **Norway (`NO`)**.
