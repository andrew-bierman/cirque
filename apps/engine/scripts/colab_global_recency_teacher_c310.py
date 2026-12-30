#!/usr/bin/env python3
"""Colab T4 GPU: 5-fold recency-weighted 3-family Res+Dir teacher on Global v7."""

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
from sklearn.model_selection import GroupKFold

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_global_recency_c38 as rec38  # noqa: E402
import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.physics.snow_quality import kuchera_slr  # noqa: E402


def _kuchera_baseline_cm(df: pd.DataFrame) -> np.ndarray:
    swe_mm = np.maximum(0.0, df["nwp_p50_swe_mm"].fillna(0.0).to_numpy(dtype=np.float64))
    temp_c = df["temp_c"].fillna(0.0).to_numpy(dtype=np.float64)
    rh_pct = df["rh_pct"].fillna(85.0).to_numpy(dtype=np.float64)
    wind_kph = df["ridge_wind_kph"].fillna(15.0).to_numpy(dtype=np.float64)
    t500_c = df["temp_500mb_c"].fillna(-20.0).to_numpy(dtype=np.float64)
    slr = np.array(
        [
            kuchera_slr(float(t), float(r), float(w), float(t5))
            for t, r, w, t5 in zip(temp_c, rh_pct, wind_kph, t500_c, strict=True)
        ],
        dtype=np.float64,
    )
    return np.maximum(0.0, swe_mm * slr / 10.0)


def _extract_teacher_features(df: pd.DataFrame, baseline_cm: np.ndarray) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            baseline_cm,
            df["rh_pct"].fillna(85.0).to_numpy(dtype=np.float64),
            df["temp_500mb_c"].fillna(-20.0).to_numpy(dtype=np.float64),
            df["ivt_proxy"].fillna(0.0).to_numpy(dtype=np.float64),
            df["lapse_rate_c_per_km"].fillna(0.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["horizon_hours"].fillna(24.0).to_numpy(dtype=np.float64),
            df["elevation_m"].fillna(2000.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _oof_weighted_3fam(
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    sample_weight: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    label: str,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    n_jobs = os.cpu_count() or 2
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/5...", flush=True)
        w_tr = sample_weight[tr_idx]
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
        cb.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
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
            lgbm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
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
            xgbm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
            oof_xgb[va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    raw_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    if baseline_cm is not None:
        q_oof = np.maximum(0.0, baseline_cm[:, None] + raw_oof)
    else:
        q_oof = np.maximum(0.0, raw_oof)
    q_oof.sort(axis=1)
    return q_oof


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

    base_tr = _kuchera_baseline_cm(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    x_tr_teacher = _extract_teacher_features(tr_g, base_tr)
    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    seasons = tr_g["season"].to_numpy(dtype=np.int64)
    w_vec = np.where(seasons >= 2020, 1.0, 0.70)
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    res_path = Path("teacher_res_recency_v7.npy")
    dir_path = Path("teacher_dir_recency_v7.npy")
    if res_path.exists():
        q_res = np.load(res_path, allow_pickle=False)
    else:
        q_res = _oof_weighted_3fam(
            x_tr_teacher, y_res_tr, g_tr, w_vec, baseline_cm=base_tr, seed=341, label="v7_res_rec"
        )
        np.save(res_path, q_res)
    if dir_path.exists():
        q_dir = np.load(dir_path, allow_pickle=False)
    else:
        q_dir = _oof_weighted_3fam(
            x_tr_teacher, y_tr, g_tr, w_vec, baseline_cm=None, seed=342, label="v7_dir_rec"
        )
        np.save(dir_path, q_dir)

    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 314, 777):
        mlp_dict, val_pinball = rec38._train_global_recency_gpu(
            x_tr_14, y_tr, q_b60, w_vec, x_cal, y_cal, seed=seed
        )
        print(f"  [rec_teacher_b60] seed={seed} cal={val_pinball:.5f}", flush=True)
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
    Path("cirque-3.10-global-recteach.json").write_text(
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
        "best_config": "recency_teacher_b60_tw0.25",
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(
            Path("cirque-3.10-global-recteach.json").stat().st_size / 1024.0, 2
        ),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_9_global": s4_39, "cirque_3_10_global": s4_310},
        "v5": {"cirque_3_9_global": s5_39, "cirque_3_10_global": s5_310},
        "v6": {"cirque_3_9_global": s6_39, "cirque_3_10_global": s6_310},
        "v7": {"cirque_3_9_global": s7_39, "cirque_3_10_global": s7_310},
    }
    Path("scientific_benchmark_global_recteach_c310.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
