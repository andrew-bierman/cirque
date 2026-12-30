#!/usr/bin/env python3
"""Colab T4 GPU: 10-seed sweep on Global v7 (b60_tw0.25_lr2.0e-3 + 6bin nwp_snow Mondrian)."""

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

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.6-global-gpu.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")

    tr_g = v7[v7["season"] <= 2023].reset_index(drop=True)
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42

    for seed in (101, 202, 303, 404, 505, 606, 707, 808, 909, 1010):
        mlp_dict, val_pinball = c35._train_gpu(
            x_tr_14, y_tr, q_b60, x_cal, y_cal, seed=seed, tw=0.25, lr=2.0e-3, epochs=100
        )
        print(f"  [g_b60_tw0.25] seed={seed} cal={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    base_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    heavy_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.12
    )
    base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
    base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    best_mlp["mondrianConformal"] = base_m

    model_c37 = copy.deepcopy(champ)
    model_c37["version"] = "cirque-3.7-global"
    model_c37["mlp"] = best_mlp
    Path("cirque-3.7-global-10s.json").write_text(
        json.dumps(model_c37, separators=(",", ":")), encoding="utf-8"
    )

    s4_36, s4_37 = _eval_split(ev_v4, champ["mlp"]), _eval_split(ev_v4, model_c37["mlp"])
    s5_36, s5_37 = _eval_split(ev_v5, champ["mlp"]), _eval_split(ev_v5, model_c37["mlp"])
    s6_36, s6_37 = _eval_split(ev_v6, champ["mlp"]), _eval_split(ev_v6, model_c37["mlp"])
    s7_36, s7_37 = _eval_split(ev_v7, champ["mlp"]), _eval_split(ev_v7, model_c37["mlp"])

    gate_passed = (
        s4_37["crps_cm"] < s4_36["crps_cm"]
        and s5_37["crps_cm"] < s5_36["crps_cm"]
        and s6_37["crps_cm"] < s6_36["crps_cm"]
        and s7_37["crps_cm"] < s7_36["crps_cm"]
        and 0.78 <= s4_37["coverage_80pct"] <= 0.83
        and 0.78 <= s5_37["coverage_80pct"] <= 0.83
        and 0.78 <= s6_37["coverage_80pct"] <= 0.83
        and 0.78 <= s7_37["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": "b60_tw0.25_lr2.0e-3",
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.7-global-10s.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_6_global": s4_36, "cirque_3_7_global": s4_37},
        "v5": {"cirque_3_6_global": s5_36, "cirque_3_7_global": s5_37},
        "v6": {"cirque_3_6_global": s6_36, "cirque_3_7_global": s6_37},
        "v7": {"cirque_3_6_global": s7_36, "cirque_3_7_global": s7_37},
    }
    Path("scientific_benchmark_global_10s_c37.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
