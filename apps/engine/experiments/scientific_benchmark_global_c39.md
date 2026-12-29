# Scientific Benchmark Report: Cirque-3.9-Edge-Global

- **Generated**: 2026-12-29T09:10:27 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_global_mh_ha_eval.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_global_mh_ha_eval.py)
- **JSON Report**: [scientific_benchmark_global_c39.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_global_c39.json)
- **Change**: Uniform `alpha=0.20` (`heavy_alpha=0.20`) on 7-bin `nwp_snow_cm` Mondrian conformal calibration (`[3.0, 8.0, 15.0, 24.0, 36.0, 55.0]`) for `Cirque-3.8-Edge-Global` (`256.92 KB`), breaking `3.10 cm` CRPS on `v5/v6`.
- **Decision**: **`PROMOTE`** (`gate_passed: true`)

## Strict `2024–25` Global Holdout Benchmarks

| Dataset | Cirque-3.8 CRPS | Cirque-3.9 CRPS | Delta | 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| `v4` (`n=11,886`) | 3.2738 cm | **3.2687 cm** | **-0.0051 cm** | 80.71% |
| `v5` (`n=15,074`) | 3.1025 cm | **3.0987 cm** | **-0.0038 cm** | 80.99% |
| `v6` (`n=15,074`) | 3.1025 cm | **3.0987 cm** | **-0.0038 cm** | 80.99% |
| `v7` (`n=15,160`) | 3.1389 cm | **3.1351 cm** | **-0.0038 cm** | 80.84% |
