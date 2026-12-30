#!/usr/bin/env python3
"""Export preds_global_g38_v7.parquet and check heavy_alpha on cirque-3.8-global-recency."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from pathlib import Path

import numpy as np
import pandas as pd

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_export_holdout_preds as ex  # noqa: E402
import colab_global_recency_c38 as rec38  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    g38 = json.loads(Path("cirque-3.8-global-recency.json").read_text(encoding="utf-8"))
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    ex._build_preds_df(ev_v7, g38["mlp"]).to_parquet("preds_global_g38_v7.parquet", index=False)
    print("Exported preds_global_g38_v7.parquet", flush=True)

    xg_cal = se.extract_14_feature_matrix(cal_g)
    yg_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g38["mlp"], apply_conformal=False)
    edges = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]
    for ha in (0.12, 0.14, 0.16):
        cand = copy.deepcopy(g38)
        bm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
        )
        hm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = bm
        s_cal = rec38._eval_split(cal_g, cand["mlp"])
        s_v5 = rec38._eval_split(ev_v5, cand["mlp"])
        s_v7 = rec38._eval_split(ev_v7, cand["mlp"])
        print(
            f"ha={ha} cal={s_cal['crps_cm']} v5={s_v5['crps_cm']} "
            f"v7={s_v7['crps_cm']} cov5={s_v5['coverage_80pct']}",
            flush=True,
        )


if __name__ == "__main__":
    main()
