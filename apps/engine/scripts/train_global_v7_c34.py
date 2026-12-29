#!/usr/bin/env python3
"""Train Cirque-3.4-Global on global_mountain_arco_era5_v7 (Japan + SH backfill)."""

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
import colab_train_global_cirque30 as g30  # noqa: E402
import train_global_c33 as g33  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    n_jobs = 8
    torch.set_num_threads(n_jobs)
    base_dir = Path.home() / ".cache/cirque/cirque32res"
    c33_dir = Path.home() / ".cache/cirque-ml/global_c33"
    v7_dir = Path.home() / ".cache/cirque-ml/global_v7"

    champ = json.loads((c33_dir / "cirque-3.3-global.json").read_text(encoding="utf-8"))
    c30._validate_edge_model(champ)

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
    g30.require_rows(
        train=tr_g,
        calibration=cal_g,
        holdout_v4=ev_v4,
        holdout_v5=ev_v5,
        holdout_v6=ev_v6,
        holdout_v7=ev_v7,
    )

    base_tr = g33._kuchera_baseline_cm(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    x_tr_teacher = g33._extract_teacher_features(tr_g, base_tr)
    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal_14 = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = g33._load_or_train(
        v7_dir / "teacher_res_3fam_v7.npy",
        x_tr_teacher,
        y_res_tr,
        g_tr,
        baseline_cm=base_tr,
        seed=341,
        n_jobs=n_jobs,
        label="v7_res",
    )
    q_dir = g33._load_or_train(
        v7_dir / "teacher_dir_3fam_v7.npy",
        x_tr_teacher,
        y_tr,
        g_tr,
        baseline_cm=None,
        seed=342,
        n_jobs=n_jobs,
        label="v7_dir",
    )
    q_blend = 0.70 * q_res + 0.30 * q_dir
    q_blend.sort(axis=1)
    blend_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_blend[:, 0], q_blend[:, 1], q_blend[:, 2]))
    )
    print(f"v7 Teacher OOF CRPS: blend70={blend_crps:.4f}", flush=True)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512, 777):
        mlp_dict, val_pinball = g33._train_distilled_student(
            x_tr_14,
            y_tr,
            q_blend,
            x_cal_14,
            y_cal,
            seed=seed,
            teacher_weight=0.45,
        )
        print(f"  [v7_blend70] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    model_c34 = copy.deepcopy(champ)
    model_c34["version"] = "cirque-3.4-global"
    model_c34["mlp"] = best_mlp
    out_model = v7_dir / "cirque-3.4-global.json"
    c30._save_edge_model(out_model, model_c34)

    s4_33, s4_34 = g33._eval_split(ev_v4, champ["mlp"]), g33._eval_split(ev_v4, model_c34["mlp"])
    s5_33, s5_34 = g33._eval_split(ev_v5, champ["mlp"]), g33._eval_split(ev_v5, model_c34["mlp"])
    s6_33, s6_34 = g33._eval_split(ev_v6, champ["mlp"]), g33._eval_split(ev_v6, model_c34["mlp"])
    s7_33, s7_34 = g33._eval_split(ev_v7, champ["mlp"]), g33._eval_split(ev_v7, model_c34["mlp"])

    by_region = {
        str(reg): {
            "n": int(len(grp)),
            "cirque_3_3_global": g33._eval_split(grp, champ["mlp"]),
            "cirque_3_4_global": g33._eval_split(grp, model_c34["mlp"]),
        }
        for reg, grp in ev_v7.groupby("macro_region")
    }

    gate_passed = (
        s4_34["crps_cm"] < s4_33["crps_cm"]
        and s5_34["crps_cm"] < s5_33["crps_cm"]
        and s6_34["crps_cm"] < s6_33["crps_cm"]
        and s7_34["crps_cm"] < s7_33["crps_cm"]
        and 0.78 <= s4_34["coverage_80pct"] <= 0.83
        and 0.78 <= s5_34["coverage_80pct"] <= 0.83
        and 0.78 <= s6_34["coverage_80pct"] <= 0.83
        and 0.78 <= s7_34["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_oof_blend70_crps": round(blend_crps, 4),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "v7_rows": int(len(v7)),
        "v7_stations": int(v7["station_id"].nunique()),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_3_global": s4_33, "cirque_3_4_global": s4_34},
        "v5": {"cirque_3_3_global": s5_33, "cirque_3_4_global": s5_34},
        "v6": {"cirque_3_3_global": s6_33, "cirque_3_4_global": s6_34},
        "v7": {"cirque_3_3_global": s7_33, "cirque_3_4_global": s7_34},
        "v7_by_region": by_region,
    }
    c30._write_json_atomic(
        v7_dir / "scientific_benchmark_global_v7_c34.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
