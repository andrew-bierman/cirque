# Cirque-3.5-Edge-Global (Colab T4 20-Run Sweep, 60/40 Res+Dir on v7) vs Cirque-3.4-Edge-Global

- **Dataset `v7`**: `152,252` rows across `301` stations (`train <= 2023`, `cal = 2024`, `holdout = 2025`)
- **Best Config / Seed**: `b60_tw0.25_lr2.0e-3` / `seed=42` (cal pinball `1.65131`)
- **Artifact Size**: `256.95 KB`
- **Promote Gate**: `PASS`

| Benchmark | Model | CRPS (cm) | MAE (cm) | RMSE (cm) | 80% Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| v4 (`n=11,886`) | Cirque-3.4-Edge-Global | 3.2797 | 4.9173 | 8.4604 | 80.84% |
| v4 (`n=11,886`) | **Cirque-3.5-Edge-Global** | **3.2786** | **4.9167** | **8.4563** | **80.95%** |
| v5/v6 (`n=15,074`) | Cirque-3.4-Edge-Global | 3.1110 | 4.7015 | 7.9324 | 81.15% |
| v5/v6 (`n=15,074`) | **Cirque-3.5-Edge-Global** | **3.1085** | **4.6993** | **7.9257** | **81.29%** |
| v7 (`n=15,160`) | Cirque-3.4-Edge-Global | 3.1473 | 4.7428 | 8.0618 | 80.99% |
| v7 (`n=15,160`) | **Cirque-3.5-Edge-Global** | **3.1453** | **4.7407** | **8.0559** | **81.13%** |
