# Cirque ML Experiment Leaderboard

Chronological holdout benchmarks (`2024-25` winter and unseen `2025-26` CONUS backfill, zero future leakage; offline holdout evaluation, not live production accuracy).

| Run ID | Date (UTC) | Dataset | Hardware | EdgeV3 MAE | EdgeV3 CRPS | 80% Cov | Raw NWP MAE |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `run-20261230-cirque312-global` | 2026-12-30 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.0967 cm` CRPS) | Colab T4 (`7bin_g` uniform `alpha=0.21` on `3.10-global`, `256.97 KB`) | 4.70 cm | 3.10 cm | 79.9% | 6.45 cm |
| `run-20261230-cirque311-global` | 2026-12-30 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.0981 cm` CRPS) | Colab T4 (`7bin_g` `ha=0.21` on `3.10-global`, `256.97 KB`) | 4.70 cm | 3.10 cm | 81.0% | 6.45 cm |
| `run-20261229-cirque312-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6836 cm` CRPS, `43.5%` `>=30cm`) | Colab T4 (`160->80->40`, `tw=0.04`, `wd=5e-4`, `seed=314`, `round6` `261.15 KB`) | 4.27 cm | 2.68 cm | 80.1% | 6.97 cm |
| `run-20261229-cirque311-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6858 cm` CRPS, `42.5%` `>=30cm`) | Colab T4 (`b50_tw0.04_wd5e-4`, `seed=314`, `6bin` `ha=0.08`, `336.27 KB`) | 4.28 cm | 2.69 cm | 80.3% | 6.97 cm |
| `run-20261229-cirque310-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6877 cm` CRPS, `41.2%` `>=30cm`) | Colab T4 (`b50_tw0.06_wd5e-4`, `seed=314`, `6bin` `ha=0.08`, `336.30 KB`) | 4.28 cm | 2.69 cm | 79.6% | 6.97 cm |
| `run-20261229-cirque310-global` | 2026-12-29 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.0982 cm` CRPS) | Colab T4 (`g_recent20_wold0.70`, `wd=5e-4`, `seed=42`, `7bin_g` `ha=0.20`, `256.97 KB`) | 4.70 cm | 3.10 cm | 81.0% | 6.45 cm |
| `run-20261229-cirque37-conus-mh` (24-72h) | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; **promoted US >=48h**, `3.3862 cm` CRPS, `48h` `4.65 cm`) | Colab T4 (`8bin_mh` `ha=0.07` on `3.6-conus-mh`, `335.20 KB`) | 5.37 cm | 3.39 cm | 78.7% | — |
| `run-20261229-cirque39-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6881 cm` CRPS, `40.4%` `>=30cm`) | Colab T4 (`6bin_nwp_snow` Mondrian `ha=0.08` on `3.8-conus`, `336.36 KB`) | 4.28 cm | 2.69 cm | 79.7% | 6.97 cm |
| `run-20261229-cirque39-global` | 2026-12-29 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.0987 cm` CRPS) | Colab T4 (`7bin_g` uniform `ha=0.20` on `3.8-global`, `256.92 KB`) | 4.70 cm | 3.10 cm | 81.0% | 6.45 cm |
| `run-20261229-cirque38-global` | 2026-12-29 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.1025 cm` CRPS) | Colab T4 (`g_recent20_wold0.70`, `seed=42`, `7bin_g`, `256.92 KB`) | 4.70 cm | 3.10 cm | 81.1% | 6.45 cm |
| `run-20261229-cirque37-global` | 2026-12-29 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.1047 cm` CRPS) | Colab T4 (`7bin_nwp_snow` Mondrian conformal on `3.5-global`, `256.99 KB`) | 4.70 cm | 3.10 cm | 81.1% | 6.45 cm |
| `run-20261229-cirque36-conus-mh` (24-72h) | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; **promoted US >=48h**, `3.3895 cm` CRPS, `48h` `4.66 cm`) | Colab T4 (`8bin_nwp_snow` Mondrian conformal on `3.4-conus-mh`, `335.20 KB`) | 5.37 cm | 3.39 cm | 78.4% | — |
| `run-20261229-cirque38-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6905 cm` CRPS, `45.1%` `>=30cm`) | Colab T4 (`b50_tw0.08_wd5e-4` sweep, `seed=314`, `336.33 KB`) | 4.28 cm | 2.69 cm | 80.2% | 6.97 cm |
| `run-20261229-cirque37-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6908 cm` CRPS, `44.6%` `>=30cm`) | Colab T4 (`b50_tw0.08_lr2e-3` sweep, `seed=314`, `336.33 KB`) | 4.28 cm | 2.69 cm | 80.1% | 6.97 cm |
| `run-20261229-cirque36-global` | 2026-12-29 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.1065 cm` CRPS) | Colab T4 (`6bin_nwp_snow` Mondrian conformal on `3.5-global`, `256.97 KB`) | 4.70 cm | 3.11 cm | 81.1% | 6.45 cm |
| `run-20261229-cirque35-conus-mh` (24-72h) | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; **promoted US >=48h**, `3.3910 cm` CRPS, `48h` `4.67 cm`) | Colab T4 (`6bin_nwp_snow` Mondrian conformal on `3.4-conus-mh`, `335.15 KB`) | 5.37 cm | 3.39 cm | 78.8% | — |
| `run-20261229-cirque36-conus` | 2026-12-29 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6921 cm` CRPS, `43.8%` `>=30cm`) | Colab T4 (low-teacher `tw=0.10` 50/50 Res+Dir sweep, `seed=314`, `336.46 KB`) | 4.28 cm | 2.69 cm | 79.9% | 6.97 cm |
| `run-20261228-cirque35-global` | 2026-12-28 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`; **promoted** `3.1085 cm` CRPS) | Colab T4 (20-run 60/40 Res+Dir sweep, `seed=42`, `256.95 KB`) | 4.70 cm | 3.11 cm | 81.3% | 6.45 cm |
| `run-20261228-cirque34-global-v7` | 2026-12-28 | `global_mountain_era5_v7` (ARCO-ERA5, 301 stns, `v5/v6` `n=15,074`) | Hetzner cpx52 (5f CB+LGBM+XGB 70/30 Res+Dir -> 6-seed MLP, `257.35 KB`) | 4.70 cm | 3.11 cm | 81.2% | 6.45 cm |
| `run-20261228-cirque35-conus` | 2026-12-28 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `2.6933 cm` CRPS, `42.2%` `>=30cm`) | Colab T4 (40-run 50/50 Res+Dir sweep, `seed=1337`, `335.48 KB`) | 4.29 cm | 2.69 cm | 79.3% | 6.97 cm |
| `run-20261228-cirque33-global` | 2026-12-28 | `global_mountain_era5_v6_10yr` (ARCO-ERA5, 292 stns, `v5/v6` holdout `n=15,074`; **promoted**) | Hetzner cpx52 (5f CB+LGBM+XGB 70/30 Res+Dir -> 6-seed MLP, `257.63 KB`) | 4.70 cm | 3.12 cm | 81.3% | 6.45 cm |
| `run-20261228-cirque33-conus` | 2026-12-28 | `snotel_hrrr_3km_2026_backfill` (unseen `n=11,654`; **promoted** `42.2%` `>=30cm` cov) | CPU (5f 24f CB+LGBM+XGB 60/40 Res+Dir -> 5-seed MLP, `335.98 KB`) | 4.29 cm | 2.70 cm | 80.2% | 6.97 cm |
| `run-20261228-cirque34-conus-mh` (24-72h) | 2026-12-28 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; **promoted US >=48h**, `48h` `4.70 cm` CRPS) | Hetzner cpx52 (5f 24f CB+LGBM+XGB 60/40 Res+Dir MH `ep=120` -> MLP, `335.14 KB`) | 5.37 cm | 3.40 cm | 79.9% | — |
| `run-20261228-cirque33-conus-mh` (24-72h) | 2026-12-28 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; `72h` `6.23 cm` CRPS) | Hetzner cpx52 (5f 24f CB+LGBM+XGB 60/40 Res+Dir MH -> 5-seed MLP, `335.14 KB`) | 5.38 cm | 3.41 cm | 79.7% | — |
| `run-20261217-230450-cirque32-global-residual` | 2026-12-17 | `global_mountain_era5_v6_10yr` (ARCO-ERA5, 292 stns, `v5/v6` holdout `n=15,074`; **promoted**) | Colab GPU (5f CB+LGBM+XGB Kuchera-Residual -> 5-seed MLP, `270.06 KB`) | 4.71 cm | 3.12 cm | 81.3% | 6.45 cm |
| `run-20261216-035234-cirque31-conus-mh` (24-72h) | 2026-12-16 | `snotel_hrrr_3km_2026_backfill` (unseen MH `n=16,278`; **promoted US >=48h**) | Colab L4 (5f CB+LGBM+XGB MH -> 5-seed MLP, `365.96 KB`) | 5.42 cm | 3.44 cm | 79.8% | — |
| `run-20261216-035234-cirque31-conus-mh` (24h) | 2026-12-16 | `snotel_hrrr_3km_2026_backfill` (unseen 24h `n=11,654`; `48h` `4.73 cm` / `72h` `6.46 cm` CRPS) | Colab L4 (5f CB+LGBM+XGB MH -> 5-seed MLP, `365.96 KB`) | 4.42 cm | 2.78 cm | 78.2% | 6.97 cm |
| `run-20261215-210929-cirque30-global` | 2026-12-15 | `global_mountain_era5_v5` (ARCO-ERA5, 286 stns) | Colab L4 (5f CB+LGBM -> 5-seed EMA MLP) | 4.75 cm | 3.15 cm | 81.6% | 6.45 cm |
| `run-20261215-210103-cirque30-conus` | 2026-12-15 | `snotel_hrrr_3km_2026_backfill` (unseen, 5f CB+LGBM+XGB) | Colab L4 (5f 3-family -> 5-seed EMA MLP) | 4.29 cm | 2.70 cm | 80.4% | 6.97 cm |
| `run-20261215-084746-cirque24-conus` | 2026-12-15 | `snotel_hrrr_3km_2026_backfill` (unseen, 5f 18f LGBM Teacher) | CPU (LGBM Teacher -> Distilled MLP+Mondrian) | 4.29 cm | 2.70 cm | 79.8% | 6.97 cm |
| `run-20261215-061536-cirque23-global` | 2026-12-15 | `global_mountain_era5_v5` (ARCO-ERA5, 286 stns, v5 holdout) | CPU (LGBM Teacher -> Distilled MLP+Mondrian) | 4.76 cm | 3.15 cm | 81.2% | 6.45 cm |
| `run-20261215-032908-cirque22-global` | 2026-12-15 | `global_mountain_era5_v4` (ARCO-ERA5, 227 stns) | CPU (LGBM Teacher -> Distilled MLP+Mondrian) | 5.01 cm | 3.33 cm | 81.3% | 6.78 cm |
| `run-20261215-032908-cirque23-conus` | 2026-12-15 | `snotel_hrrr_3km_2026_backfill` (unseen, 18f Teacher) | CPU (LGBM Teacher -> Distilled MLP+Mondrian) | 4.33 cm | 2.72 cm | 77.8% | 6.97 cm |
| `run-20261214-233627-cirque22-conus` | 2026-12-14 | `snotel_hrrr_3km_2026_backfill` (unseen, 4-winter train) | CPU (PyTorch+Mondrian) | 4.33 cm | 2.72 cm | 79.5% | 6.97 cm |
| `run-20261213-234211-cirque21-global` | 2026-12-13 | `global_mountain_era5_v4` (ARCO-ERA5, 227 stns) | CPU (PyTorch+Mondrian) | 5.05 cm | 3.36 cm | 81.7% | 6.78 cm |
| `run-20261213-203025-cirque2-2026` | 2026-12-13 | `snotel_hrrr_3km_2026_backfill` (unseen) | CPU (Mondrian) | 4.31 cm | 2.71 cm | 80.6% | 6.97 cm |
| `run-20261213-200742-cirque2-mondrian` | 2026-12-13 | `snotel_hrrr_3km_v3` (2025) | CPU (Mondrian) | 4.13 cm | 2.61 cm | 80.6% | 6.80 cm |
| `run-20261213-200742-cirque2-global` | 2026-12-13 | `global_mountain_era5_v3` (2025) | CPU (Mondrian) | 6.07 cm | 4.15 cm | 80.6% | 7.91 cm |
| `run-20261213-055514-hrrr3km-p6` | 2026-12-13 | `snotel_hrrr_3km_v3` | NVIDIA L4 | 4.13 cm | 2.61 cm | 80.8% | 6.80 cm |
| `run-20261213-080127-hrrr3km-p8` (24h) | 2026-12-13 | `snotel_hrrr_3km_v3_multihorizon` | NVIDIA L4 | 4.27 cm | 2.69 cm | 80.9% | 6.80 cm |
| `run-20261213-080127-hrrr3km-p8` (24-72h) | 2026-12-13 | `snotel_hrrr_3km_v3_multihorizon` | NVIDIA L4 | 5.12 cm | 3.23 cm | 81.0% | 8.70 cm |
| `run-20261213-062745-global-p7` (24h) | 2026-12-13 | `global_mountain_era5_v3` | NVIDIA L4 | 5.04 cm | 3.46 cm | 79.5% | 6.48 cm |
| `run-20261213-062745-global-p7` (24-72h) | 2026-12-13 | `global_mountain_era5_v3` | NVIDIA L4 | 6.07 cm | 4.18 cm | 80.7% | 7.91 cm |
| `run-20261213-033100-global-p5` (24h) | 2026-12-13 | `global_mountain_era5_v2` | NVIDIA L4 | 5.05 cm | 3.49 cm | 79.2% | 6.48 cm |
| `run-20261213-033100-global-p5` (24-72h) | 2026-12-13 | `global_mountain_era5_v2` | NVIDIA L4 | 5.96 cm | 4.08 cm | 79.8% | 7.67 cm |
| `run-20261213-025354-global-p4` | 2026-12-13 | `global_mountain_era5_v1` | NVIDIA L4 | 5.06 cm | 3.58 cm | 78.6% | 6.64 cm |
| `run-20261213-003649-hrrr3km-p3b` | 2026-12-13 | `snotel_hrrr_3km_v2` | NVIDIA L4 | 4.38 cm | 2.76 cm | 81.5% | 7.19 cm |
| `run-20261212-072358-hrrr3km-p3a` | 2026-12-12 | `snotel_hrrr_3km_v2` | NVIDIA L4 | 5.02 cm | 3.52 cm | 81.1% | 7.19 cm |
| `run-20261212-034846-hrrr3km` | 2026-12-12 | `snotel_hrrr_3km_v1` | NVIDIA L4 | 4.98 cm | 3.62 cm | 83.7% | 7.24 cm |
| `run-20261212-013324-era5-10yr` | 2026-12-12 | `snotel_era5_western_us_v1` | NVIDIA L4 | 4.53 cm | 3.34 cm | 78.4% | 5.97 cm |
| `run-20261212-012203-era5-10yr` | 2026-12-12 | `snotel_era5_western_us_v1` | NVIDIA L4 | 4.53 cm | 3.34 cm | 78.4% | 5.97 cm |
