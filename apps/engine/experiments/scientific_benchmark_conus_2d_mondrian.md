# CONUS 2D Regime Mondrian Conformal Benchmark (`SWE x Wet-Bulb Temp`)

- **Calibration Split**: `val = 2023–24` (`season == 2024`, `n = 15,961`)
- **2D Regime Grid**: `nwp_p90_swe_mm` edges `[8.0, 20.0, 40.0, 65.0]` mm × `wet_bulb_temp_c` edges `[-4.0, -1.5]` °C (`cold < -4°C`, `mid -4..-1.5°C`, `warm >= -1.5°C`, fallback to 1D SWE bin when `n < 25`)
- **Verdict**: **`HOLD`** (gate: `2025–26` CRPS `< 2.6967 cm`, `80%` cov in `78–83%`, `>= 30 cm` cov `>= 40%`)

## 1. `2024–25` Holdout (`n = 15,933`)

| Method | CRPS (cm) | MAE (cm) | 80% Cov | Warm (`Tw >= -2°C`) CRPS | Warm 80% Cov | Heavy (`>=30cm`) Cov |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Live `Cirque-3.0-Edge-CONUS` (1D SWE, `cal=2025`) | 2.5978 | 4.1201 | 80.77% | 3.0277 | 83.15% | 44.08% |
| 1D SWE Mondrian (`val=2023-24`, `heavy alpha=0.12`) | 2.6046 | 4.1201 | 81.64% | 3.0401 | 82.68% | 48.82% |
| 2D SWE x Wet-Bulb Mondrian (`val=2023-24`, `heavy alpha=0.12`) | 2.6091 | 4.1201 | 82.14% | 3.0586 | 84.87% | 50.00% |
| 2D SWE x Wet-Bulb Mondrian (`val=2023-24`, uniform `alpha=0.20`) | 2.5980 | 4.1201 | 81.47% | 3.0149 | 83.31% | 40.28% |

## 2. Unseen `2025–26` Holdout (`n = 11,654`)

| Method | CRPS (cm) | MAE (cm) | 80% Cov | Warm (`Tw >= -2°C`) CRPS | Warm 80% Cov | Heavy (`>=30cm`) Cov |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Live `Cirque-3.0-Edge-CONUS` (1D SWE, `cal=2025`) | 2.6967 | 4.2903 | 80.38% | 2.6624 | 81.75% | 40.37% |
| 1D SWE Mondrian (`val=2023-24`, `heavy alpha=0.12`) | 2.7005 | 4.2903 | 81.31% | 2.6775 | 81.95% | 44.59% |
| 2D SWE x Wet-Bulb Mondrian (`val=2023-24`, `heavy alpha=0.12`) | 2.6997 | 4.2903 | 81.61% | 2.6713 | 82.61% | 45.38% |
| 2D SWE x Wet-Bulb Mondrian (`val=2023-24`, uniform `alpha=0.20`) | 2.6997 | 4.2903 | 80.70% | 2.6663 | 80.88% | 36.15% |

## 3. Summary

- Relative to `val=2023–24` 1D SWE Mondrian on unseen `2025–26`, 2D `SWE x Wet-Bulb` Mondrian nudged CRPS from `2.7005 cm` to `2.6997 cm`, warm (`Tw >= -2°C`) CRPS from `2.6775 cm` to `2.6713 cm`, and `>= 30 cm` heavy coverage from `44.59%` to `45.38%`.
- However, `2.6997 cm` does not beat live `Cirque-3.0-Edge-CONUS` (`2.6967 cm`), so verdict is **`HOLD`** (keep `models/cirque-3.0-conus.json` unchanged).
