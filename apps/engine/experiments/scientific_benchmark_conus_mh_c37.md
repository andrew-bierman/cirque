# Cirque-3.7-Edge-CONUS-MH Scientific Benchmark

- **Dataset**: `snotel_hrrr_3km_2026_backfill` multi-horizon (`24h/48h/72h`, `n=16,278`, unseen `2025-26` winter)
- **Method**: Heavy-bin `ha=0.07` (`alpha=0.20` base, `0.07` top-2 bins) on 8-bin `nwp_snow_cm` Mondrian conformal (`[3, 8, 14, 22, 32, 45, 70]`), `335.20 KB`
- **Promotion Gate**: **PROMOTE (US >= 48h)**

| Model | Overall CRPS | 24h CRPS | 48h CRPS | 72h CRPS | 80% Cov | >=30cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Cirque-3.6-Edge-CONUS-MH` (`ha=0.12`) | `3.3895 cm` | `2.7520 cm` | `4.6551 cm` | `6.2689 cm` | `78.42%` | `59.24%` |
| **`Cirque-3.7-Edge-CONUS-MH`** (`ha=0.07`) | **`3.3862 cm`** | **`2.7515 cm`** | **`4.6453 cm`** | **`6.2556 cm`** | **`78.65%`** | **`60.28%`** |
