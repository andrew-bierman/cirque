# Cirque Scientific Benchmark v1

Generated: `2026-12-13T08:07:57.624047+00:00`

## 1. CONUS Chronological Holdout (Season 2025, 487 SNOTEL Stations)

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | Brier 12" | DM vs Edge v4 (p-value) |
|---|---|---|---|---|---|
| `raw_hrrr_10to1` | 5.63 [5.20, 6.02] | 6.98 | 19.8% | 0.0597 | `DM=-18.48, p=5.58e-43` |
| `hrrr_kuchera` | 5.47 [5.11, 5.86] | 6.80 | 20.8% | 0.0543 | `DM=-19.29, p=3.57e-45` |
| `hrrr_asnow` | 5.61 [5.22, 6.04] | 6.98 | 19.8% | 0.0558 | `DM=-20.57, p=1.41e-48` |
| `climatology` | 3.38 [3.15, 3.62] | 5.24 | 93.1% | 0.0265 | `DM=-12.12, p=6.03e-25` |
| `emos_censored_normal` | 2.79 [2.64, 2.93] | 4.33 | 85.8% | 0.0228 | `DM=-10.88, p=2.20e-21` |
| `linear_quantile_reg` | 2.66 [2.52, 2.81] | 4.23 | 80.4% | 0.0223 | `DM=-6.32, p=2.06e-09` |
| `edge_v4_uncalibrated` | 2.61 [2.46, 2.75] | 4.13 | 76.0% | 0.0214 | `DM=1.62, p=1.07e-01` |
| `edge_v4_conformal` | 2.61 [2.46, 2.75] | 4.13 | 80.8% | 0.0214 | — |

## 2. Feature-Group Ablation Ladder

| Stage | Features | Uncal CRPS | Conformal CRPS | 80% Cov |
|---|---|---|---|---|
| `A0_raw_hrrr` (Raw 3km HRRR 10:1) | 1 | 5.63 | 5.63 | 19.8% |
| `A1_swe_surface` (SWE + Surface T/RH) | 6 | 2.62 | 2.62 | 87.7% |
| `A2_upper_air_dgz` (+ Upper-Air DGZ & Instability) | 11 | 2.61 | 2.61 | 85.7% |
| `A3_orographic_physics` (+ Orographic Terrain & Wind Physics (Full 18f)) | 19 | 2.59 | 2.59 | 85.7% |
| `A4_edge_v4_distilled_mlp` (Distilled 14f Quantile MLP (Edge v4, 171 KB)) | 14 | 2.61 | 2.61 | 80.8% |

## 3. Global Multi-Horizon Holdout (Season 2025, 65 Stations)

| Model | CRPS (cm) | MAE (cm) | 80% Cov | DM vs Global v6 |
|---|---|---|---|---|
| `raw_era5` | 7.16 | 7.91 | 14.9% | `DM=-11.22, p=3.48e-22` |
| `era5_kuchera` | 8.90 | 10.63 | 17.4% | `DM=-9.29, p=7.60e-17` |
| `emos_censored_normal` | 4.85 | 7.07 | 83.1% | `DM=-5.41, p=2.08e-07` |
| `linear_quantile_reg` | 4.59 | 6.84 | 78.9% | `DM=-4.25, p=3.53e-05` |
| `global_v6_conformal` | 4.18 | 6.07 | 80.7% | — |

