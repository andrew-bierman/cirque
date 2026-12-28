#!/usr/bin/env python3
"""CONUS 3-family Residual + Direct Teacher Blend -> Distilled QuantileMLP (Cirque-3.3-CONUS).

Reuses cached ``teacher_res_kuchera_3fam.npy`` if present, trains 5-fold 3-family Direct 24f
teacher, blends ``0.60 * res + 0.40 * dir``, and distills 5-seed QuantileMLP(14) with
strict ``season == 2025`` selection and ``2025-26`` holdout evaluation.
"""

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
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"


def _oof_3family_direct_teacher(
    x_teacher: np.ndarray,
    y_tr: np.ndarray,
    groups: np.ndarray,
    *,
    seed: int = 442,
    n_jobs: int = 4,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_tr), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_tr, groups)):
        print(f"  Direct teacher fold {fold + 1}/5 (n_jobs={n_jobs})...", flush=True)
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
        cb.fit(x_teacher[tr_idx], y_tr[tr_idx])
        oof_cb[va_idx] = np.maximum(0.0, cb.predict(x_teacher[va_idx]))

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
            lgbm.fit(x_teacher[tr_idx], y_tr[tr_idx])
            oof_lgb[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_teacher[va_idx]))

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
            xgbm.fit(x_teacher[tr_idx], y_tr[tr_idx])
            oof_xgb[va_idx, q_idx] = np.maximum(0.0, xgbm.predict(x_teacher[va_idx]))

    q_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    q_oof.sort(axis=1)
    return q_oof


def main() -> None:
    n_jobs = 4
    torch.set_num_threads(n_jobs)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    base_c30 = json.loads((CACHE / "cirque30/cirque-3.0-conus.json").read_text(encoding="utf-8"))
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

    q_res = cr._load_or_train_teacher(
        OUT_DIR / "teacher_res_kuchera_3fam.npy",
        x_tr_24,
        y_res_tr,
        base_tr,
        g_tr,
        n_jobs=n_jobs,
    )
    dir_path = OUT_DIR / "teacher_dir_24f_3fam.npy"
    if dir_path.is_file():
        q_dir = np.load(dir_path, allow_pickle=False)
    else:
        q_dir = _oof_3family_direct_teacher(x_tr_24, y_tr, g_tr, n_jobs=n_jobs)
        tmp = dir_path.with_name(dir_path.name + ".tmp.npy")
        np.save(tmp, q_dir)
        tmp.replace(dir_path)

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
        f"CONUS Teacher OOF CRPS: res={res_crps:.4f}, dir={dir_crps:.4f}, blend60={blend_crps:.4f}",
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
            x_cal,
            y_cal,
            seed=seed,
            teacher_weight=0.35,
            huber_beta=1.0,
            lr=2.0e-3,
            epochs=85,
        )
        print(f"  [blend60_tw0.35] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    # Select heavy-bin conformal alpha strictly on cal (season == 2025) for >=44.5% cal tail cov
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

    model_c33 = copy.deepcopy(base_c30)
    model_c33["version"] = "cirque-3.3-conus"
    model_c33["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.3-conus.json"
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
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "selected_heavy_alpha": selected_heavy_alpha,
        "teacher_oof_crps": {
            "res": round(res_crps, 4),
            "dir": round(dir_crps, 4),
            "blend60": round(blend_crps, 4),
        },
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
        OUT_DIR / "scientific_benchmark_conus_c33.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    md = [
        "# Cirque-3.3-Edge-CONUS (60/40 Kuchera-Res+Dir Blend) vs Cirque-3.0-Edge-CONUS",
        "",
        f"- **Generated:** {report['generated_at']}",
        (
            f"- **Teacher OOF CRPS:** `res={res_crps:.4f} cm`, "
            f"`dir={dir_crps:.4f} cm`, `blend60={blend_crps:.4f} cm`"
        ),
        (
            f"- **Best Seed:** `{best_seed}` (cal pinball `{best_val:.5f}`, "
            f"heavy alpha `{selected_heavy_alpha}`)"
        ),
        f"- **Artifact Size:** `{report['artifact_kb']:.2f} KB`",
        f"- **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        (
            f"| Cirque-3.0-Edge-CONUS | {s30['crps_cm']:.4f} | {s30['mae_cm']:.4f} | "
            f"{s30['coverage_80pct'] * 100:.2f}% | {heavy_c30 * 100:.2f}% |"
        ),
        (
            f"| Cirque-3.3-Edge-CONUS | {s33['crps_cm']:.4f} | {s33['mae_cm']:.4f} | "
            f"{s33['coverage_80pct'] * 100:.2f}% | {heavy_c33 * 100:.2f}% |"
        ),
        "",
    ]
    (OUT_DIR / "scientific_benchmark_conus_c33.md").write_text("\n".join(md), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
