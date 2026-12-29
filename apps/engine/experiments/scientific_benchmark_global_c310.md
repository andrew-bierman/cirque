# Cirque-3.10-Edge-Global Scientific Benchmark

- **Dataset**: `global_mountain_arco_era5_v7` (ARCO-ERA5, 301 stations; evaluated across `v4`, `v5/v6`, and `v7` `2025` holdouts)
- **Method**: `g_recent20_wold0.70` (`season >= 2020 = 1.0`, `<2020 = 0.70`) with `weight_decay = 5e-4` (`seed=42`) + uniform `7bin_g` (`[3, 8, 15, 24, 36, 55]`, `alpha=0.20`), `256.97 KB`
- **Promotion Gate**: **PROMOTE** (`DM = -1.4125` on `v7`)

| Model | `v4` CRPS (`n=11,886`) | `v5/v6` CRPS (`n=15,074`) | `v7` CRPS (`n=15,160`) | `v5/v6` MAE | `v5/v6` 80% Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Cirque-3.9-Edge-Global` (`wd=2e-4`) | `3.2687 cm` | `3.0987 cm` | `3.1351 cm` | `4.6975 cm` | `80.99%` |
| **`Cirque-3.10-Edge-Global`** (`wd=5e-4`) | **`3.2678 cm`** | **`3.0982 cm`** | **`3.1346 cm`** | **`4.6968 cm`** | **`81.01%`** |
