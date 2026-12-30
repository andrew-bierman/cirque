#!/usr/bin/env python3
"""Longer-schedule distillation sweep on cached CONUS 60/40 Res+Dir teacher (Cirque-3.4-CONUS)."""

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
import sweep_conus_residual_student as sw  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
TEACHER_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_c34"


def main() -> None:
    torch.set_num_threads(8)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    q_res = np.load(TEACHER_DIR / "teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load(TEACHER_DIR / "teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    base_c33 = json.loads((TEACHER_DIR / "cirque-3.3-conus.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet(CACHE / "phase6/snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet(CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet").reset_index(
        drop=True
    )
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    y_tr = c30._nonneg_finite_target(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = c30._nonneg_finite_target(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = c30._nonneg_finite_target(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    configs = [
        ("b60_tw0.20_ep120", 0.20, 1.0, 1.5e-3, 120),
        ("b60_tw0.25_ep120", 0.25, 1.0, 1.5e-3, 120),
        ("b60_tw0.35_ep120", 0.35, 1.0, 1.5e-3, 120),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tw, beta, lr, ep in configs:
        for seed in (42, 108, 314, 777):
            mlp_dict, val_pinball = sw._distill_student(
                x_tr_14,
                y_tr,
                q_b60,
                x_cal,
                y_cal,
                seed=seed,
                teacher_weight=tw,
                huber_beta=beta,
                lr=lr,
                epochs=ep,
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    selected_heavy_alpha = 0.12
    for candidate_alpha in (0.12, 0.11, 0.10):
        base_m = se.fit_mondrian_conformal(
            q_cal_raw,
            y_cal,
            x_cal[:, 2],
            bin_edges=[8.0, 20.0, 40.0, 65.0],
            feature_index=2,
            alpha=0.20,
        )
        heavy_m = se.fit_mondrian_conformal(
            q_cal_raw,
            y_cal,
            x_cal[:, 2],
            bin_edges=[8.0, 20.0, 40.0, 65.0],
            feature_index=2,
            alpha=candidate_alpha,
        )
        base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
        base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
        best_mlp["mondrianConformal"] = base_m
        q_cal_chk = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=True)
        cal_heavy, _ = c30._interval_coverage(y_cal, q_cal_chk, y_cal >= 30.0)
        selected_heavy_alpha = candidate_alpha
        if cal_heavy >= 0.445:
            break

    model_c34 = copy.deepcopy(base_c33)
    model_c34["version"] = "cirque-3.4-conus"
    model_c34["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.4-conus.json"
    c30._save_edge_model(out_model, model_c34)

    q_c33 = se.evaluate_exported_mlp(x_ev, base_c33["mlp"], apply_conformal=True)
    q_c34 = se.evaluate_exported_mlp(x_ev, model_c34["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c33_crps = se.per_sample_crps_quantiles(y_ev, q_c33[:, 0], q_c33[:, 1], q_c33[:, 2])
    c34_crps = se.per_sample_crps_quantiles(y_ev, q_c34[:, 0], q_c34[:, 1], q_c34[:, 2])
    s33 = se.compute_skill_summary(y_ev, q_c33)
    s34 = se.compute_skill_summary(y_ev, q_c34)
    heavy_c34, heavy_n = c30._interval_coverage(y_ev, q_c34, y_ev >= 30.0)
    heavy_c33, _ = c30._interval_coverage(y_ev, q_c33, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(c34_crps, c33_crps, dates)

    promote = (
        s34["crps_cm"] < s33["crps_cm"]
        and 0.78 <= s34["coverage_80pct"] <= 0.83
        and heavy_c34 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_3_conus": {**s33, "heavy_ge30cm_cov": round(heavy_c33, 4)},
        "cirque_3_4_conus": {
            **s34,
            "heavy_ge30cm_cov": round(heavy_c34, 4),
            "dm_vs_c33": dm,
        },
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_c34.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
