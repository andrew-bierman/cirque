#!/usr/bin/env python3
"""CONUS Residual-over-HRRR-Kuchera 3-family teacher -> 5-seed distilled QuantileMLP.

Ports the promoted Cirque-3.2-Edge-Global-Residual recipe to Western US 3 km HRRR:
- 5-fold station-grouped CatBoost + LightGBM + XGBoost teacher predicting signed residual
  over ``hrrr_kuchera_cm`` using 24 meteorological & terrain features.
- 5-seed distilled 14->128->64->32->3 QuantileMLP with EMA, cosine annealing, and
  c30 Mondrian conformal calibration fitted strictly on ``season == 2025``.
- Evaluated on unseen 2025-26 backfill (``snotel_hrrr_3km_2026_backfill.parquet``)
  against ``cirque-3.0-conus.json``.
"""

from __future__ import annotations

import argparse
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

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
DEFAULT_V3 = CACHE / "phase6/snotel_hrrr_3km_v3.parquet"
DEFAULT_B26 = CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet"
DEFAULT_C30 = CACHE / "cirque30/cirque-3.0-conus.json"
DEFAULT_OUT = Path.home() / ".cache/cirque-ml/conus_residual_c32"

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


def _extract_24_conus_features(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = [df[c].astype(np.float64).fillna(0.0).to_numpy() for c in RICH_COLS]
    return np.hstack([base14, np.column_stack(extra)])


def _oof_3family_residual_teacher(
    x_teacher: np.ndarray,
    y_res: np.ndarray,
    baseline_cm: np.ndarray,
    groups: np.ndarray,
    *,
    seed: int = 324,
    n_jobs: int = 4,
) -> np.ndarray:
    """5-fold GroupKFold CB+LGBM+XGB teacher predicting signed residual over HRRR Kuchera."""
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_res), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_res), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_res), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_res, groups)):
        print(f"  Residual teacher fold {fold + 1}/5 (n_jobs={n_jobs})...", flush=True)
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
                subsample_freq=1,
                colsample_bytree=0.85,
                n_jobs=n_jobs,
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
                nthread=n_jobs,
                random_state=seed + fold * 10 + q_idx,
            )
            xgbm.fit(x_teacher[tr_idx], y_res[tr_idx])
            oof_xgb[va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    res_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    q_oof = np.maximum(0.0, baseline_cm[:, None] + res_oof)
    q_oof.sort(axis=1)
    return q_oof


def _load_or_train_teacher(
    cache_path: Path,
    x_tr_24: np.ndarray,
    y_res_tr: np.ndarray,
    base_tr: np.ndarray,
    g_tr: np.ndarray,
    *,
    n_jobs: int,
) -> np.ndarray:
    if cache_path.is_file():
        arr = np.load(cache_path, allow_pickle=False)
        if arr.shape == (len(y_res_tr), 3) and np.all(np.isfinite(arr)):
            print(f"Loaded cached 3-family residual teacher OOF from {cache_path}", flush=True)
            return arr
    oof = _oof_3family_residual_teacher(x_tr_24, y_res_tr, base_tr, g_tr, n_jobs=n_jobs)
    tmp = cache_path.with_name(cache_path.name + ".tmp.npy")
    np.save(tmp, oof)
    tmp.replace(cache_path)
    return oof


def main() -> None:
    parser = argparse.ArgumentParser(description="Train CONUS residual-over-Kuchera c32 candidate")
    parser.add_argument("--v3-parquet", type=Path, default=DEFAULT_V3)
    parser.add_argument("--b26-parquet", type=Path, default=DEFAULT_B26)
    parser.add_argument("--champion-json", type=Path, default=DEFAULT_C30)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--n-jobs", type=int, default=4)
    args = parser.parse_args()

    torch.set_num_threads(max(1, args.n_jobs))
    args.out_dir.mkdir(parents=True, exist_ok=True)

    c30._require_inputs(str(args.v3_parquet), str(args.b26_parquet), str(args.champion_json))
    base_c30 = json.loads(args.champion_json.read_text(encoding="utf-8"))
    c30._validate_edge_model(base_c30)

    v3 = pd.read_parquet(args.v3_parquet)
    ev_conus = pd.read_parquet(args.b26_parquet).reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)
    c30._require_rows(train=len(tr_conus), cal=len(cal_conus), holdout=len(ev_conus))

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    x_tr_24 = _extract_24_conus_features(tr_conus)
    y_tr = c30._nonneg_finite_target(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    base_tr = np.maximum(0.0, tr_conus["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    g_tr = tr_conus["station_id"].astype(str).to_numpy()

    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = c30._nonneg_finite_target(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = c30._nonneg_finite_target(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 3-family 24f residual teacher (train={len(tr_conus)}, cal={len(cal_conus)}, "
        f"res_mean={y_res_tr.mean():.3f} cm, n_jobs={args.n_jobs})...",
        flush=True,
    )
    oof = _load_or_train_teacher(
        args.out_dir / "teacher_res_kuchera_3fam.npy",
        x_tr_24,
        y_res_tr,
        base_tr,
        g_tr,
        n_jobs=args.n_jobs,
    )
    teacher_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, oof[:, 0], oof[:, 1], oof[:, 2]))
    )
    print(f"  Residual teacher OOF CRPS={teacher_crps:.4f} cm", flush=True)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(
            x_tr_14, y_tr, oof, x_cal, y_cal, seed=seed
        )
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")

    model_res = copy.deepcopy(base_c30)
    model_res["version"] = "cirque-3.2-conus-residual"
    model_res["mlp"] = best_mlp
    out_model = args.out_dir / "cirque-3.2-conus-residual.json"
    c30._save_edge_model(out_model, model_res)

    q_c30 = se.evaluate_exported_mlp(x_ev, base_c30["mlp"], apply_conformal=True)
    q_res = se.evaluate_exported_mlp(x_ev, model_res["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c30_crps = se.per_sample_crps_quantiles(y_ev, q_c30[:, 0], q_c30[:, 1], q_c30[:, 2])
    res_crps = se.per_sample_crps_quantiles(y_ev, q_res[:, 0], q_res[:, 1], q_res[:, 2])
    s30 = se.compute_skill_summary(y_ev, q_c30)
    sres = se.compute_skill_summary(y_ev, q_res)
    heavy_res, heavy_n = c30._interval_coverage(y_ev, q_res, y_ev >= 30.0)
    heavy_c30, _ = c30._interval_coverage(y_ev, q_c30, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(res_crps, c30_crps, dates)

    promote = (
        sres["crps_cm"] < s30["crps_cm"]
        and 0.78 <= sres["coverage_80pct"] <= 0.83
        and heavy_res >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_oof_crps_cm": round(teacher_crps, 4),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_0_conus": {**s30, "heavy_ge30cm_cov": round(heavy_c30, 4)},
        "cirque_3_2_conus_residual": {
            **sres,
            "heavy_ge30cm_cov": round(heavy_res, 4),
            "dm_vs_c30": dm,
        },
    }
    c30._write_json_atomic(
        args.out_dir / "scientific_benchmark_conus_residual_c32.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    md = [
        "# Cirque-3.2-Edge-CONUS-Residual vs Cirque-3.0-Edge-CONUS (2025-26 Unseen Holdout)",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Teacher OOF CRPS:** `{teacher_crps:.4f} cm`",
        f"- **Best Seed:** `{best_seed}` (cal pinball `{best_val:.5f}`)",
        f"- **Artifact Size:** `{report['artifact_kb']:.2f} KB`",
        f"- **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        f"- **DM vs C3.0:** `stat={dm['dm_stat']:.3f}`, `p={dm['p_value']:.4g}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        (
            f"| Cirque-3.0-Edge-CONUS | {s30['crps_cm']:.4f} | {s30['mae_cm']:.4f} | "
            f"{s30['coverage_80pct'] * 100:.1f}% | {heavy_c30 * 100:.1f}% |"
        ),
        (
            f"| Cirque-3.2-Edge-CONUS-Residual | {sres['crps_cm']:.4f} | {sres['mae_cm']:.4f} | "
            f"{sres['coverage_80pct'] * 100:.1f}% | {heavy_res * 100:.1f}% |"
        ),
        "",
    ]
    (args.out_dir / "scientific_benchmark_conus_residual_c32.md").write_text(
        "\n".join(md), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
