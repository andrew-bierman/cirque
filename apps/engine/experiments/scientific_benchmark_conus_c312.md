# Cirque-3.12-Edge-CONUS Scientific Benchmark

- **Dataset**: `snotel_hrrr_3km_2026_backfill` (unseen `2025-26` winter, `506` stations, `n=11,654`)
- **Method**: Wider `160->80->40->3` MLP (`b50_tw0.04_wd5e-4_lr2e-3`, `seed=314`) with lossless 6-digit weight export (`max_abs_diff=1.81e-6 cm`, **`261.15 KB`** `< 300 KB`) + 6-bin `nwp_snow_cm` Mondrian conformal (`[4, 10, 18, 30, 50]`, `ha=0.08`)
- **Promotion Gate**: **PROMOTE** (`DM = -0.487`, `mean_diff = -0.00504`)

| Model | CRPS | MAE | 80% Cov | >=30cm Cov | Size |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Cirque-3.11-Edge-CONUS` (`128->64->32`) | `2.6858 cm` | `4.2769 cm` | `80.32%` | `42.48%` | `336.27 KB` |
| **`Cirque-3.12-Edge-CONUS`** (`160->80->40`) | **`2.6836 cm`** | **`4.2701 cm`** | **`80.12%`** | **`43.54%`** | **`261.15 KB`** |
