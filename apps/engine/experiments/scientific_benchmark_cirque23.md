# Teacher-Distilled Cirque-2.3 (CONUS) & Cirque-2.2 (Global) Benchmarks

## 1. CONUS (`2025–26` Unseen Holdout, `11,654` storms, `506` stations)

Promotion gate: `promote=False`

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.3 |
|---|---|---|---|---|---|
| `cirque_2_0_edge_conus` | 2.71 [2.49, 2.89] | 4.31 | 80.6% | 41.7% | `DM=-0.1526, p=8.79e-01` |
| `cirque_2_3_edge_conus` | 2.72 [2.49, 2.92] | 4.33 | 77.8% | 30.1% | — |

## 2. Global (`CirqueBench-Global-v4`, `11,886` `2024–25` holdout storms, `227` stns)

Promotion gate: `promote=True`

| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.2 |
|---|---|---|---|---|---|
| `cirque_2_1_edge_global` | 3.36 [3.15, 3.58] | 5.05 | 81.7% | 34.9% | `DM=-0.1473, p=8.83e-01` |
| `cirque_2_2_edge_global` | 3.33 [3.12, 3.56] | 5.01 | 81.3% | 32.0% | — |
