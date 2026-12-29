#!/usr/bin/env python3
"""Export holdout_predictions.parquet for CONUS 3.9, Global 3.6, and CONUS-MH 3.5."""

from __future__ import annotations

import json
import os
import sys
import tarfile
from pathlib import Path

import numpy as np
import pandas as pd

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_train_hrrr_phase8 as p8  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _build_preds_df(df: pd.DataFrame, mlp_dict: dict) -> pd.DataFrame:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    q = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    crps = se.per_sample_crps_quantiles(y, q[:, 0], q[:, 1], q[:, 2])
    out = pd.DataFrame(
        {
            "station_id": df["station_id"].astype(str) if "station_id" in df.columns else "",
            "date": df["date"].astype(str),
            "horizon_hours": (
                df["horizon_hours"].astype(int) if "horizon_hours" in df.columns else 24
            ),
            "obs_snow_cm": y,
            "nwp_snow_cm": x[:, 0],
            "q10_cm": np.round(q[:, 0], 4),
            "q50_cm": np.round(q[:, 1], 4),
            "q90_cm": np.round(q[:, 2], 4),
            "crps_cm": np.round(crps, 4),
        }
    )
    return out


def main() -> None:
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    c39 = json.loads(Path("cirque-3.9-conus-gpu.json").read_text(encoding="utf-8"))
    _build_preds_df(df_26, c39["mlp"]).to_parquet("preds_conus_c39.parquet", index=False)

    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26).reset_index(drop=True)
    mh35 = json.loads(Path("cirque-3.5-conus-mh-gpu.json").read_text(encoding="utf-8"))
    _build_preds_df(mh_26, mh35["mlp"]).to_parquet("preds_conus_mh_c35.parquet", index=False)

    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)
    g36 = json.loads(Path("cirque-3.6-global-gpu.json").read_text(encoding="utf-8"))
    _build_preds_df(ev_v7, g36["mlp"]).to_parquet("preds_global_g36_v7.parquet", index=False)

    print("Exported all 3 holdout_predictions parquets.", flush=True)


if __name__ == "__main__":
    main()
