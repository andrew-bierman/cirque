# Cirque Scientific Benchmark v2 (Unseen Winter 2025-26 Backfill & NOAA NBM)

Generated: `2026-12-13T20:30:24.711414+00:00`

## 1. Unseen Winter 2025-26 Holdout (11654 storms, 506 SNOTEL stations, 169 days)

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.0 |
|---|---|---|---|---|---|
| `raw_hrrr_10to1` | 6.06 [5.52, 6.61] | 7.53 | 19.4% | 40.1% | `DM=-10.0827, p=5.42e-19` |
| `hrrr_kuchera` | 5.61 [5.24, 6.05] | 6.97 | 19.9% | 40.9% | `DM=-18.0965, p=2.64e-41` |
| `hrrr_asnow` | 5.45 [5.03, 5.83] | 6.77 | 20.6% | 37.2% | `DM=-16.288, p=2.13e-36` |
| `climatology` | 3.62 [3.26, 4.01] | 5.57 | 92.4% | 0.0% | `DM=-9.0581, p=3.29e-16` |
| `emos_censored_normal` | 3.00 [2.77, 3.21] | 4.70 | 85.5% | 30.6% | `DM=-8.1743, p=6.91e-14` |
| `linear_quantile_reg` | 2.85 [2.63, 3.05] | 4.54 | 78.8% | 38.0% | `DM=-4.062, p=7.45e-05` |
| `cirque_1_4_edge_v4` | 2.72 [2.50, 2.93] | 4.31 | 79.7% | 29.8% | `DM=0.6502, p=5.16e-01` |
| `cirque_2_0_edge_v5_mondrian` | 2.71 [2.51, 2.90] | 4.31 | 80.6% | 41.7% | — |

## 2. Operational NOAA NBM 2.5km Comparison (3619 storms across 15 major 2025-26 storm days)

| Model | CRPS (cm) | MAE (cm) | 80% Cov |
|---|---|---|---|
| `raw_hrrr_10to1` | 6.27 | 7.89 | 22.0% |
| `noaa_nbm_2_5km` | 7.32 | 8.52 | 37.2% |
| `cirque_2_0_edge_v5_mondrian` | 3.22 | 5.11 | 79.5% |

Clustered DM (`Cirque-2.0` vs `NOAA NBM 2.5km`): `DM=-17.3301, p=7.43e-11`
