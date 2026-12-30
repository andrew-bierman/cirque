#!/usr/bin/env python3
"""Colab T4 GPU: test lr=2.0e-3 & b60/b65 (tw=0.30, 0.35) + 8bin_mh on CONUS-MH."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import torch

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ_mh = json.loads(Path("cirque-3.6-conus-mh-gpu.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_mh_res_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_mh_dir_3fam.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)
    q_b65 = 0.65 * q_res + 0.35 * q_dir
    q_b65.sort(axis=1)

    configs = [
        ("mh_b60_tw0.35_lr2e-3", q_b60, 0.35, 2.0e-3, 120),
        ("mh_b60_tw0.30_lr2e-3", q_b60, 0.30, 2.0e-3, 120),
        ("mh_b65_tw0.35_lr2e-3", q_b65, 0.35, 2.0e-3, 120),
    ]

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq, tw, lr, ep in configs:
        for seed in (42, 314, 777, 1337):
            mlp_dict, val_pinball = c35._train_gpu(
                x_tr_14, y_tr, tq, x_cal_14, y_cal, seed=seed, tw=tw, lr=lr, epochs=ep
            )
            print(f"  [{tag}] seed={seed} cal={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    mh_edges = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    bm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.12
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    best_mlp["mondrianConformal"] = bm

    model_mh = copy.deepcopy(champ_mh)
    model_mh["version"] = "cirque-3.7-conus-mh"
    model_mh["mlp"] = best_mlp
    Path("cirque-3.7-conus-mh-gpu.json").write_text(
        json.dumps(model_mh, separators=(",", ":")), encoding="utf-8"
    )

    smh_36 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    smh_37 = mh31._eval_conus(ev_mh, model_mh["mlp"])
    promote_mh = (
        smh_37["crps_cm"] < smh_36["crps_cm"] and 0.78 <= smh_37["coverage_80pct"] <= 0.83
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.7-conus-mh-gpu.json").stat().st_size / 1024.0, 2),
        "promote_mh_vs_c36": promote_mh,
        "holdout_mh": {"cirque_3_6_conus_mh": smh_36, "cirque_3_7_conus_mh": smh_37},
    }
    Path("scientific_benchmark_conus_mh_c37.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
