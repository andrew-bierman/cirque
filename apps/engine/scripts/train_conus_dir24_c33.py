#!/usr/bin/env python3
"""Distill CONUS 24f 3-family Direct & 70/30 Dir+Res teachers (cached) -> Cirque-3.3-CONUS."""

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
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"


def main() -> None:
    torch.set_num_threads(4)
    q_res = np.load(OUT_DIR / "teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load(OUT_DIR / "teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_blend30 = 0.30 * q_res + 0.70 * q_dir
    q_blend30.sort(axis=1)

    base_c30 = json.loads((CACHE / "cirque30/cirque-3.0-conus.json").read_text(encoding="utf-8"))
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

    dir_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_dir[:, 0], q_dir[:, 1], q_dir[:, 2]))
    )
    b30_crps = float(
        np.mean(
            se.per_sample_crps_quantiles(
                y_tr, q_blend30[:, 0], q_blend30[:, 1], q_blend30[:, 2]
            )
        )
    )
    print(f"Teacher OOF CRPS: dir24={dir_crps:.4f}, blend30={b30_crps:.4f}", flush=True)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, teacher_q in (("dir24_tw0.35", q_dir), ("blend30_tw0.35", q_blend30)):
        for seed in (42, 108, 208, 314, 512):
            mlp_dict, val_pinball = sw._distill_student(
                x_tr_14,
                y_tr,
                teacher_q,
                x_cal,
                y_cal,
                seed=seed,
                teacher_weight=0.35,
                huber_beta=1.0,
                lr=2.0e-3,
                epochs=85,
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    model_c33 = copy.deepcopy(base_c30)
    model_c33["version"] = "cirque-3.3-conus"
    model_c33["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.3-conus-dir24.json"
    c30._save_edge_model(out_model, model_c33)

    q_c30 = se.evaluate_exported_mlp(x_ev, base_c30["mlp"], apply_conformal=True)
    q_c33 = se.evaluate_exported_mlp(x_ev, model_c33["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c30_crps = se.per_sample_crps_quantiles(y_ev, q_c30[:, 0], q_c30[:, 1], q_c30[:, 2])
    c33_crps = se.per_sample_crps_quantiles(y_ev, q_c33[:, 0], q_c33[:, 1], q_c33[:, 2])
    s30 = se.compute_skill_summary(y_ev, q_c30)
    s33 = se.compute_skill_summary(y_ev, q_c33)
    heavy_c33, heavy_n = c30._interval_coverage(y_ev, q_c33, y_ev >= 30.0)
    heavy_c30, _ = c30._interval_coverage(y_ev, q_c30, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(c33_crps, c30_crps, dates)

    promote = (
        s33["crps_cm"] < s30["crps_cm"]
        and 0.78 <= s33["coverage_80pct"] <= 0.83
        and heavy_c33 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_0_conus": {**s30, "heavy_ge30cm_cov": round(heavy_c30, 4)},
        "cirque_3_3_conus": {
            **s33,
            "heavy_ge30cm_cov": round(heavy_c33, 4),
            "dm_vs_c30": dm,
        },
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_dir24_c33.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
