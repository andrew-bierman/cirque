# Cirque-3.1-Edge-CONUS-MH (24h/48h/72h) vs Cirque-3.0-Edge-CONUS

- **Training / Calibration**: `90,595` multi-horizon rows (`season <= 2024`) / `22,975` calibration rows (`season == 2025`), 5-fold 18-feature CatBoost+LightGBM+XGBoost teacher -> 5-seed GPU-distilled MLP (`best_seed = 108`, `val_pinball = 1.60902`, `365.96 KB`).
- **Unseen `2025–26` Holdout**: `n=11,654` (`24h`), `n=16,278` (`24h/48h/72h` combined).
- **Promotion Gate**: **`HOLD`** (`Cirque-3.0-Edge-CONUS` remains live in R2/HF/`@cirque/weather-core` because `24h` CRPS was `2.7760 cm` vs `2.6967 cm`).

| Slice | Model | CRPS (cm) | MAE (cm) | 80% Cov | Heavy (`>=30cm`) Cov |
| --- | --- | ---: | ---: | ---: | ---: |
| `24h` (`n=11,654`) | Cirque-3.0-Edge-CONUS | 2.6967 | 4.2903 | 80.38% | 40.37% |
| `24h` (`n=11,654`) | Cirque-3.1-Edge-CONUS-MH | 2.7760 | 4.4167 | 78.17% | 50.92% |
| `48h` (`n=3,646`) | Cirque-3.0-Edge-CONUS | 5.5368 | 8.4918 | 79.73% | 43.79% |
| `48h` (`n=3,646`) | Cirque-3.1-Edge-CONUS-MH | 4.7336 | 7.3981 | 84.26% | 65.36% |
| `72h` (`n=978`) | Cirque-3.0-Edge-CONUS | 9.4163 | 14.1461 | 67.59% | 45.00% |
| `72h` (`n=978`) | Cirque-3.1-Edge-CONUS-MH | 6.4577 | 10.0529 | 82.72% | 73.54% |
| **All MH** (`n=16,278`) | **Cirque-3.0-Edge-CONUS** | **3.7366** | **5.8235** | **79.46%** | **43.35%** |
| **All MH** (`n=16,278`) | **Cirque-3.1-Edge-CONUS-MH** | **3.4357** | **5.4231** | **79.81%** | **64.41%** |
