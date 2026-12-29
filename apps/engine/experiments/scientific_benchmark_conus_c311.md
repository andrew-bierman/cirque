# Cirque-3.11-Edge-CONUS Scientific Benchmark

- **Dataset**: `snotel_hrrr_3km_2026_backfill` (unseen `2025-26` winter, `506` stations, `n=11,654`)
- **Method**: `b50_tw0.04_wd5e-4_lr2e-3_beta1.0` (`seed=314`) + 6-bin `nwp_snow_cm` Mondrian conformal (`[4, 10, 18, 30, 50]`, `ha=0.08`), `336.27 KB`
- **Promotion Gate**: **PROMOTE** (`DM = -0.7685`, `mean_diff = -0.00505`)

| Model | CRPS | MAE | RMSE | 80% Cov | >=30cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Cirque-3.10-Edge-CONUS` (`tw=0.06`) | `2.6877 cm` | `4.2836 cm` | `6.5846 cm` | `79.63%` | `41.16%` |
| **`Cirque-3.11-Edge-CONUS`** (`tw=0.04`) | **`2.6858 cm`** | **`4.2769 cm`** | **`6.5807 cm`** | **`80.32%`** | **`42.48%`** |
