#!/usr/bin/env python3
"""Multi-Horizon CONUS (24h/48h/72h) 3-family Res+Dir Blend -> Cirque-3.3-CONUS-MH."""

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
from sklearn.model_selection import GroupKFold

SCRIPT_DIR = Path(__file__).resolve().parent
ENGINE_SRC = SCRIPT_DIR.parent / "src"
sys.path.insert(0, str(SCRIPT_DIR))
sys.path.insert(0, str(ENGINE_SRC))

import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402
import sweep_conus_residual_student as sw  # noqa: E402
import train_conus_residual_c32 as cr  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
DEFAULT_OUT = Path.home() / ".cache/cirque-ml/conus_mh_c33"


def _oof_3family(
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    n_jobs: int,
    label: str,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/5 (n_jobs={n_jobs})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=n_jobs,
            verbose=0,
        )
        cb.fit(x_teacher[tr_idx], y_target[tr_idx])
        oof_cb[va_idx] = cb.predict(x_teacher[va_idx])

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=600,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                subsample_freq=1,
                colsample_bytree=0.85,
                n_jobs=n_jobs,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_teacher[tr_idx], y_target[tr_idx])
            oof_lgb[va_idx, q_idx] = lgbm.predict(x_teacher[va_idx])

            xgbm = xgb.XGBRegressor(
                objective="reg:quantileerror",
                quantile_alpha=alpha,
                n_estimators=550,
                learning_rate=0.04,
                max_depth=6,
                subsample=0.85,
                colsample_bytree=0.85,
                tree_method="hist",
                device=xgb_device,
                nthread=n_jobs,
                random_state=seed + fold * 10 + q_idx,
            )
            xgbm.fit(x_teacher[tr_idx], y_target[tr_idx])
            oof_xgb[va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    raw_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    q_oof = (
        np.maximum(0.0, baseline_cm[:, None] + raw_oof)
        if baseline_cm is not None
        else np.maximum(0.0, raw_oof)
    )
    q_oof.sort(axis=1)
    return q_oof


def main() -> None:
    n_jobs = 8
    torch.set_num_threads(n_jobs)
    DEFAULT_OUT.mkdir(parents=True, exist_ok=True)

    base_30 = json.loads((CACHE / "cirque30/cirque-3.0-conus.json").read_text(encoding="utf-8"))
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

    q_res = _oof_3family(
        x_tr_24, y_res_tr, g_tr, baseline_cm=base_tr, seed=331, n_jobs=n_jobs, label="mh_res"
    )
    q_dir = _oof_3family(
        x_tr_24, y_tr, g_tr, baseline_cm=None, seed=332, n_jobs=n_jobs, label="mh_dir"
    )
    q_blend = 0.60 * q_res + 0.40 * q_dir
    q_blend.sort(axis=1)

    res_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_res[:, 0], q_res[:, 1], q_res[:, 2]))
    )
    dir_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_dir[:, 0], q_dir[:, 1], q_dir[:, 2]))
    )
    blend_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_blend[:, 0], q_blend[:, 1], q_blend[:, 2]))
    )
    print(
        f"MH Teacher OOF CRPS: res={res_crps:.4f}, dir={dir_crps:.4f}, blend60={blend_crps:.4f}",
        flush=True,
    )

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = sw._distill_student(
            x_tr_14,
            y_tr,
            q_blend,
            x_cal_14,
            y_cal,
            seed=seed,
            teacher_weight=0.40,
            huber_beta=1.25,
            lr=2.0e-3,
            epochs=85,
        )
        print(f"  [mh_blend60] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    best_mlp["mondrianConformal"] = mh31._fit_quantile_bin_mondrian(
        cal_preds, y_cal, x_cal_14[:, 2], feature_index=2, alpha=0.20, heavy_alpha=0.12
    )

    model_mh = copy.deepcopy(base_30)
    model_mh["version"] = "cirque-3.3-conus-mh"
    model_mh["mlp"] = best_mlp
    out_model = DEFAULT_OUT / "cirque-3.3-conus-mh.json"
    c30._save_edge_model(out_model, model_mh)

    smh = mh31._eval_conus(ev_mh, model_mh["mlp"])
    s24 = mh31._eval_conus(ev_24, model_mh["mlp"])
    by_h = {
        f"{int(h_val)}h": {
            "n": int(len(grp)),
            "cirque_3_3_conus_mh": mh31._eval_conus(grp, model_mh["mlp"]),
        }
        for h_val, grp in ev_mh.groupby("horizon_hours")
    }
    promote_mh = smh["crps_cm"] < 3.4357 and 0.78 <= smh["coverage_80pct"] <= 0.83

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_oof_crps": {
            "res": round(res_crps, 4),
            "dir": round(dir_crps, 4),
            "blend60": round(blend_crps, 4),
        },
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote_mh_vs_c31": promote_mh,
        "holdout_24h": s24,
        "holdout_mh": smh,
        "by_horizon": by_h,
    }
    c30._write_json_atomic(
        DEFAULT_OUT / "scientific_benchmark_conus_mh_c33.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
