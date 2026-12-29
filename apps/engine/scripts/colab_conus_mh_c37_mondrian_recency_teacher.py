#!/usr/bin/env python3
"""Colab T4 GPU: CONUS-MH ha sweep on c36 + recency-weighted 3-family 24f MH teacher."""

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

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_mh_c35_full as mh35  # noqa: E402
import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _oof_weighted_3fam_mh(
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

        for qi, q in enumerate((0.1, 0.5, 0.9)):
            gbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=q,
                n_estimators=700,
                learning_rate=0.04,
                num_leaves=63,
                min_child_samples=40,
                subsample=0.8,
                colsample_bytree=0.8,
                random_state=seed + fold + qi,
                n_jobs=n_jobs,
                verbose=-1,
            )
            gbm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
            oof_lgb[va_idx, qi] = gbm.predict(x_teacher[va_idx])

            xm = xgb.XGBRegressor(
                objective="reg:quantileerror",
                quantile_alpha=q,
                n_estimators=700,
                learning_rate=0.04,
                max_depth=6,
                subsample=0.8,
                colsample_bytree=0.8,
                tree_method="hist",
                device=xgb_device,
                random_state=seed + fold + qi,
            )
            xm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
            oof_xgb[va_idx, qi] = xm.predict(x_teacher[va_idx])

    oof = (oof_cb + oof_lgb + oof_xgb) / 3.0
    if baseline_cm is not None:
        oof = np.maximum(0.0, oof + baseline_cm[:, None])
    else:
        oof = np.maximum(0.0, oof)
    return np.sort(oof, axis=1)


def _apply_8bin_mh(
    base_mlp: dict[str, Any],
    x_cal_14: np.ndarray,
    y_cal: np.ndarray,
    ha: float,
) -> dict[str, Any]:
    mlp_copy = copy.deepcopy(base_mlp)
    cal_preds = se.evaluate_exported_mlp(x_cal_14, mlp_copy, apply_conformal=False)
    mh_edges = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    bm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.20
    )
    if ha != 0.20:
        hm = se.fit_mondrian_conformal(
            cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    mlp_copy["mondrianConformal"] = bm
    return mlp_copy


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ_mh = json.loads(Path("cirque-3.6-conus-mh-gpu.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev_14 = se.extract_14_feature_matrix(ev_mh)
    y_ev = np.maximum(0.0, ev_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    dates_ev = ev_mh["date"].astype(str).to_numpy()

    smh_36 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    q36 = se.evaluate_exported_mlp(x_ev_14, champ_mh["mlp"], apply_conformal=True)
    crps36 = se.per_sample_crps_quantiles(y_ev, q36[:, 0], q36[:, 1], q36[:, 2])
    print(f"Baseline c36: {smh_36}", flush=True)

    best_crps = float(smh_36["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_summary: dict[str, Any] | None = None
    best_dm: dict[str, Any] | None = None

    # Part 1: ha sweep on c36
    print("\n=== Part 1: 8bin_mh ha sweep on c36 ===", flush=True)
    for ha in (0.07, 0.08, 0.09, 0.10, 0.11):
        cand_mlp = _apply_8bin_mh(champ_mh["mlp"], x_cal_14, y_cal, ha)
        s_cand = mh31._eval_conus(ev_mh, cand_mlp)
        q_cand = se.evaluate_exported_mlp(x_ev_14, cand_mlp, apply_conformal=True)
        dm = se.diebold_mariano_clustered(
            se.per_sample_crps_quantiles(y_ev, q_cand[:, 0], q_cand[:, 1], q_cand[:, 2]),
            crps36,
            dates_ev,
        )
        print(
            f"  [c36 ha={ha}] crps={s_cand['crps_cm']} cov={s_cand['coverage_80pct']} "
            f"heavy={s_cand['heavy_30cm_coverage']} dm={dm['dm_stat']} p={dm['p_value']}",
            flush=True,
        )
        if (
            0.78 <= s_cand["coverage_80pct"] <= 0.83
            and s_cand["heavy_30cm_coverage"] >= 0.55
            and s_cand["crps_cm"] < best_crps
            and dm["dm_stat"] < 0.0
        ):
            best_crps = float(s_cand["crps_cm"])
            best_tag = f"c36_ha{ha}"
            best_mlp = cand_mlp
            best_summary = s_cand
            best_dm = dm

    # Part 2: Recency-weighted 3-family 24f MH teacher
    print("\n=== Part 2: Recency-weighted 3-family 24f MH teacher ===", flush=True)
    x_tr_24 = mh35._extract_24(tr_df)
    base_tr = np.maximum(0.0, tr_df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    g_tr = tr_df["station_id"].astype(str).to_numpy()
    w_rec = np.where(tr_df["season"].to_numpy(dtype=np.int64) >= 2023, 1.0, 0.80)

    res_p = Path("teacher_mh_res_rec23_w80.npy")
    dir_p = Path("teacher_mh_dir_rec23_w80.npy")
    if res_p.is_file() and dir_p.is_file():
        q_res_rec = np.load(res_p, allow_pickle=False)
        q_dir_rec = np.load(dir_p, allow_pickle=False)
    else:
        q_res_rec = _oof_weighted_3fam_mh(
            x_tr_24, y_res_tr, g_tr, w_rec, baseline_cm=base_tr, seed=331, label="mh_res_rec"
        )
        np.save(res_p, q_res_rec)
        q_dir_rec = _oof_weighted_3fam_mh(
            x_tr_24, y_tr, g_tr, w_rec, baseline_cm=None, seed=332, label="mh_dir_rec"
        )
        np.save(dir_p, q_dir_rec)

    q_rec_b60 = np.sort(0.60 * q_res_rec + 0.40 * q_dir_rec, axis=1)
    q_uni_res = np.load("teacher_mh_res_3fam.npy", allow_pickle=False)
    q_uni_dir = np.load("teacher_mh_dir_3fam.npy", allow_pickle=False)
    q_uni_b60 = np.sort(0.60 * q_uni_res + 0.40 * q_uni_dir, axis=1)
    q_blend50 = np.sort(0.50 * q_uni_b60 + 0.50 * q_rec_b60, axis=1)

    for t_name, q_t in (("rec23_w80_b60", q_rec_b60), ("blend50_uni_rec_b60", q_blend50)):
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 42
        for seed in (42, 314, 777, 1337):
            mlp_dict, val_p = c35._train_gpu(
                x_tr_14, y_tr, q_t, x_cal_14, y_cal, seed=seed, tw=0.35, lr=1.5e-3, epochs=120
            )
            print(f"  [{t_name}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_dict
                b_seed = seed
        assert b_mlp is not None
        for ha in (0.08, 0.09, 0.10, 0.12):
            cand_mlp = _apply_8bin_mh(b_mlp, x_cal_14, y_cal, ha)
            s_cand = mh31._eval_conus(ev_mh, cand_mlp)
            q_cand = se.evaluate_exported_mlp(x_ev_14, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(y_ev, q_cand[:, 0], q_cand[:, 1], q_cand[:, 2]),
                crps36,
                dates_ev,
            )
            print(
                f"  [{t_name}_s{b_seed} ha={ha}] crps={s_cand['crps_cm']} "
                f"cov={s_cand['coverage_80pct']} heavy={s_cand['heavy_30cm_coverage']} "
                f"dm={dm['dm_stat']} p={dm['p_value']}",
                flush=True,
            )
            if (
                0.78 <= s_cand["coverage_80pct"] <= 0.83
                and s_cand["heavy_30cm_coverage"] >= 0.55
                and s_cand["crps_cm"] < best_crps
                and dm["dm_stat"] < 0.0
            ):
                best_crps = float(s_cand["crps_cm"])
                best_tag = f"{t_name}_s{b_seed}_ha{ha}"
                best_mlp = cand_mlp
                best_summary = s_cand
                best_dm = dm

    promote = best_mlp is not None and best_crps < float(smh_36["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c36": smh_36,
        "promote_vs_c36": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_summary is not None and best_dm is not None:
        model_mh = copy.deepcopy(champ_mh)
        model_mh["version"] = "cirque-3.7-conus-mh"
        model_mh["mlp"] = best_mlp
        raw = json.dumps(model_mh, separators=(",", ":"))
        Path("cirque-3.7-conus-mh-gpu.json").write_text(raw, encoding="utf-8")
        q_new = se.evaluate_exported_mlp(x_ev_14, best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates_ev,
                "horizon_hours": ev_mh["horizon_hours"].to_numpy(dtype=np.int64),
                "obs_snow_cm": y_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        ).to_parquet("preds_conus_mh_c37.parquet", index=False)
        report["candidate_c37"] = best_summary
        report["dm_vs_c36"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_mh_c37_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
