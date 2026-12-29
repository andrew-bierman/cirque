# Scientific Benchmark Report: Cirque-3.6-Edge-Global

- **Generated**: 2026-12-29T05:00:32 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_mondrian_nwp_snow_c36_c38.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_mondrian_nwp_snow_c36_c38.py)
- **JSON Report**: [scientific_benchmark_global_c36.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_global_c36.json)
- **Change**: Conditioned 6-bin Mondrian conformal calibration on `nwp_snow_cm` (`feature_index=0`, `bin_edges=[4.0, 10.0, 18.0, 30.0, 50.0]`, `alpha=0.20`, `heavy_alpha=0.12`) instead of `nwp_p90_swe_mm` (`feature_index=2`), improving calibration CRPS (`3.2903 -> 3.2885 cm` on `2024` cal) and all 4 Global holdouts (`256.97 KB`).
- **Decision**: **`PROMOTE`** (`gate_passed: true`)

## Strict `2024–25` Global Holdout Benchmarks

| Dataset | Cirque-3.5 CRPS | Cirque-3.6 CRPS | Delta | 80% Cov |
| --- | ---: | ---: | ---: | ---: |
| `v4` (`n=11,886`) | 3.2786 cm | **3.2760 cm** | **-0.0026 cm** | 80.77% |
| `v5` (`n=15,074`) | 3.1085 cm | **3.1065 cm** | **-0.0020 cm** | 81.05% |
| `v6` (`n=15,074`) | 3.1085 cm | **3.1065 cm** | **-0.0020 cm** | 81.05% |
| `v7` (`n=15,160`) | 3.1453 cm | **3.1434 cm** | **-0.0019 cm** | 80.90% |
