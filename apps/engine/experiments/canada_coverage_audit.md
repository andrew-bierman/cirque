# Canada & Coastal Mountain Live D1 Coverage Audit

- **Audited At:** `2026-12-17T16:13:16.004793+00:00`
- **Live Summary CA Region:** `{"key": "ca", "label": "Canada", "sampleCount": 198, "maeCm": 7.98, "crpsCm": 3.311, "coverage80pct": 0.242, "brier12in": 0.035}`
- **Route CA to CONUS:** `False`

## Live D1 by Resort

| Resort | N | MAE (cm) | CRPS (cm) | 80% Cov | Zero-Obs Misses | Under | Over |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `whistler-blackcomb` | 82 | 13.074 | 5.541 | 15.8% | 18/31 | 2 | 67 |
| `revelstoke` | 40 | 7.626 | 3.179 | 27.5% | 12/18 | 0 | 29 |
| `banff-sunshine` | 40 | 1.858 | 0.71 | 42.5% | 22/39 | 0 | 23 |
| `rogers-pass` | 36 | 3.559 | 1.265 | 19.4% | 0/0 | 4 | 25 |

## Live D1 by Edge Model Version

| Edge Model | N | MAE (cm) | CRPS (cm) | 80% Cov | Under | Over |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `cirque-2.2-global` | 5 | 2.214 | 0.904 | 40.0% | 0 | 3 |
| `cirque-2.3-global` | 28 | 2.624 | 0.981 | 46.4% | 4 | 11 |
| `cirque-3.0-global` | 18 | 3.563 | 1.377 | 44.4% | 0 | 10 |
| `cirque-joint-quantile-v3` | 16 | 9.776 | 4.156 | 0.0% | 2 | 14 |
| `edge-ml-global-v4` | 2 | 16.58 | 6.555 | 0.0% | 0 | 2 |
| `edge-ml-global-v5` | 8 | 6.5 | 2.417 | 50.0% | 0 | 4 |
| `edge-ml-global-v6` | 26 | 8.556 | 3.541 | 30.8% | 0 | 18 |
| `edge-ml-global-v7-mondrian` | 8 | 9.121 | 3.867 | 25.0% | 0 | 6 |
| `edge-ml-global-v8-arco-era5` | 69 | 12.063 | 5.095 | 4.3% | 0 | 66 |
| `edge-ml-v3` | 10 | 3.58 | 1.486 | 40.0% | 0 | 6 |
| `unknown` | 8 | 3.21 | 1.294 | 50.0% | 0 | 4 |

## Offline 2024–25 Canadian Holdout (`n=2379`, `38` stations)

| Model | CRPS (cm) | MAE (cm) | 80% Cov | Bias (cm) |
| --- | ---: | ---: | ---: | ---: |
| `Cirque-3.0-Edge-Global` | 2.9722 | 4.4312 | 81.6% | -1.460 |
| `Cirque-3.0-Edge-CONUS` | 3.8745 | 5.5289 | 71.8% | -4.247 |
