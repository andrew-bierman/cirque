# Cirque Colab GPU Experiments & Multi-Station Training

Run multi-station joint quantile training and kilometer-scale mountain downscaling on Google Colab Pro / Colab Compute Credits (T4, L4, or A100 GPUs).

## Architecture Phases

### Phase 1: Physics Baseline & Edge Calibration (`cirque_engine.physics` + `ml.bias_blend`)
- Kuchera/Roebber thermal SLR curve, wet-bulb snowline estimation, and Ridge-regularized multi-model precipitation stacking (`ecmwf_ifs`, `noaa_hrrr`, `noaa_nbm`, `ecmwf_aifs`, `noaa_gfs`, `dwd_icon`).
- Chronological validation calibration for operational API and edge inference.

### Phase 2: Alta–Collins Multi-Decade Chronological Training (`alta_collins_deep_train.ipynb`)
- Trains on 2000–2024 Alta-Collins snow study plot & Utah SNOTEL (`1308:UT:SNTL`, `766:UT:SNTL`, `366:UT:SNTL`) CSV archives with strict seasonal splits (`Train <= 2019`, `Val = 2020–2022`, `Holdout = 2023–2024`).
- Trains the Random Forest + LightGBM SLR ensemble (`artifacts/model_weights.json` when `CIRQUE_ALTA_COLLINS_CSV` points at the real archive) and benchmarks a PyTorch Huber residual MLP on GPU.

### Phase 3: Multi-Station Joint Quantile + Probabilistic Skill (`multi_station_joint_quantile_train.ipynb`)
- Scales training across **800+ USDA SNOTEL stations** (via NRCS AWDB REST API), **Alta–Collins (2000–2024)**, and **SLF / GHCN-Daily** hooks aligned against **NOAA HRRR Zarr (AWS Open Data)**, **ERA5-Land**, **USGS 3DEP terrain** (elevation anomaly, slope, aspect, 8-sector windward alignment), 700 hPa synoptic fields, DGZ fraction (`-12°C..-18°C`), and Great Salt Lake thermal/moisture lake-effect signals.
- Enforces strict chronological seasonal splits (`Train <= 2022-23`, `Val = 2023-24`, `Holdout = 2024-25`, >=72h storm-window boundary gap).
- Trains joint quantile LightGBM + CatBoost MultiQuantile models (CPU: CatBoost has no GPU `MultiQuantile` loss; `alpha = 0.1, 0.5, 0.9`) for SWE (`swe_p10_mm`, `swe_p50_mm`, `swe_p90_mm`) and conditioned SLR (`slr_p10`, `slr_p50`, `slr_p90` conditioned on predicted SWE, DGZ fraction, and wind fragmentation) to produce calibrated snowfall quantiles (`snow_p10_cm`, `snow_p50_cm`, `snow_p90_cm`).
- Benchmarks head-to-head against raw HRRR, ECMWF IFS, GFS, and NBM (`MAE`, `RMSE`, `Bias`, `CRPS`, `Brier >= 6"`, `Brier >= 12"`, `80% coverage`).
- Exports compact `< 200 KB` JSON weights (`artifacts/edge_model_v3.json`) for zero-GPU edge inference and Cloudflare R2 deployment (`models/edge_model_v3.json`).

### Phase 3.3: Cirque-3.3 Global & Multi-Horizon GPU Training + Causal Walk-Forward (`cirque_global_snow_v33_colab.ipynb` + `scripts/colab_train_global_v33.py`)
- Aligns the Colab training and evaluation pipeline with `cirque#555` (terrain-cleared upper-air inversion lapse rate + real `temp700mbC` Edge ML input) and `cirque#559` (column-aware DGZ & Arctic cold-crystal compaction below `-18 °C`, warm-nose riming suppression, windward/leeward sub-grid orographic gradients, continuous cohesion-/aspect-aware summit wind scour, frontal-passage phase-consistent aggregation, NRCS-style SNOTEL `SNWD` ultrasonic despiking, and strictly causal walk-forward backtesting).
- Trains 5-fold station-grouped 3-family (`CatBoost` + `LightGBM` + `XGBoost`) quantile residual teachers distilled into compact `< 300 KB` monotonic PyTorch Quantile MLPs (`cirque-3.3-global.json` and `cirque-3.3-global-mh.json`) with asymmetric Quintile Mondrian Conformal calibration (`alpha = 0.20`, heavy-tail `alpha = 0.12`).
- Scores holdouts strictly causally with `MAE`, `CRPS`, `Winkler80`, `80% Coverage`, `Brier >= 6"`, `Brier >= 12"`, and paired CRPS z-score, generating 3-panel diagnostic plots (`v33_walkforward_diagnostics.png`).

### Phase 4: 1 km Spatial Downscaling (`earth2studio_downscale.py` / CorrDiff + TopoPyScale)
- Target design (the script currently runs only the AIFS rollout, see below): pairs global/regional AI NWP (`AIFS`) with generative/topographic downscaling (**NVIDIA Earth2Studio CorrDiff / StormCast** and **TopoPyScale** sub-grid terrain lapse/radiation/wind downscaling) down to **1 km** resolution across mountain domains (`wasatch`, `tetons`, `coast_bc`, `mont_blanc`, `hokkaido`).
- Generates elevation-band precipitation, wind-scour, and 2m temperature fields to feed high-resolution slope/aspect tiles and validate Cirque's operational point forecasts.

## Quickstart on Colab

```bash
# Inside a Colab GPU runtime (L4 or A100 recommended for the Phase 2 MLP benchmark / Phase 4 AIFS)
pip install -U uv
git clone <your-cirque-repo-url> cirque
cd cirque/apps/engine
export CIRQUE_CACHE_DIR="$HOME/.cache/cirque"
mkdir -p "$CIRQUE_CACHE_DIR/tmp" "$CIRQUE_CACHE_DIR/uv"
TMPDIR="$CIRQUE_CACHE_DIR/tmp" UV_CACHE_DIR="$CIRQUE_CACHE_DIR/uv" uv sync
```

Both notebooks read the same environment overrides (all optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `CIRQUE_CACHE_DIR` | `~/.cache/cirque` | Scratch + `TMPDIR`/`UV_CACHE_DIR` (an existing `TMPDIR` is kept) |
| `CIRQUE_ENGINE_DIR` | auto (`.`, `..`, `cirque/apps/engine`) | `apps/engine` of the checkout to import `cirque_engine` from |
| `CIRQUE_GIT_REF` / `CIRQUE_GIT_URL` | `main` / upstream repo | Branch or tag the multi-station notebook clones when no checkout is found |
| `CIRQUE_ARTIFACTS_DIR` | `artifacts` | Where weights are written (point at Drive for unattended runs) |
| `CIRQUE_ALTA_COLLINS_CSV` | unset | Real Alta-Collins + SNOTEL CSV for `alta_collins_deep_train.ipynb` |
| `CIRQUE_CORPUS_PARQUET` | unset | Real aligned storm corpus for `multi_station_joint_quantile_train.ipynb` |
| `CIRQUE_MAX_CORPUS_ROWS` | `2000000` | Row cap for the real corpus (fails instead of truncating) |
| `CIRQUE_AUTO_SHUTDOWN` | unset | `1` = unassign the Colab runtime at the end of the run |

**Synthetic smoke runs are never shippable.** Without `CIRQUE_ALTA_COLLINS_CSV` / `CIRQUE_CORPUS_PARQUET` the notebooks train on the built-in synthetic benchmark generators and write `model_weights.synthetic.json` / `edge_model_v3.synthetic.json` (tagged `syntheticOnly` in the edge model metadata). Those files must not replace `artifacts/model_weights.json` or be uploaded to R2.

The multi-station notebook installs its extra packages with exact pins (`PIP_REQUIREMENTS` in Cell 1; `lightgbm` tracks `uv.lock`) and checks the Colab base image against the engine's minimum versions from `pyproject.toml`. `tests/test_colab_notebooks.py` statically checks both notebooks against the installed `cirque_engine` API on every CI run.

For `multi_station_joint_quantile_train.ipynb`, open directly in Google Colab (`Runtime -> Change runtime type -> GPU`), run Cells 1–7 with `CIRQUE_CORPUS_PARQUET` set, and upload the exported artifact to Cloudflare R2:

```bash
wrangler r2 object put cirque-forecasts/models/edge_model_v3.json \
  --file artifacts/edge_model_v3.json \
  --content-type application/json
```

For Phase 4 `earth2studio_downscale.py`:

```bash
pip install "earth2studio[aifs]==1.0.0"
python colab/earth2studio_downscale.py --domain wasatch --lead-hours 48 --out-dir "$HOME/.cache/cirque/earth2_out"
```

`--lead-hours` must be a positive multiple of 6 and `--init-time` a past 00/06/12/18 UTC cycle. The run needs a CUDA GPU (`--allow-cpu` to override), records `--seed` in the manifest, and writes a `status: "failed"` manifest if the rollout errors. Current limitation: the script runs the AIFS prognostic rollout only; the CorrDiff/StormCast diagnostic step is not wired in yet, so the manifest reports `downscalingApplied: false` and the Zarr holds global AIFS fields.

## Shut the runtime down

Colab GPU runtimes bill until released. After every run: `Runtime -> Disconnect and delete runtime`, or `colab stop --all && colab sessions` and confirm 0 active sessions.
