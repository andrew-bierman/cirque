# Scientific Benchmark Report: Cirque-3.7-Edge-CONUS

- **Generated**: 2026-12-29T03:12:57 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_conus_tw005_c37.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_conus_tw005_c37.py)
- **JSON Report**: [scientific_benchmark_conus_c37.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_conus_c37.json)
- **Best Config**: `b50_tw0.08_lr2e-3` (`seed=314`, `cal_pinball=1.29435`, `selected_heavy_alpha=0.11`, `336.33 KB`)
- **Decision**: **`PROMOTE`**

## Unseen Holdout (`2025-26`, `snotel_hrrr_3km_2026_backfill.parquet`, `n=11,654`)

| Metric | Cirque-3.6-Edge-CONUS | Cirque-3.7-Edge-CONUS | Delta |
| --- | ---: | ---: | ---: |
| CRPS (cm) | 2.6921 | **2.6908** | **-0.0013** |
| MAE (cm) | 4.2834 | 4.2838 | +0.0004 |
| RMSE (cm) | 6.5910 | **6.5870** | **-0.0040** |
| Bias (cm) | -1.1124 | **-1.1052** | +0.0072 |
| Brier 6" | 0.1153 | 0.1153 | 0.0000 |
| Brier 12" | 0.0240 | 0.0240 | 0.0000 |
| 80% Coverage | 79.91% | **80.10%** | +0.19 pp |
| >=30 cm Coverage | 43.80% | **44.59%** | **+0.79 pp** |

## Sweep Summary (`b50` Res+Dir, `lr=2e-3`, 6 seeds each)
- `tw=0.00`: best `cal=1.29619` (`seed=314`)
- `tw=0.03`: best `cal=1.29647` (`seed=314`)
- `tw=0.05`: best `cal=1.29601` (`seed=314`)
- `tw=0.08`: best `cal=1.29435` (`seed=314`) -> winner
