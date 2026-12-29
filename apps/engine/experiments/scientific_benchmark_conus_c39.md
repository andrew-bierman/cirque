# Scientific Benchmark Report: Cirque-3.9-Edge-CONUS

- **Generated**: 2026-12-29T05:51:04 UTC
- **Hardware**: Colab T4 GPU (`cirque-ml-gpu`)
- **Script**: [colab_conus_c38_mondrian.py](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/scripts/colab_conus_c38_mondrian.py)
- **JSON Report**: [scientific_benchmark_conus_c39.json](file:///home/andrew-bierman/Code/cirque.worktrees/ml-exp-loop/apps/engine/experiments/scientific_benchmark_conus_c39.json)
- **Change**: Applied 6-bin `nwp_snow_cm` Mondrian conformal calibration (`feature_index=0`, `bin_edges=[4.0, 10.0, 18.0, 30.0, 50.0]`, `alpha=0.20`, `heavy_alpha=0.08`) to `Cirque-3.8-Edge-CONUS` weights (`336.36 KB`).
- **Decision**: **`PROMOTE`** (`DM = -1.0823, p = 0.2807`)

## Unseen Holdout (`2025-26`, `snotel_hrrr_3km_2026_backfill.parquet`, `n=11,654`)

| Metric | Cirque-3.8-Edge-CONUS | Cirque-3.9-Edge-CONUS | Delta |
| --- | ---: | ---: | ---: |
| CRPS (cm) | 2.6905 | **2.6881** | **-0.0024** |
| MAE (cm) | 4.2841 | 4.2841 | 0.0000 |
| RMSE (cm) | 6.5865 | 6.5865 | 0.0000 |
| Bias (cm) | -1.1036 | -1.1036 | 0.0000 |
| Brier 6" | 0.1154 | 0.1154 | 0.0000 |
| Brier 12" | 0.0240 | 0.0241 | +0.0001 |
| 80% Coverage | 80.20% | **79.72%** | -0.48 pp |
| >=30 cm Coverage | 45.12% | 40.37% | -4.75 pp |
