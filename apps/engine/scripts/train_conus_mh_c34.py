#!/usr/bin/env python3
"""CONUS Multi-Horizon (24h/48h/72h) blend & distillation sweep (Cirque-3.4-CONUS-MH)."""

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
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402
import sweep_conus_residual_student as sw  # noqa: E402
import train_conus_mh_c33 as mh33  # noqa: E402
import train_conus_residual_c32 as cr  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
MH33_DIR = Path.home() / ".cache/cirque-ml/conus_mh_c33"
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_mh_c34"


def _load_or_train_mh(
    cache_path: Path,
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    n_jobs: int,
    label: str,
) -> np.ndarray:
    if cache_path.is_file():
        arr = np.load(cache_path, allow_pickle=False)
        if arr.shape == (len(y_target), 3) and np.all(np.isfinite(arr)):
            print(f"Loaded cached {label} from {cache_path}", flush=True)
            return arr
    oof = mh33._oof_3family(
        x_teacher, y_target, groups, baseline_cm=baseline_cm, seed=seed, n_jobs=n_jobs, label=label
    )
    tmp = cache_path.with_name(cache_path.name + ".tmp.npy")
    np.save(tmp, oof)
    tmp.replace(cache_path)
    return oof


def main() -> None:
    n_jobs = 8
    torch.set_num_threads(n_jobs)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    champ_mh = json.loads((MH33_DIR / "cirque-3.3-conus-mh.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet(CACHE / "phase6/snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet(CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_24 = df_26.reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_24 = cr._extract_24_conus_features(tr_df)
    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = c30._nonneg_finite_target(tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    base_tr = np.maximum(0.0, tr_df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    g_tr = tr_df["station_id"].astype(str).to_numpy()
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = c30._nonneg_finite_target(cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = _load_or_train_mh(
        OUT_DIR / "teacher_mh_res_3fam.npy",
        x_tr_24,
        y_res_tr,
        g_tr,
        baseline_cm=base_tr,
        seed=331,
        n_jobs=n_jobs,
        label="mh_res",
    )
    q_dir = _load_or_train_mh(
        OUT_DIR / "teacher_mh_dir_3fam.npy",
        x_tr_24,
        y_tr,
        g_tr,
        baseline_cm=None,
        seed=332,
        n_jobs=n_jobs,
        label="mh_dir",
    )
    q_b50 = 0.50 * q_res + 0.50 * q_dir
    q_b50.sort(axis=1)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    configs = [
        ("b50_tw0.25_ep120", q_b50, 0.25, 120, 1.5e-3),
        ("b60_tw0.25_ep120", q_b60, 0.25, 120, 1.5e-3),
        ("b60_tw0.35_ep120", q_b60, 0.35, 120, 1.5e-3),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq, tw, ep, lr in configs:
        for seed in (42, 208, 777):
            mlp_dict, val_pinball = sw._distill_student(
                x_tr_14,
                y_tr,
                tq,
                x_cal_14,
                y_cal,
                seed=seed,
                teacher_weight=tw,
                huber_beta=1.0,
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
    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    best_mlp["mondrianConformal"] = mh31._fit_quantile_bin_mondrian(
        cal_preds, y_cal, x_cal_14[:, 2], feature_index=2, alpha=0.20, heavy_alpha=0.12
    )

    model_mh = copy.deepcopy(champ_mh)
    model_mh["version"] = "cirque-3.4-conus-mh"
    model_mh["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.4-conus-mh.json"
    c30._save_edge_model(out_model, model_mh)

    smh_33 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    smh_34 = mh31._eval_conus(ev_mh, model_mh["mlp"])
    s24_34 = mh31._eval_conus(ev_24, model_mh["mlp"])
    by_h = {
        f"{int(h_val)}h": {
            "n": int(len(grp)),
            "cirque_3_3_conus_mh": mh31._eval_conus(grp, champ_mh["mlp"]),
            "cirque_3_4_conus_mh": mh31._eval_conus(grp, model_mh["mlp"]),
        }
        for h_val, grp in ev_mh.groupby("horizon_hours")
    }
    promote_mh = (
        smh_34["crps_cm"] < smh_33["crps_cm"] and 0.78 <= smh_34["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote_mh_vs_c33": promote_mh,
        "holdout_24h": s24_34,
        "holdout_mh": {"cirque_3_3_conus_mh": smh_33, "cirque_3_4_conus_mh": smh_34},
        "by_horizon": by_h,
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_mh_c34.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
