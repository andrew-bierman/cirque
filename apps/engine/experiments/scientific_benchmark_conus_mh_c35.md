# Scientific Benchmark Report: Cirque-3.5-Edge-CONUS-MH

- **Generated**: 2026-12-29T05:05:31 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_conus_mh_c35_eval.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_conus_mh_c35_eval.py)
- **JSON Report**: [scientific_benchmark_conus_mh_c35.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_conus_mh_c35.json)
- **Change**: Applied 6-bin `nwp_snow_cm` Mondrian conformal calibration (`feature_index=0`, `bin_edges=[4.0, 10.0, 18.0, 30.0, 50.0]`, `alpha=0.20`, `heavy_alpha=0.12`) to the `Cirque-3.4-Edge-CONUS-MH` weights (`335.15 KB`).
- **Decision**: **`PROMOTE`** (`DM = -3.1114, p = 0.00219`, `n_days = 169`)

## Unseen `2025–26` Multi-Horizon Holdout (`n=16,278`)

| Horizon | Cirque-3.4 CRPS | Cirque-3.5 CRPS | Delta | 80% Cov | >=30 cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Overall (`24h/48h/72h`)** | 3.4030 cm | **3.3910 cm** | **-0.0120 cm** | 78.84% | 60.84% |
| `24h` (`n=11,654`) | 2.7544 cm | **2.7486 cm** | **-0.0058 cm** | 77.48% | 42.74% |
| `48h` (`n=3,646`) | 4.7027 cm | **4.6722 cm** | **-0.0305 cm** | 82.34% | 61.96% |
| `72h` (`n=978`) | 6.2874 cm | **6.2709 cm** | **-0.0165 cm** | 82.00% | 73.33% |
