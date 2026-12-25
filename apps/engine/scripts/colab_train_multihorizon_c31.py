#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CB+LGBM+XGB multi-horizon (24h/48h/72h) teacher -> distilled MLP."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# Colab bootstrap: inputs + sibling scripts are uploaded next to this file (historically "/").
# Set CIRQUE_COLAB_WORKDIR to run from any other directory holding them.
if os.environ.get("CIRQUE_COLAB_WORKDIR"):
    os.chdir(os.environ["CIRQUE_COLAB_WORKDIR"])
elif Path("/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/")

import numpy as np
import pandas as pd

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_conus(df: pd.DataFrame, mlp: dict[str, Any]) -> dict[str, Any]:
    x = se.extract_14_feature_matrix(df)
    y = c30._nonneg_finite_target(df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp, apply_conformal=True)
    summary = se.compute_skill_summary(y, preds)
    heavy_cov, heavy_n = c30._interval_coverage(y, preds, y >= 30.0)
    summary["heavy_30cm_coverage"] = round(heavy_cov, 4)
    summary["heavy_30cm_n"] = heavy_n
    return summary


def _fit_quantile_bin_mondrian(
    cal_preds: np.ndarray,
    y_cal: np.ndarray,
    cal_cond: np.ndarray,
    *,
    feature_index: int = 2,
    alpha: float = 0.20,
    heavy_alpha: float = 0.12,
) -> dict[str, Any]:
    """Fit 5-bin (quintile-edge) asymmetric Mondrian offsets; top bin uses ``heavy_alpha``.

    Quintile edges collapse when the conditioning feature is tie-heavy (e.g. many zero-SWE
    rows), leaving bins with no calibration rows. Those bins inherit the pooled offset for
    their alpha instead of crashing ``np.quantile`` / silently exporting a 0 cm (NaN) offset.
    """
    preds = np.asarray(cal_preds, dtype=np.float64)
    y = np.asarray(y_cal, dtype=np.float64)
    cond = np.asarray(cal_cond, dtype=np.float64)
    if preds.ndim != 2 or preds.shape[1] != 3 or len(preds) != len(y) or len(y) != len(cond):
        raise ValueError(
            f"Calibration shape mismatch: preds={preds.shape}, y={y.shape}, cond={cond.shape}"
        )
    if len(y) == 0:
        raise ValueError("Cannot fit Mondrian conformal offsets on an empty calibration set")
    if not (np.all(np.isfinite(preds)) and np.all(np.isfinite(y)) and np.all(np.isfinite(cond))):
        raise ValueError("Calibration predictions, targets, and conditioning must be finite")

    s_lo = preds[:, 0] - y
    s_hi = y - preds[:, 2]

    def _offsets(mask: np.ndarray, alpha_b: float) -> tuple[float, float]:
        level = 1.0 - alpha_b / 2.0
        q_lo = float(np.quantile(s_lo[mask], level))
        q_hi = float(np.quantile(s_hi[mask], level))
        return round(max(0.0, q_lo), 4), round(max(0.0, q_hi), 4)

    edges = np.quantile(cond, [0.2, 0.4, 0.6, 0.8]).tolist()
    everything = np.ones(len(y), dtype=bool)
    lower_offs: list[float] = []
    upper_offs: list[float] = []
    counts: list[int] = []
    for b in range(5):
        lo_e = -float("inf") if b == 0 else edges[b - 1]
        hi_e = float("inf") if b == 4 else edges[b]
        mask = (cond >= lo_e) & (cond < hi_e)
        n_b = int(np.sum(mask))
        counts.append(n_b)
        lo_off, hi_off = _offsets(mask if n_b > 0 else everything, heavy_alpha if b == 4 else alpha)
        lower_offs.append(lo_off)
        upper_offs.append(hi_off)

    return {
        "featureIndex": feature_index,
        "binEdges": [round(float(e), 4) for e in edges],
        "lowerOffsetsCm": lower_offs,
        "upperOffsetsCm": upper_offs,
        "binCounts": counts,
        "alpha": alpha,
    }


def main() -> None:
    c30._require_inputs(
        "snotel_hrrr_3km_v3.parquet",
        "snotel_hrrr_3km_2026_backfill.parquet",
        "cirque-3.0-conus.json",
    )
    c30._teacher_libs()
    base_30 = json.loads(Path("cirque-3.0-conus.json").read_text(encoding="utf-8"))
    c30._validate_edge_model(base_30)

    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_24 = df_26.reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)
    c30._require_rows(
        train=len(tr_df), cal=len(cal_df), holdout_24h=len(ev_24), holdout_mh=len(ev_mh)
    )

    print(
        f"Multi-horizon CONUS: train={len(tr_df):,}, cal={len(cal_df):,}, "
        f"holdout_24h={len(ev_24):,}, holdout_mh={len(ev_mh):,}",
        flush=True,
    )

    x_tr_18 = c30._extract_18_conus_features(tr_df)
    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = c30._nonneg_finite_target(tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_df["station_id"].astype(str).to_numpy()

    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = c30._nonneg_finite_target(cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    oof = c30._oof_3family_teacher(x_tr_18, y_tr, g_tr, seed=42)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(
            x_tr_14, y_tr, oof, x_cal_14, y_cal, seed=seed
        )
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError(
            "Every distillation seed diverged (no finite calibration pinball loss); "
            "refusing to export an untrained MLP."
        )
    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    best_mlp["mondrianConformal"] = _fit_quantile_bin_mondrian(
        cal_preds, y_cal, x_cal_14[:, 2], feature_index=2, alpha=0.20, heavy_alpha=0.12
    )

    model_mh = copy.deepcopy(base_30)
    model_mh["version"] = "cirque-3.1-conus-mh"
    model_mh["mlp"] = best_mlp
    c30._save_edge_model("cirque-3.1-conus-mh.json", model_mh)

    s24_30 = _eval_conus(ev_24, base_30["mlp"])
    s24_mh = _eval_conus(ev_24, model_mh["mlp"])
    smh_30 = _eval_conus(ev_mh, base_30["mlp"])
    smh_mh = _eval_conus(ev_mh, model_mh["mlp"])

    by_h: dict[str, Any] = {}
    for h_val, grp in ev_mh.groupby("horizon_hours"):
        by_h[f"{int(h_val)}h"] = {
            "n": int(len(grp)),
            "cirque_3_0_conus": _eval_conus(grp, base_30["mlp"]),
            "cirque_3_1_conus_mh": _eval_conus(grp, model_mh["mlp"]),
        }

    promote = (
        s24_mh["crps_cm"] < s24_30["crps_cm"]
        and 0.78 <= s24_mh["coverage_80pct"] <= 0.83
        and s24_mh["heavy_30cm_coverage"] >= 0.40
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.1-conus-mh.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "holdout_24h": {"cirque_3_0_conus": s24_30, "cirque_3_1_conus_mh": s24_mh},
        "holdout_mh": {"cirque_3_0_conus": smh_30, "cirque_3_1_conus_mh": smh_mh},
        "by_horizon": by_h,
    }
    report_path = c30._write_json_atomic(
        "scientific_benchmark_conus_mh_c31.json", report, indent=2, nan_to_null=True
    )
    print(report_path.read_text(encoding="utf-8"), flush=True)


if __name__ == "__main__":
    main()
