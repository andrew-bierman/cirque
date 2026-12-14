# Cirque Scientific Benchmark v2 (Full-Season 2025-26 & Operational NOAA NBM 2.5km)

Generated: `2026-12-14T00:28:04.701498+00:00`

## 1. Full-Season Unseen Winter 2025-26 (11654 storms, 506 SNOTEL stations, 169 days)

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.0 |
|---|---|---|---|---|---|
| `noaa_nbm_2_5km` | 6.26 [5.80, 6.64] | 7.49 | 35.2% | 36.1% | `DM=-15.5934, p=1.78e-34` |
| `raw_hrrr_10to1` | 6.06 [5.52, 6.65] | 7.53 | 19.4% | 40.1% | `DM=-10.0827, p=5.42e-19` |
| `hrrr_kuchera` | 5.61 [5.24, 5.99] | 6.97 | 19.9% | 40.9% | `DM=-18.0965, p=2.64e-41` |
| `hrrr_asnow` | 5.45 [5.01, 5.81] | 6.77 | 20.6% | 37.2% | `DM=-16.288, p=2.13e-36` |
| `emos_censored_normal` | 3.00 [2.77, 3.20] | 4.70 | 85.5% | 30.6% | `DM=-8.1742, p=6.92e-14` |
| `linear_quantile_reg` | 2.85 [2.62, 3.05] | 4.54 | 78.8% | 38.0% | `DM=-4.036, p=8.25e-05` |
| `cirque_1_4_edge_v4` | 2.72 [2.49, 2.90] | 4.31 | 79.7% | 29.8% | `DM=0.6502, p=5.16e-01` |
| `cirque_2_0_edge_v5` | 2.71 [2.49, 2.89] | 4.31 | 80.6% | 41.7% | — |
| `cirque_2_0_tail_alpha10` | 2.80 [2.60, 2.97] | 4.31 | 90.2% | 54.1% | `DM=-10.3469, p=1.01e-19` |

## 2. Extreme-Storm Tail Tradeoff (alpha=0.20 vs alpha=0.10 on Season 2025)

- `Cirque-2.0 (alpha=0.20)`: CRPS `2.607 cm`, 80% Cov `80.6%`, `>=30 cm` Cov `41.0%`
- `Tail Alpha=0.10`: CRPS `2.703 cm`, Overall Cov `90.8%`, `>=30 cm` Cov `59.0%`
