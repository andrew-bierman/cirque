# Cirque Colab GPU Experiments & Deep Training

Run heavyweight mountain downscaling and multi-decade Alta-Collins training on Google Colab Pro / Colab Compute Credits (T4, L4, or A100 GPUs).

## Workflows

1. **Alta-Collins & SNOTEL Multi-Decade Chronological Training (`alta_collins_deep_train.ipynb`)**
   - Upload or fetch 2000–2024 Alta-Collins snow study plot & Utah SNOTEL (`1308:UT:SNTL`, `766:UT:SNTL`, `366:UT:SNTL`) CSV archives.
   - Enforces strict seasonal chronological splits (Train: 2000–2019, Val: 2020–2022, Holdout Test: 2023–2024).
   - Trains both the edge-portable Random Forest + LightGBM SLR ensemble (`model_weights.json`) and a PyTorch quantile residual network for research benchmarking.
   - Outputs PowderBench-compatible metrics and exports `artifacts/model_weights.json` ready to drop back into `apps/engine/artifacts/model_weights.json`.

2. **NVIDIA Earth2Studio Km-Scale Mountain Downscaling (`earth2studio_downscale.py`)**
   - Runs `AIFS` (global AI NWP synoptic initialization) paired with `CorrDiff` / `StormCast` convective-scale diffusion downscaling over the Wasatch (`40.0°N–41.6°N, -112.4°W–-111.0°W`) or Alps/Coast/Hokkaido domains.
   - Summarizes elevation-band precipitation and 2m temperature fields for comparison against Cirque's operational Open-Meteo + physics + ML pipeline.

## Quickstart on Colab

```bash
# Inside a Colab GPU runtime (A100 / L4 recommended for Earth2Studio)
pip install -U uv
git clone <your-cirque-repo-url> cirque
cd cirque/apps/engine
TMPDIR=/content/.cache/tmp UV_CACHE_DIR=/content/.cache/uv uv sync
```

For `earth2studio_downscale.py`:

```bash
pip install earth2studio torch
python colab/earth2studio_downscale.py --domain wasatch --lead-hours 48 --out-dir /content/earth2_out
```
