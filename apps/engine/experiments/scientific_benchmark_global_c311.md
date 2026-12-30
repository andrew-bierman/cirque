# Cirque-3.11-Edge-Global Scientific Benchmark

- **Dataset**: `global_mountain_arco_era5_v7` (ARCO-ERA5, 301 stations; evaluated across `v4`, `v5/v6`, and `v7` `2025` holdouts)
- **Method**: `ha=0.21` (`alpha=0.20` base, `0.21` top-2 bins) on 7-bin `nwp_snow_cm` Mondrian (`[3, 8, 15, 24, 36, 55]`) for `Cirque-3.10-Edge-Global` (`256.97 KB`)
- **Promotion Gate**: **PROMOTE** (`DM = -1.544` on `v7`)

| Model | `v4` CRPS (`n=11,886`) | `v5/v6` CRPS (`n=15,074`) | `v7` CRPS (`n=15,160`) | `v5/v6` 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| `Cirque-3.10-Edge-Global` (`ha=0.20`) | `3.2678 cm` | `3.0982 cm` | `3.1346 cm` | `81.01%` |
| **`Cirque-3.11-Edge-Global`** (`ha=0.21`) | **`3.2677 cm`** | **`3.0981 cm`** | **`3.1345 cm`** | **`81.00%`** |
