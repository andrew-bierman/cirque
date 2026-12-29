# Cirque-3.4-Edge-Global (`global_mountain_arco_era5_v7`) vs Cirque-3.3-Edge-Global

- **Dataset `v7`**: `152,252` rows across `301` stations (`train <= 2023`, `cal = 2024`, `holdout = 2025`, Japan + S. Hemisphere ARCO-ERA5 backfill)
- **Teacher OOF CRPS**: `blend70=3.0931 cm`
- **Best Seed**: `777` (cal pinball `1.65584`)
- **Artifact Size**: `257.35 KB`
- **Promote Gate**: `PASS`

| Benchmark | Model | CRPS (cm) | MAE (cm) | RMSE (cm) | 80% Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| v4 (`n=11,886`) | Cirque-3.3-Edge-Global | 3.2880 | 4.9219 | 8.4648 | 80.84% |
| v4 (`n=11,886`) | **Cirque-3.4-Edge-Global** | **3.2797** | **4.9173** | **8.4604** | **80.84%** |
| v5/v6 (`n=15,074`) | Cirque-3.3-Edge-Global | 3.1184 | 4.7044 | 7.9390 | 81.27% |
| v5/v6 (`n=15,074`) | **Cirque-3.4-Edge-Global** | **3.1110** | **4.7015** | **7.9324** | **81.15%** |
| v7 (`n=15,160`) | Cirque-3.3-Edge-Global | 3.1559 | 4.7461 | 8.0680 | 81.11% |
| v7 (`n=15,160`) | **Cirque-3.4-Edge-Global** | **3.1473** | **4.7428** | **8.0618** | **80.99%** |
| v7 Japan (`n=181`) | Cirque-3.3-Edge-Global | 9.4924 | 11.8365 | 21.7026 | 53.59% |
| v7 Japan (`n=181`) | **Cirque-3.4-Edge-Global** | **9.3613** | 11.9420 | **21.6022** | **55.80%** |
