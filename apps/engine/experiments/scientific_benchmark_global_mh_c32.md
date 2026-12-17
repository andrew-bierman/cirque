# Cirque-3.2-Edge-Global-MH (24h/48h/72h) vs Cirque-3.0-Edge-Global

- **Dataset `v6_10yr`**: `151,976` rows across `292` stations (`2024–25` holdout `n=15,074`)
- **Best Seed**: `314` (cal pinball `1.66551`)
- **Artifact Size**: `271.07 KB`
- **Verdict**: `HOLD`

| Horizon | Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| 24h (n=4,210) | Cirque-3.0-Edge-Global | 2.8536 | 4.2338 | 69.3% | 8.6% |
| 24h (n=4,210) | Cirque-3.2-Edge-Global-MH | 2.8611 | 4.2391 | 68.8% | 12.9% |
| 48h (n=4,992) | Cirque-3.0-Edge-Global | 3.1204 | 4.7231 | 85.2% | 34.5% |
| 48h (n=4,992) | Cirque-3.2-Edge-Global-MH | 3.1407 | 4.7375 | 86.2% | 36.6% |
| 72h (n=5,872) | Cirque-3.0-Edge-Global | 3.3788 | 5.1450 | 87.3% | 45.4% |
| 72h (n=5,872) | Cirque-3.2-Edge-Global-MH | 3.3801 | 5.1321 | 89.3% | 45.6% |
| Overall MH (n=15,074) | Cirque-3.0-Edge-Global | 3.1465 | 4.7508 | 81.6% | 36.8% |
| Overall MH (n=15,074) | Cirque-3.2-Edge-Global-MH | 3.1559 | 4.7520 | 82.5% | 38.2% |
