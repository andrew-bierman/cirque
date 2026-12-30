# Cirque-3.12-Edge-Global Scientific Benchmark

- **Dataset**: `global_mountain_arco_era5_v7` (ARCO-ERA5, 301 stations; evaluated across `v4`, `v5/v6`, and `v7` `2025` holdouts)
- **Method**: Uniform `alpha=0.21` across all 7 `nwp_snow_cm` Mondrian bins (`[3, 8, 15, 24, 36, 55]`) on `Cirque-3.11-Edge-Global` (`256.97 KB`)
- **Promotion Gate**: **PROMOTE** (`DM = -1.7461` on `v7`, `p = 0.0825`)

| Model | `v4` CRPS (`n=11,886`) | `v5/v6` CRPS (`n=15,074`) | `v7` CRPS (`n=15,160`) | `v5/v6` 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| `Cirque-3.11-Edge-Global` (`base=0.20, ha=0.21`) | `3.2677 cm` | `3.0981 cm` | `3.1345 cm` | `81.00%` |
| **`Cirque-3.12-Edge-Global`** (`uniform alpha=0.21`) | **`3.2668 cm`** | **`3.0967 cm`** | **`3.1335 cm`** | **`79.91%`** |
