# Cirque-2.2-Edge-CONUS Benchmark (Unseen Winter 2025–26)

Trained on `2021–2024` (`n = 63488`), calibrated on `2024–25` (`n = 15933`), evaluated strictly out-of-time on `2025–26` (`n = 11654` storms, `506` SNOTEL stations, `169` days). Promotion gate: `Cirque-2.0-Edge-CONUS` remains live (`2.71` vs `2.72 cm` CRPS).

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.2 |
|---|---|---|---|---|---|
| `hrrr_kuchera` | 5.61 [5.24, 5.99] | 6.97 | 19.9% | 40.9% | `DM=-18.4144, p=3.75e-42` |
| `hrrr_asnow` | 5.45 [5.01, 5.81] | 6.77 | 20.6% | 37.2% | `DM=-17.5608, p=7.23e-40` |
| `emos_censored_normal` | 3.00 [2.77, 3.20] | 4.70 | 85.5% | 30.6% | `DM=-9.2502, p=1.00e-16` |
| `linear_quantile_reg` | 2.85 [2.62, 3.05] | 4.54 | 78.8% | 38.0% | `DM=-5.4162, p=2.08e-07` |
| `cirque_2_0_edge_conus` | 2.71 [2.49, 2.89] | 4.31 | 80.6% | 41.7% | `DM=-0.5038, p=6.15e-01` |
| `cirque_2_2_edge_conus` | 2.72 [2.49, 2.91] | 4.33 | 79.5% | 34.0% | — |
