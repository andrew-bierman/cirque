# Cirque-3.3-Edge-CONUS-MH (24h/48h/72h Multi-Horizon) vs Cirque-3.1-Edge-CONUS-MH

- **Dataset**: `snotel_hrrr_3km_v3` multi-horizon (`train <= 2024`, `cal = 2025`) & unseen `2025-26` backfill (`n=16,278` MH rows)
- **Teacher OOF CRPS**: `res=3.2580 cm`, `dir=3.2316 cm`, `blend60=3.2338 cm`
- **Best Seed**: `208` (cal pinball `1.60284`)
- **Artifact Size**: `335.14 KB`
- **Promote Gate (vs Cirque-3.1-CONUS-MH)**: `PASS`

| Horizon | Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| 24-72h (`n=16,278`) | Cirque-3.1-Edge-CONUS-MH | 3.4357 | 5.42 | 79.8% | 64.4% |
| 24-72h (`n=16,278`) | **Cirque-3.3-Edge-CONUS-MH** | **3.4118** | **5.38** | **79.7%** | **65.3%** |
| 24h (`n=11,654`) | Cirque-3.1-Edge-CONUS-MH | 2.7760 | 4.42 | 78.2% | — |
| 24h (`n=11,654`) | **Cirque-3.3-Edge-CONUS-MH** | **2.7668** | **4.39** | **78.1%** | **51.2%** |
| 48h (`n=3,646`) | Cirque-3.1-Edge-CONUS-MH | 4.73 | — | — | — |
| 48h (`n=3,646`) | **Cirque-3.3-Edge-CONUS-MH** | **4.7167** | **7.38** | **83.9%** | **66.3%** |
| 72h (`n=978`) | Cirque-3.1-Edge-CONUS-MH | 6.46 | — | — | — |
| 72h (`n=978`) | **Cirque-3.3-Edge-CONUS-MH** | **6.2325** | **9.74** | **82.7%** | **74.8%** |
