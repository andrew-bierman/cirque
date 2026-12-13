# CirqueBench-Global-v4 (ARCO-ERA5 + GHCN-Daily) Holdout Benchmark

Dataset: `84986` rows across `227` mountain stations ({'North America': 56157, 'Nordics': 20479, 'Europe': 8126, 'Japan': 175, 'S. Hemisphere': 49}); `2024-25` holdout `n = 11886`.

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | DM vs Cirque-2.1 (v8) |
|---|---|---|---|---|
| `raw_era5_10to1` | 5.75 [5.42, 6.11] | 6.78 | 22.0% | `DM=-10.2678, p=9.24e-20` |
| `emos_censored_normal` | 3.69 [3.44, 3.98] | 5.46 | 83.4% | `DM=-5.9731, p=1.22e-08` |
| `linear_quantile_reg` | 3.53 [3.32, 3.79] | 5.30 | 79.7% | `DM=-4.4979, p=1.23e-05` |
| `lgbm_conformal_14f` | 3.30 [3.08, 3.54] | 4.95 | 80.7% | `DM=1.0266, p=3.06e-01` |
| `cirque_2_0_global_v7` | 3.77 [3.49, 4.07] | 5.56 | 76.4% | `DM=-4.815, p=3.11e-06` |
| `cirque_2_1_global_v8` | 3.36 [3.15, 3.58] | 5.05 | 81.7% | — |
