#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CB+LGBM+XGB residual-over-Kuchera teacher -> 5-seed distilled MLP."""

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

if Path("/global_mountain_arco_era5_v4.parquet").exists():
    os.chdir("/")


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

import lightgbm as lgb  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import torch  # noqa: E402
import xgboost as xgb  # noqa: E402
from catboost import CatBoostRegressor  # noqa: E402
from sklearn.model_selection import GroupKFold  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_global_cirque30 as g30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.physics.snow_quality import kuchera_slr  # noqa: E402


def _kuchera_baseline_cm(df: pd.DataFrame) -> np.ndarray:
    """Compute physical ERA5+Kuchera snowfall baseline (cm) from SWE and thermodynamics."""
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


def _oof_3family_residual_teacher(
    x_teacher: np.ndarray,
    y_res: np.ndarray,
    baseline_cm: np.ndarray,
    groups: np.ndarray,
    seed: int = 323,
) -> np.ndarray:
    """5-fold GroupKFold CB+LGBM+XGB teacher predicting signed residual over Kuchera baseline."""
    device = "GPU" if torch.cuda.is_available() else "CPU"
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_res), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_res), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_res), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_res, groups)):
        print(f"  Residual teacher fold {fold + 1}/5 (device={device})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=8,
            verbose=0,
        )
        cb.fit(x_teacher[tr_idx], y_res[tr_idx])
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
                colsample_bytree=0.85,
                n_jobs=8,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_teacher[tr_idx], y_res[tr_idx])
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
            xgbm.fit(x_teacher[tr_idx], y_res[tr_idx])
            oof_xgb[va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    res_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    q_oof = np.maximum(0.0, baseline_cm[:, None] + res_oof)
    q_oof.sort(axis=1)
    return q_oof


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    base_g30 = g30.load_edge_model("cirque-3.0-global.json")
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")

    tr_g = v6[v6["season"] <= 2023].reset_index(drop=True)
    cal_g = v6[v6["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    g30.require_rows(
        train=tr_g, calibration=cal_g, holdout_v4=ev_v4, holdout_v5=ev_v5, holdout_v6=ev_v6
    )

    base_tr = _kuchera_baseline_cm(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    x_tr_teacher = _extract_teacher_features(tr_g, base_tr)
    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    g_tr = tr_g["station_id"].astype(str).to_numpy()

    x_cal_14 = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold CB+LGBM+XGB residual teacher on v6_10yr "
        f"(train={len(tr_g)}, cal={len(cal_g)}, res_mean={y_res_tr.mean():.3f} cm)...",
        flush=True,
    )
    q_oof = _oof_3family_residual_teacher(x_tr_teacher, y_res_tr, base_tr, g_tr, seed=323)
    teacher_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_oof[:, 0], q_oof[:, 1], q_oof[:, 2]))
    )
    print(f"  Residual teacher OOF CRPS={teacher_crps:.4f} cm", flush=True)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(
            x_tr_14, y_tr, q_oof, x_cal_14, y_cal, seed=seed
        )
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")
    model_res = copy.deepcopy(base_g30)
    model_res["version"] = "cirque-3.2-global-residual"
    model_res["mlp"] = best_mlp
    g30.save_edge_model("cirque-3.2-global-residual.json", model_res)

    s4_30 = _eval_split(ev_v4, base_g30["mlp"])
    s4_res = _eval_split(ev_v4, model_res["mlp"])
    s5_30 = _eval_split(ev_v5, base_g30["mlp"])
    s5_res = _eval_split(ev_v5, model_res["mlp"])
    s6_30 = _eval_split(ev_v6, base_g30["mlp"])
    s6_res = _eval_split(ev_v6, model_res["mlp"])

    by_region: dict[str, Any] = {}
    for reg, grp in ev_v6.groupby("macro_region"):
        by_region[str(reg)] = {
            "n": int(len(grp)),
            "cirque_3_0_global": _eval_split(grp, base_g30["mlp"]),
            "cirque_3_2_global_residual": _eval_split(grp, model_res["mlp"]),
        }

    gate_passed = (
        s4_res["crps_cm"] < 3.3147
        and s5_res["crps_cm"] < 3.1465
        and s6_res["crps_cm"] < 3.1439
        and 0.78 <= s4_res["coverage_80pct"] <= 0.83
        and 0.78 <= s5_res["coverage_80pct"] <= 0.83
        and 0.78 <= s6_res["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_oof_crps_cm": round(teacher_crps, 4),
        "artifact_kb": round(
            Path("cirque-3.2-global-residual.json").stat().st_size / 1024.0, 2
        ),
        "v6_rows": int(len(v6)),
        "v6_stations": int(v6["station_id"].nunique()),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_0_global": s4_30, "cirque_3_2_global_residual": s4_res},
        "v5": {"cirque_3_0_global": s5_30, "cirque_3_2_global_residual": s5_res},
        "v6": {"cirque_3_0_global": s6_30, "cirque_3_2_global_residual": s6_res},
        "v6_by_region": by_region,
    }
    g30.atomic_write_text(
        "scientific_benchmark_global_residual_c32.json", json.dumps(report, indent=2)
    )

    md_lines = [
        "# Cirque-3.2-Edge-Global-Residual (Kuchera Residual Teacher) vs Cirque-3.0-Edge-Global",
        "",
        (
            f"- **Dataset `v6_10yr`**: `{len(v6):,}` rows across "
            f"`{v6['station_id'].nunique()}` stations"
        ),
        f"- **Teacher OOF CRPS**: `{teacher_crps:.4f} cm`",
        f"- **Best Seed**: `{best_seed}` (cal pinball `{best_val:.5f}`)",
        f"- **Artifact Size**: `{report['artifact_kb']:.2f} KB`",
        f"- **Promote Gate**: `{'PASS' if gate_passed else 'HOLD'}`",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: |",
        *(
            f"| {bench} | {label} | "
            f"{s['crps_cm']:.4f} | {s['mae_cm']:.4f} | "
            f"{s['coverage_80pct'] * 100:.1f}% |"
            for bench, label, s in (
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.0-Edge-Global", s4_30),
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.2-Edge-Global-Residual", s4_res),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.0-Edge-Global", s5_30),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.2-Edge-Global-Residual", s5_res),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.0-Edge-Global", s6_30),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.2-Edge-Global-Residual", s6_res),
            )
        ),
        "",
    ]
    g30.atomic_write_text("scientific_benchmark_global_residual_c32.md", "\n".join(md_lines))
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
