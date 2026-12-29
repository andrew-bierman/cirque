# Scientific Benchmark Report: Cirque-3.7-Edge-Global

- **Generated**: 2026-12-29T06:58:21 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_promote_g37_mh36.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_promote_g37_mh36.py)
- **JSON Report**: [scientific_benchmark_global_c37.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_global_c37.json)
- **Change**: Conditioned 7-bin `nwp_snow_cm` Mondrian conformal calibration (`feature_index=0`, `bin_edges=[3.0, 8.0, 15.0, 24.0, 36.0, 55.0]`, `alpha=0.20`, `heavy_alpha=0.12`) on `Cirque-3.5-Edge-Global` weights (`256.99 KB`).
- **Decision**: **`PROMOTE`** (`gate_passed: true`)

## Strict `2024–25` Global Holdout Benchmarks

| Dataset | Cirque-3.6 CRPS | Cirque-3.7 CRPS | Delta | 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| `v4` (`n=11,886`) | 3.2760 cm | **3.2759 cm** | **-0.0001 cm** | 80.74% |
| `v5` (`n=15,074`) | 3.1065 cm | **3.1047 cm** | **-0.0018 cm** | 81.06% |
| `v6` (`n=15,074`) | 3.1065 cm | **3.1047 cm** | **-0.0018 cm** | 81.06% |
| `v7` (`n=15,160`) | 3.1434 cm | **3.1415 cm** | **-0.0019 cm** | 80.90% |
