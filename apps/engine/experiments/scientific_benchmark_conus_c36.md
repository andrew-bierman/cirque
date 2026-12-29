# Cirque-3.6-Edge-CONUS (Low Teacher Weight `tw=0.10`, 50/50 Res+Dir) vs Cirque-3.5-Edge-CONUS

- **Dataset**: `snotel_hrrr_3km_v3` (`train <= 2024`, `cal = 2025`) & unseen `2025-26` backfill (`n=11,654`)
- **Best Config / Seed**: `b50_tw0.10_lr2e-3` / `seed=314` (cal pinball `1.29438`, heavy alpha `0.11`)
- **Artifact Size**: `336.46 KB`
- **Promote Gate**: `PASS`

| Model | CRPS (cm) | MAE (cm) | Brier 6" | Brier 12" | 80% Cov | >=30cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cirque-3.5-Edge-CONUS | 2.6933 | 4.2853 | 0.1156 | 0.0240 | 79.26% | 42.22% |
| **Cirque-3.6-Edge-CONUS** | **2.6921** | **4.2834** | **0.1153** | **0.0240** | **79.91%** | **43.80%** |
