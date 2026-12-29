# Scientific Benchmark Report: Cirque-3.6-Edge-CONUS-MH

- **Generated**: 2026-12-29T06:58:32 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_promote_g37_mh36.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_promote_g37_mh36.py)
- **JSON Report**: [scientific_benchmark_conus_mh_c36.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_conus_mh_c36.json)
- **Change**: Conditioned 8-bin `nwp_snow_cm` Mondrian conformal calibration (`feature_index=0`, `bin_edges=[3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]`, `alpha=0.20`, `heavy_alpha=0.12`) on `Cirque-3.4-Edge-CONUS-MH` weights (`335.20 KB`).
- **Decision**: **`PROMOTE`**

## Unseen `2025–26` Multi-Horizon Holdout (`n=16,278`)

| Horizon | Cirque-3.5 CRPS | Cirque-3.6 CRPS | Delta | 80% Cov | >=30 cm Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Overall (`24h/48h/72h`)** | 3.3910 cm | **3.3895 cm** | **-0.0015 cm** | 78.42% | 59.24% |
| `24h` (`n=11,654`) | 2.7486 cm | 2.7520 cm | +0.0034 cm | 77.27% | 41.95% |
| `48h` (`n=3,646`) | 4.6722 cm | **4.6551 cm** | **-0.0171 cm** | 81.79% | 60.78% |
| `72h` (`n=978`) | 6.2709 cm | **6.2689 cm** | **-0.0020 cm** | 79.65% | 70.42% |
