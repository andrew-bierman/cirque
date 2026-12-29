# Scientific Benchmark Report: Cirque-3.8-Edge-CONUS

- **Generated**: 2026-12-29T05:19:27 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_conus_loss_reg_c38.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_conus_loss_reg_c38.py)
- **JSON Report**: [scientific_benchmark_conus_c38.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_conus_c38.json)
- **Best Config**: `beta1.0_wd5e-4` (`b50_tw0.08_lr2e-3`, `seed=314`, `cal_pinball=1.29424`, `selected_heavy_alpha=0.11`, `336.33 KB`)
- **Decision**: **`PROMOTE`**

## Unseen Holdout (`2025-26`, `snotel_hrrr_3km_2026_backfill.parquet`, `n=11,654`)

| Metric | Cirque-3.7-Edge-CONUS | Cirque-3.8-Edge-CONUS | Delta |
| --- | ---: | ---: | ---: |
| CRPS (cm) | 2.6908 | **2.6905** | **-0.0003** |
| MAE (cm) | 4.2838 | 4.2841 | +0.0003 |
| RMSE (cm) | 6.5870 | **6.5865** | **-0.0005** |
| Bias (cm) | -1.1052 | **-1.1036** | +0.0016 |
| Brier 6" | 0.1153 | 0.1154 | +0.0001 |
| Brier 12" | 0.0240 | 0.0240 | 0.0000 |
| 80% Coverage | 80.10% | **80.20%** | +0.10 pp |
| >=30 cm Coverage | 44.59% | **45.12%** | **+0.53 pp** |
