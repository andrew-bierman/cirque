# Cirque Colab GPU Experiments & Multi-Station Training

Run multi-station joint quantile training and kilometer-scale mountain downscaling on Google Colab Pro / Colab Compute Credits (T4, L4, or A100 GPUs).

## Architecture Phases

### Phase 1: Physics Baseline & Edge Calibration (`cirque_engine.physics` + `ml.bias_blend`)
- Kuchera/Roebber thermal SLR curve, wet-bulb snowline estimation, and Ridge-regularized multi-model precipitation stacking (`ecmwf_ifs`, `noaa_hrrr`, `noaa_nbm`, `ecmwf_aifs`, `noaa_gfs`, `dwd_icon`).
- Chronological validation calibration for operational API and edge inference.

### Phase 2: Alta–Collins Multi-Decade Chronological Training (`alta_collins_deep_train.ipynb`)
- Trains on 2000–2024 Alta-Collins snow study plot & Utah SNOTEL (`1308:UT:SNTL`, `766:UT:SNTL`, `366:UT:SNTL`) CSV archives with strict seasonal splits (`Train <= 2019`, `Val = 2020–2022`, `Holdout = 2023–2024`).
- Trains the Random Forest + LightGBM SLR ensemble (`artifacts/model_weights.json`) and benchmarks a PyTorch Huber residual MLP on GPU.

### Phase 3: Multi-Station Joint Quantile + Probabilistic Skill (`multi_station_joint_quantile_train.ipynb`)
- Scales training across **800+ USDA SNOTEL stations** (via NRCS AWDB REST API), **Alta–Collins (2000–2024)**, and **SLF / GHCN-Daily** hooks aligned against **NOAA HRRR Zarr (AWS Open Data)**, **ERA5-Land**, **USGS 3DEP terrain** (elevation anomaly, slope, aspect, 8-sector windward alignment), 700 hPa synoptic fields, DGZ fraction (`-12°C..-18°C`), and Great Salt Lake thermal/moisture lake-effect signals.
- Enforces strict chronological seasonal splits (`Train <= 2022-23`, `Val = 2023-24`, `Holdout = 2024-25`, >=72h storm-window boundary gap).
- Trains joint quantile LightGBM + GPU CatBoost models (`alpha = 0.1, 0.5, 0.9`) for SWE (`swe_p10_mm`, `swe_p50_mm`, `swe_p90_mm`) and conditioned SLR (`slr_p10`, `slr_p50`, `slr_p90` conditioned on predicted SWE, DGZ fraction, and wind fragmentation) to produce calibrated snowfall quantiles (`snow_p10_cm`, `snow_p50_cm`, `snow_p90_cm`).
- Benchmarks head-to-head against raw HRRR, ECMWF IFS, GFS, and NBM (`MAE`, `RMSE`, `Bias`, `CRPS`, `Brier >= 6"`, `Brier >= 12"`, `80% coverage`).
- Exports compact `< 200 KB` JSON weights (`artifacts/edge_model_v3.json`) for zero-GPU edge inference and Cloudflare R2 deployment (`models/edge_model_v3.json`).

### Phase 4: 1 km Spatial Downscaling (`earth2studio_downscale.py` / CorrDiff + TopoPyScale)
- Pairs global/regional AI NWP (`AIFS`) with generative/topographic downscaling (**NVIDIA Earth2Studio CorrDiff / StormCast** and **TopoPyScale** sub-grid terrain lapse/radiation/wind downscaling) down to **1 km** resolution across mountain domains (`wasatch`, `tetons`, `coast_bc`, `mont_blanc`, `hokkaido`).
- Generates elevation-band precipitation, wind-scour, and 2m temperature fields to feed high-resolution slope/aspect tiles and validate Cirque's operational point forecasts.

## Quickstart on Colab

```bash
# Inside a Colab GPU runtime (L4 or A100 recommended for Phase 3 CatBoost GPU / Phase 4 CorrDiff)
pip install -U uv
git clone <your-cirque-repo-url> cirque
cd cirque/apps/engine
TMPDIR=/content/.cache/tmp UV_CACHE_DIR=/content/.cache/uv uv sync
```

For `multi_station_joint_quantile_train.ipynb`, open directly in Google Colab (`Runtime -> Change runtime type -> GPU`), run Cells 1–7, and upload the exported artifact to Cloudflare R2:

```bash
wrangler r2 object put cirque-forecasts/models/edge_model_v3.json \
  --file artifacts/edge_model_v3.json \
  --content-type application/json
```

For Phase 4 `earth2studio_downscale.py`:

```bash
pip install earth2studio torch
python colab/earth2studio_downscale.py --domain wasatch --lead-hours 48 --out-dir /content/earth2_out
```
