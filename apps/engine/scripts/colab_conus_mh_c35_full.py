#!/usr/bin/env python3
"""Colab T4 GPU trainer: 5f CB+LGBM+XGB(cuda) CONUS MH Res+Dir teachers + 15-run sweep."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("catboost", "lightgbm", "xgboost"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


_ensure_deps()

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import torch  # noqa: E402
from sklearn.model_selection import GroupKFold  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

RICH_COLS = (
    "hrrr_asnow_cm",
    "hrrr_kuchera_cm",
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "hrrr_10to1_cm",
    "rh_pct",
    "temp_500mb_c",
    "ivt_proxy",
    "lapse_rate_c_per_km",
    "elevation_m",
)


def _extract_24(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = [df[c].astype(np.float64).fillna(0.0).to_numpy() for c in RICH_COLS]
    return np.hstack([base14, np.column_stack(extra)])


def _oof_3family(
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    label: str,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/5 (xgb={xgb_device})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=4,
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
                n_jobs=4,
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
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ_mh = json.loads(Path("cirque-3.4-conus-mh.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_24 = _extract_24(tr_df)
    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = c30._nonneg_finite_target(tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    base_tr = np.maximum(0.0, tr_df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    g_tr = tr_df["station_id"].astype(str).to_numpy()
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = c30._nonneg_finite_target(cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    res_p = Path("teacher_mh_res_3fam.npy")
    dir_p = Path("teacher_mh_dir_3fam.npy")
    q_res = (
        np.load(res_p, allow_pickle=False)
        if res_p.is_file()
        else _oof_3family(x_tr_24, y_res_tr, g_tr, baseline_cm=base_tr, seed=331, label="mh_res")
    )
    if not res_p.is_file():
        np.save(res_p, q_res)
    q_dir = (
        np.load(dir_p, allow_pickle=False)
        if dir_p.is_file()
        else _oof_3family(x_tr_24, y_tr, g_tr, baseline_cm=None, seed=332, label="mh_dir")
    )
    if not dir_p.is_file():
        np.save(dir_p, q_dir)

    q_b50 = 0.50 * q_res + 0.50 * q_dir
    q_b50.sort(axis=1)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    configs = [
        ("b60_tw0.25_lr2.0e-3", q_b60, 0.25, 2.0e-3, 120),
        ("b60_tw0.35_lr1.8e-3", q_b60, 0.35, 1.8e-3, 120),
        ("b50_tw0.25_lr2.0e-3", q_b50, 0.25, 2.0e-3, 120),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq, tw, lr, ep in configs:
        for seed in (42, 108, 314, 777, 1337):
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
    best_mlp["mondrianConformal"] = mh31._fit_quantile_bin_mondrian(
        cal_preds, y_cal, x_cal_14[:, 2], feature_index=2, alpha=0.20, heavy_alpha=0.12
    )

    model_mh = copy.deepcopy(champ_mh)
    model_mh["version"] = "cirque-3.5-conus-mh"
    model_mh["mlp"] = best_mlp
    Path("cirque-3.5-conus-mh-gpu.json").write_text(
        json.dumps(model_mh, separators=(",", ":")), encoding="utf-8"
    )

    smh_34 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    smh_35 = mh31._eval_conus(ev_mh, model_mh["mlp"])
    promote_mh = (
        smh_35["crps_cm"] < smh_34["crps_cm"] and 0.78 <= smh_35["coverage_80pct"] <= 0.83
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.5-conus-mh-gpu.json").stat().st_size / 1024.0, 2),
        "promote_mh_vs_c34": promote_mh,
        "holdout_mh": {"cirque_3_4_conus_mh": smh_34, "cirque_3_5_conus_mh": smh_35},
    }
    Path("scientific_benchmark_conus_mh_gpu_c35.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
