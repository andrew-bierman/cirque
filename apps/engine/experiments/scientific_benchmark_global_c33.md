# Cirque-3.3-Edge-Global (70/30 Kuchera-Residual + Direct Blend) vs Cirque-3.2-Edge-Global-Residual

- **Dataset `v6_10yr`**: `151,976` rows across `292` stations (`train <= 2023`, `cal = 2024`, `holdout = 2025`)
- **Teacher OOF CRPS**: `res=3.0996 cm`, `dir=3.0980 cm`, `blend70=3.0936 cm`
- **Best Config / Seed**: `blend70_tw0.45` / `seed=512` (cal pinball `1.65763`)
- **Artifact Size**: `257.63 KB`
- **Promote Gate**: `PASS`

| Benchmark | Model | CRPS (cm) | MAE (cm) | RMSE (cm) | 80% Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| v4 (n=11,886) | Cirque-3.2-Edge-Global-Residual | 3.2938 | 4.9324 | 8.4821 | 80.99% |
| v4 (n=11,886) | **Cirque-3.3-Edge-Global** | **3.2880** | **4.9219** | **8.4648** | **80.84%** |
| v5 (n=15,074) | Cirque-3.2-Edge-Global-Residual | 3.1218 | 4.7120 | 7.9492 | 81.30% |
| v5 (n=15,074) | **Cirque-3.3-Edge-Global** | **3.1184** | **4.7044** | **7.9390** | **81.27%** |
| v6 (n=15,074) | Cirque-3.2-Edge-Global-Residual | 3.1218 | 4.7120 | 7.9492 | 81.30% |
| v6 (n=15,074) | **Cirque-3.3-Edge-Global** | **3.1184** | **4.7044** | **7.9390** | **81.27%** |
