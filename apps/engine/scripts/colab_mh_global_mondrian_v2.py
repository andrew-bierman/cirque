#!/usr/bin/env python3
"""Fast Colab check: 7/8-bin nwp_snow_cm Mondrian on CONUS-MH 3.5 & Global 3.6."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from pathlib import Path
from typing import Any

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
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_global(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh35 = json.loads(Path("cirque-3.5-conus-mh-gpu.json").read_text(encoding="utf-8"))
    mh_v3 = p8.build_multihorizon_hrrr_dataset(v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)
    cal_mh = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)
    xm_cal = se.extract_14_feature_matrix(cal_mh)
    ym_cal = np.maximum(0.0, cal_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    qm_cal_raw = se.evaluate_exported_mlp(xm_cal, mh35["mlp"], apply_conformal=False)

    print(f"MH 3.5 baseline: {mh31._eval_conus(ev_mh, mh35['mlp'])}", flush=True)
    mh_edges = [
        ("6bin_base", [4.0, 10.0, 18.0, 30.0, 50.0]),
        ("7bin_mh", [3.0, 8.0, 15.0, 25.0, 40.0, 65.0]),
        ("8bin_mh", [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]),
        ("7bin_hi", [4.0, 10.0, 18.0, 30.0, 50.0, 80.0]),
    ]
    for name, edges in mh_edges:
        for ha in (0.12, 0.14):
            cand = copy.deepcopy(mh35)
            bm = se.fit_mondrian_conformal(
                qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
            )
            hm = se.fit_mondrian_conformal(
                qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
            )
            bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
            bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
            cand["mlp"]["mondrianConformal"] = bm
            s_cal = mh31._eval_conus(cal_mh, cand["mlp"])
            s_ev = mh31._eval_conus(ev_mh, cand["mlp"])
            print(
                f"MH {name} ha={ha} cal={s_cal['crps_cm']} "
                f"ev={s_ev['crps_cm']} cov={s_ev['coverage_80pct']}",
                flush=True,
            )

    g36 = json.loads(Path("cirque-3.6-global-gpu.json").read_text(encoding="utf-8"))
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)
    xg_cal = se.extract_14_feature_matrix(cal_g)
    yg_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g36["mlp"], apply_conformal=False)

    g_edges = [
        ("6bin_base", [4.0, 10.0, 18.0, 30.0, 50.0]),
        ("7bin_g", [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]),
        ("8bin_g", [2.5, 6.0, 11.0, 18.0, 27.0, 38.0, 55.0]),
    ]
    for name, edges in g_edges:
        cand = copy.deepcopy(g36)
        bm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
        )
        hm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.12
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = bm
        s_cal = _eval_global(cal_g, cand["mlp"])
        s_v5 = _eval_global(ev_v5, cand["mlp"])
        s_v7 = _eval_global(ev_v7, cand["mlp"])
        print(
            f"Global {name} cal={s_cal['crps_cm']} v5={s_v5['crps_cm']} "
            f"v7={s_v7['crps_cm']} cov5={s_v5['coverage_80pct']}",
            flush=True,
        )


if __name__ == "__main__":
    main()
