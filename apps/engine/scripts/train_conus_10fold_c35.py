#!/usr/bin/env python3
"""10-fold GroupKFold higher-capacity CB(d=8)+LGBM(l=63)+XGB(d=7) 60/40 Res+Dir CONUS teacher."""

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
import sweep_conus_residual_student as sw  # noqa: E402
import train_conus_residual_c32 as cr  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
TEACHER_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_10fold_c35"


def _oof_10fold_teacher(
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
    gkf = GroupKFold(n_splits=10)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/10 (n_jobs={n_jobs})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=1000,
            learning_rate=0.04,
            depth=8,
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
                n_estimators=700,
                learning_rate=0.035,
                num_leaves=63,
                min_child_samples=35,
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
                n_estimators=650,
                learning_rate=0.035,
                max_depth=7,
                subsample=0.85,
                colsample_bytree=0.85,
                tree_method="hist",
                device="cpu",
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


def _load_or_train(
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
            return arr
    oof = _oof_10fold_teacher(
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

    base_c33 = json.loads((TEACHER_DIR / "cirque-3.3-conus.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet(CACHE / "phase6/snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet(CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet").reset_index(
        drop=True
    )
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    x_tr_24 = cr._extract_24_conus_features(tr_conus)
    y_tr = c30._nonneg_finite_target(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    base_tr = np.maximum(0.0, tr_conus["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    g_tr = tr_conus["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = c30._nonneg_finite_target(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = c30._nonneg_finite_target(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = _load_or_train(
        OUT_DIR / "teacher_10f_res.npy",
        x_tr_24,
        y_res_tr,
        g_tr,
        baseline_cm=base_tr,
        seed=351,
        n_jobs=n_jobs,
        label="10f_res",
    )
    q_dir = _load_or_train(
        OUT_DIR / "teacher_10f_dir.npy",
        x_tr_24,
        y_tr,
        g_tr,
        baseline_cm=None,
        seed=352,
        n_jobs=n_jobs,
        label="10f_dir",
    )
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)
    b60_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_b60[:, 0], q_b60[:, 1], q_b60[:, 2]))
    )
    print(f"10-fold Teacher OOF CRPS: blend60={b60_crps:.4f} cm", flush=True)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 777):
        mlp_dict, val_pinball = sw._distill_student(
            x_tr_14,
            y_tr,
            q_b60,
            x_cal,
            y_cal,
            seed=seed,
            teacher_weight=0.35,
            huber_beta=1.0,
            lr=2.0e-3,
            epochs=85,
        )
        print(f"  [10f_b60] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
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

    model_c35 = copy.deepcopy(base_c33)
    model_c35["version"] = "cirque-3.5-conus"
    model_c35["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.5-conus-10f.json"
    c30._save_edge_model(out_model, model_c35)

    q_c33 = se.evaluate_exported_mlp(x_ev, base_c33["mlp"], apply_conformal=True)
    q_c35 = se.evaluate_exported_mlp(x_ev, model_c35["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c33_crps = se.per_sample_crps_quantiles(y_ev, q_c33[:, 0], q_c33[:, 1], q_c33[:, 2])
    c35_crps = se.per_sample_crps_quantiles(y_ev, q_c35[:, 0], q_c35[:, 1], q_c35[:, 2])
    s33 = se.compute_skill_summary(y_ev, q_c33)
    s35 = se.compute_skill_summary(y_ev, q_c35)
    heavy_c35, heavy_n = c30._interval_coverage(y_ev, q_c35, y_ev >= 30.0)
    heavy_c33, _ = c30._interval_coverage(y_ev, q_c33, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(c35_crps, c33_crps, dates)

    promote = (
        s35["crps_cm"] < s33["crps_cm"]
        and 0.78 <= s35["coverage_80pct"] <= 0.83
        and heavy_c35 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_10f_b60_crps_cm": round(b60_crps, 4),
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_3_conus": {**s33, "heavy_ge30cm_cov": round(heavy_c33, 4)},
        "cirque_3_5_conus": {
            **s35,
            "heavy_ge30cm_cov": round(heavy_c35, 4),
            "dm_vs_c33": dm,
        },
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_10f_c35.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
