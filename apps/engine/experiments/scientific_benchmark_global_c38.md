# Scientific Benchmark Report: Cirque-3.8-Edge-Global

- **Generated**: 2026-12-29T08:16:29 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_global_recency_c38.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_global_recency_c38.py)
- **JSON Report**: [scientific_benchmark_global_c38.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_global_c38.json)
- **Best Config**: `g_recent20_wold0.70` (`season >= 2020` weight `1.0`, `<2020` weight `0.70`; `b60_tw0.25_lr2.0e-3`, `seed=42`, `cal_pinball=1.65067`, `7bin_g` Mondrian, `256.92 KB`)
- **Decision**: **`PROMOTE`** (`gate_passed: true`)

## Strict `2024–25` Global Holdout Benchmarks

| Dataset | Cirque-3.7 CRPS | Cirque-3.8 CRPS | Delta | Cirque-3.8 MAE | 80% Cov |
| --- | ---: | ---: | ---: | ---: | ---: |
| `v4` (`n=11,886`) | 3.2759 cm | **3.2738 cm** | **-0.0021 cm** | 4.9155 cm | 80.76% |
| `v5` (`n=15,074`) | 3.1047 cm | **3.1025 cm** | **-0.0022 cm** | 4.6975 cm | 81.07% |
| `v6` (`n=15,074`) | 3.1047 cm | **3.1025 cm** | **-0.0022 cm** | 4.6975 cm | 81.07% |
| `v7` (`n=15,160`) | 3.1415 cm | **3.1389 cm** | **-0.0026 cm** | 4.7387 cm | 80.92% |
