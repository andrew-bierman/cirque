#!/usr/bin/env python3
"""Colab T4 GPU: blend 50% uniform + 50% recency-weighted Global v7 teachers."""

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

import colab_global_recency_c38 as rec38  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.9-global-gpu.json").read_text(encoding="utf-8"))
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
    seasons = tr_g["season"].to_numpy(dtype=np.int64)
    w_vec = np.where(seasons >= 2020, 1.0, 0.70)
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res_u = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir_u = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_res_r = np.load("teacher_res_recency_v7.npy", allow_pickle=False)
    q_dir_r = np.load("teacher_dir_recency_v7.npy", allow_pickle=False)

    q_res = 0.50 * q_res_u + 0.50 * q_res_r
    q_dir = 0.50 * q_dir_u + 0.50 * q_dir_r
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 314, 777):
        mlp_dict, val_pinball = rec38._train_global_recency_gpu(
            x_tr_14, y_tr, q_b60, w_vec, x_cal, y_cal, seed=seed
        )
        print(f"  [blend_u_r_b60] seed={seed} cal={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    edges = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]
    best_mlp["mondrianConformal"] = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )

    model_c310 = copy.deepcopy(champ)
    model_c310["version"] = "cirque-3.10-global"
    model_c310["mlp"] = best_mlp
    Path("cirque-3.10-global-blend.json").write_text(
        json.dumps(model_c310, separators=(",", ":")), encoding="utf-8"
    )

    ev = rec38._eval_split
    s4_39, s4_310 = ev(ev_v4, champ["mlp"]), ev(ev_v4, model_c310["mlp"])
    s5_39, s5_310 = ev(ev_v5, champ["mlp"]), ev(ev_v5, model_c310["mlp"])
    s6_39, s6_310 = ev(ev_v6, champ["mlp"]), ev(ev_v6, model_c310["mlp"])
    s7_39, s7_310 = ev(ev_v7, champ["mlp"]), ev(ev_v7, model_c310["mlp"])

    gate_passed = (
        s4_310["crps_cm"] < s4_39["crps_cm"]
        and s5_310["crps_cm"] < s5_39["crps_cm"]
        and s6_310["crps_cm"] < s6_39["crps_cm"]
        and s7_310["crps_cm"] < s7_39["crps_cm"]
        and 0.78 <= s4_310["coverage_80pct"] <= 0.83
        and 0.78 <= s5_310["coverage_80pct"] <= 0.83
        and 0.78 <= s6_310["coverage_80pct"] <= 0.83
        and 0.78 <= s7_310["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": "blend_uniform_recency_b60",
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.10-global-blend.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_9_global": s4_39, "cirque_3_10_global": s4_310},
        "v5": {"cirque_3_9_global": s5_39, "cirque_3_10_global": s5_310},
        "v6": {"cirque_3_9_global": s6_39, "cirque_3_10_global": s6_310},
        "v7": {"cirque_3_9_global": s7_39, "cirque_3_10_global": s7_310},
    }
    Path("scientific_benchmark_global_blend_c310.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
