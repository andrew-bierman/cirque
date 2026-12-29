# Cirque-3.5-Edge-CONUS (Colab T4 40-Run Sweep, 50/50 Res+Dir) vs Cirque-3.3-Edge-CONUS

- **Dataset**: `snotel_hrrr_3km_v3` (`train <= 2024`, `cal = 2025`) & unseen `2025-26` backfill (`n=11,654`)
- **Best Config / Seed**: `b50_tw0.25_lr2e-3` / `seed=1337` (cal pinball `1.29716`, heavy alpha `0.11`)
- **Artifact Size**: `335.48 KB`
- **Promote Gate**: `PASS`

| Model | CRPS (cm) | MAE (cm) | RMSE (cm) | Brier 12" | 80% Cov | >=30cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cirque-3.3-Edge-CONUS | 2.6958 | 4.2882 | 6.5877 | 0.0241 | 80.19% | 42.22% |
| **Cirque-3.5-Edge-CONUS** | **2.6933** | **4.2853** | **6.5864** | **0.0240** | **79.26%** | **42.22%** |
