#!/usr/bin/env python3
"""Distillation & blend sweep on cached v7 3-family teachers (Cirque-3.5-Global)."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import torch

SCRIPT_DIR = Path(__file__).resolve().parent
ENGINE_SRC = SCRIPT_DIR.parent / "src"
sys.path.insert(0, str(SCRIPT_DIR))
sys.path.insert(0, str(ENGINE_SRC))

import colab_train_conus_cirque30 as c30  # noqa: E402
import train_global_c33 as g33  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    torch.set_num_threads(8)
    base_dir = Path.home() / ".cache/cirque/cirque32res"
    v7_dir = Path.home() / ".cache/cirque-ml/global_v7"
    out_dir = Path.home() / ".cache/cirque-ml/global_v7_c35"
    out_dir.mkdir(parents=True, exist_ok=True)

    champ = json.loads((v7_dir / "cirque-3.4-global.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet(v7_dir / "global_mountain_arco_era5_v7.parquet")

    tr_g = v7[v7["season"] <= 2023].reset_index(drop=True)
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal_14 = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load(v7_dir / "teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load(v7_dir / "teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b50 = 0.50 * q_res + 0.50 * q_dir
    q_b50.sort(axis=1)
    q_b70 = 0.70 * q_res + 0.30 * q_dir
    q_b70.sort(axis=1)

    configs = [
        ("b50_tw0.35_ep120", q_b50, 0.35, 120, 1.5e-3),
        ("b70_tw0.30_ep120", q_b70, 0.30, 120, 1.5e-3),
        ("b70_tw0.20_ep120", q_b70, 0.20, 120, 1.5e-3),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq, tw, ep, lr in configs:
        for seed in (42, 314, 777):
            mlp_dict, val_pinball = g33._train_distilled_student(
                x_tr_14,
                y_tr,
                tq,
                x_cal_14,
                y_cal,
                seed=seed,
                teacher_weight=tw,
                epochs=ep,
                lr=lr,
                huber_beta=1.0,
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    model_c35 = copy.deepcopy(champ)
    model_c35["version"] = "cirque-3.5-global"
    model_c35["mlp"] = best_mlp
    out_model = out_dir / "cirque-3.5-global.json"
    c30._save_edge_model(out_model, model_c35)

    s4_34, s4_35 = g33._eval_split(ev_v4, champ["mlp"]), g33._eval_split(ev_v4, model_c35["mlp"])
    s5_34, s5_35 = g33._eval_split(ev_v5, champ["mlp"]), g33._eval_split(ev_v5, model_c35["mlp"])
    s6_34, s6_35 = g33._eval_split(ev_v6, champ["mlp"]), g33._eval_split(ev_v6, model_c35["mlp"])
    s7_34, s7_35 = g33._eval_split(ev_v7, champ["mlp"]), g33._eval_split(ev_v7, model_c35["mlp"])

    gate_passed = (
        s4_35["crps_cm"] < s4_34["crps_cm"]
        and s5_35["crps_cm"] < s5_34["crps_cm"]
        and s6_35["crps_cm"] < s6_34["crps_cm"]
        and s7_35["crps_cm"] < s7_34["crps_cm"]
        and 0.78 <= s4_35["coverage_80pct"] <= 0.83
        and 0.78 <= s5_35["coverage_80pct"] <= 0.83
        and 0.78 <= s6_35["coverage_80pct"] <= 0.83
        and 0.78 <= s7_35["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_4_global": s4_34, "cirque_3_5_global": s4_35},
        "v5": {"cirque_3_4_global": s5_34, "cirque_3_5_global": s5_35},
        "v6": {"cirque_3_4_global": s6_34, "cirque_3_5_global": s6_35},
        "v7": {"cirque_3_4_global": s7_34, "cirque_3_5_global": s7_35},
    }
    c30._write_json_atomic(
        out_dir / "scientific_benchmark_global_v7_c35.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
