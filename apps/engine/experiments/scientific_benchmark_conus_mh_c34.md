# Cirque-3.4-Edge-CONUS-MH (24h/48h/72h Multi-Horizon) vs Cirque-3.3-Edge-CONUS-MH

- **Dataset**: `snotel_hrrr_3km_v3` multi-horizon (`train <= 2024`, `cal = 2025`) & unseen `2025-26` backfill (`n=16,278` MH rows)
- **Best Config / Seed**: `b60_tw0.35_ep120` / `seed=777` (cal pinball `1.59994`)
- **Artifact Size**: `335.14 KB`
- **Promote Gate (vs Cirque-3.3-CONUS-MH)**: `PASS`

| Horizon | Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| 24-72h (`n=16,278`) | Cirque-3.3-Edge-CONUS-MH | 3.4118 | 5.3840 | 79.65% | 65.27% |
| 24-72h (`n=16,278`) | **Cirque-3.4-Edge-CONUS-MH** | **3.4030** | **5.3746** | **79.89%** | **65.02%** |
| 24h (`n=11,654`) | Cirque-3.3-Edge-CONUS-MH | 2.7668 | 4.3934 | 78.08% | 51.19% |
| 24h (`n=11,654`) | **Cirque-3.4-Edge-CONUS-MH** | **2.7544** | **4.3723** | **78.39%** | **50.13%** |
| 48h (`n=3,646`) | Cirque-3.3-Edge-CONUS-MH | 4.7167 | 7.3829 | 83.85% | 66.27% |
| 48h (`n=3,646`) | **Cirque-3.4-Edge-CONUS-MH** | **4.7027** | **7.3840** | **83.82%** | **66.14%** |
| 72h (`n=978`) | Cirque-3.3-Edge-CONUS-MH | 6.2325 | 9.7356 | 82.72% | 74.79% |
| 72h (`n=978`) | Cirque-3.4-Edge-CONUS-MH | 6.2874 | 9.8268 | 83.13% | 75.00% |
