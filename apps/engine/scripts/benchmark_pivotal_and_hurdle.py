#!/usr/bin/env python3
"""Benchmark Pivotal-Score Mondrian CQR and Zero-Inflated Hurdle Calibration."""

from __future__ import annotations

import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "apps/engine/src"))

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE_DIR = Path.home() / ".cache/cirque"


def _fit_pivotal_mondrian(
    cal_x: np.ndarray,
    cal_y: np.ndarray,
    raw_cal_preds: np.ndarray,
    eps: float = 0.5,
) -> dict[str, Any]:
    cond = cal_x[:, 2]
    edges = np.quantile(cond, [0.2, 0.4, 0.6, 0.8]).tolist()
    s_lo_bins: list[float] = []
    s_hi_bins: list[float] = []
    w_lo = np.maximum(eps, raw_cal_preds[:, 1] - raw_cal_preds[:, 0])
    w_hi = np.maximum(eps, raw_cal_preds[:, 2] - raw_cal_preds[:, 1])

    for b in range(5):
        lo_e = -float("inf") if b == 0 else edges[b - 1]
        hi_e = float("inf") if b == 4 else edges[b]
        mask = (cond >= lo_e) & (cond < hi_e)
        alpha_b = 0.12 if b == 4 else 0.20
        q_level = 1.0 - alpha_b / 2.0
        s_lo = (raw_cal_preds[mask, 0] - cal_y[mask]) / w_lo[mask]
        s_hi = (cal_y[mask] - raw_cal_preds[mask, 2]) / w_hi[mask]
        s_lo_bins.append(round(max(0.0, float(np.quantile(s_lo, q_level))), 4))
        s_hi_bins.append(round(max(0.0, float(np.quantile(s_hi, q_level))), 4))

    return {"edges": edges, "s_lo": s_lo_bins, "s_hi": s_hi_bins, "eps": eps}


def _apply_pivotal_mondrian(
    x: np.ndarray,
    raw_preds: np.ndarray,
    params: dict[str, Any],
) -> np.ndarray:
    edges = params["edges"]
    s_lo = params["s_lo"]
    s_hi = params["s_hi"]
    eps = params["eps"]
    cond = x[:, 2]
    w_lo = np.maximum(eps, raw_preds[:, 1] - raw_preds[:, 0])
    w_hi = np.maximum(eps, raw_preds[:, 2] - raw_preds[:, 1])
    out = raw_preds.copy()
    for i in range(len(x)):
        b = 0
        for edge in edges:
            if cond[i] >= edge:
                b += 1
            else:
                break
        out[i, 0] = max(0.0, raw_preds[i, 0] - s_lo[b] * w_lo[i])
        out[i, 2] = max(out[i, 1], raw_preds[i, 2] + s_hi[b] * w_hi[i])
    return out


def _eval_with_group_std(
    df: pd.DataFrame,
    y: np.ndarray,
    preds: np.ndarray,
    group_col: str,
) -> dict[str, Any]:
    summary = se.compute_skill_summary(y, preds)
    heavy = y >= 30.0
    summary["heavy_30cm_coverage"] = (
        round(float(np.mean((y[heavy] >= preds[heavy, 0]) & (y[heavy] <= preds[heavy, 2]))), 4)
        if int(np.sum(heavy)) > 0
        else 0.0
    )
    group_covs: list[float] = []
    for _, grp in df.groupby(group_col):
        if len(grp) < 30:
            continue
        idx = grp.index.to_numpy()
        cov = float(np.mean((y[idx] >= preds[idx, 0]) & (y[idx] <= preds[idx, 2])))
        group_covs.append(cov)
    summary["group_cov_std"] = round(float(np.std(group_covs)), 4) if group_covs else 0.0
    return summary


def _apply_trace_clamp(x: np.ndarray, preds: np.ndarray) -> np.ndarray:
    out = preds.copy()
    mask = (x[:, 1] < 3.0) | (out[:, 0] < 1.5)
    out[mask, 0] = 0.0
    return out


def main() -> None:
    conus_v3 = pd.read_parquet(CACHE_DIR / "phase6/snotel_hrrr_3km_v3.parquet")
    conus_26 = pd.read_parquet(CACHE_DIR / "cirque2/snotel_hrrr_3km_2026_backfill.parquet")
    global_v5 = pd.read_parquet(CACHE_DIR / "arco_era5/global_mountain_arco_era5_v5.parquet")

    c30_conus = json.loads((CACHE_DIR / "cirque30/cirque-3.0-conus.json").read_text())["mlp"]
    c30_global = json.loads((CACHE_DIR / "cirque30/cirque-3.0-global.json").read_text())["mlp"]

    # 1. CONUS Pivotal CQR vs Additive Mondrian
    cal_c = conus_v3[conus_v3["season"] == 2025].reset_index(drop=True)
    ev_c = conus_26.reset_index(drop=True)
    xc_cal = se.extract_14_feature_matrix(cal_c)
    yc_cal = np.maximum(0.0, cal_c["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_ev = se.extract_14_feature_matrix(ev_c)
    yc_ev = np.maximum(0.0, ev_c["obs_snow_cm"].to_numpy(dtype=np.float64))

    raw_c_cal = se.evaluate_exported_mlp(xc_cal, c30_conus, apply_conformal=False)
    raw_c_ev = se.evaluate_exported_mlp(xc_ev, c30_conus, apply_conformal=False)
    add_c_ev = se.evaluate_exported_mlp(xc_ev, c30_conus, apply_conformal=True)
    piv_c_params = _fit_pivotal_mondrian(xc_cal, yc_cal, raw_c_cal)
    piv_c_ev = _apply_pivotal_mondrian(xc_ev, raw_c_ev, piv_c_params)

    # 2. Global Pivotal CQR vs Additive Mondrian
    cal_g = global_v5[global_v5["season"] == 2024].reset_index(drop=True)
    ev_g = global_v5[global_v5["season"] == 2025].reset_index(drop=True)
    xg_cal = se.extract_14_feature_matrix(cal_g)
    yg_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    xg_ev = se.extract_14_feature_matrix(ev_g)
    yg_ev = np.maximum(0.0, ev_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    raw_g_cal = se.evaluate_exported_mlp(xg_cal, c30_global, apply_conformal=False)
    raw_g_ev = se.evaluate_exported_mlp(xg_ev, c30_global, apply_conformal=False)
    add_g_ev = se.evaluate_exported_mlp(xg_ev, c30_global, apply_conformal=True)
    piv_g_params = _fit_pivotal_mondrian(xg_cal, yg_cal, raw_g_cal)
    piv_g_ev = _apply_pivotal_mondrian(xg_ev, raw_g_ev, piv_g_params)

    # 3. Zero-Inflated Hurdle & Trace Clamp on CONUS 2025-26 (zero-obs vs storm slices)
    tr_c = conus_v3[conus_v3["season"] <= 2024].reset_index(drop=True)
    xc_tr = se.extract_14_feature_matrix(tr_c)
    yc_tr = np.maximum(0.0, tr_c["obs_snow_cm"].to_numpy(dtype=np.float64))
    hurdle = lgb.LGBMClassifier(
        n_estimators=200,
        learning_rate=0.05,
        num_leaves=31,
        random_state=42,
        n_jobs=3,
        verbose=-1,
    )
    hurdle.fit(xc_tr, (yc_tr >= 0.5).astype(int))
    p_snow = hurdle.predict_proba(xc_ev)[:, 1]

    trace_c_ev = _apply_trace_clamp(xc_ev, add_c_ev)
    hurdle_c_ev = add_c_ev.copy()
    hurdle_c_ev[p_snow < 0.65, 0] = 0.0

    zero_mask = yc_ev == 0.0
    storm_mask = yc_ev >= 0.5
    zero_eval = {
        "n_zero": int(np.sum(zero_mask)),
        "n_storm": int(np.sum(storm_mask)),
        "baseline_zero_cov": (
            round(float(np.mean(yc_ev[zero_mask] >= add_c_ev[zero_mask, 0])), 4)
            if int(np.sum(zero_mask)) > 0
            else None
        ),
        "trace_clamp_zero_cov": (
            round(float(np.mean(yc_ev[zero_mask] >= trace_c_ev[zero_mask, 0])), 4)
            if int(np.sum(zero_mask)) > 0
            else None
        ),
        "hurdle_p065_zero_cov": (
            round(float(np.mean(yc_ev[zero_mask] >= hurdle_c_ev[zero_mask, 0])), 4)
            if int(np.sum(zero_mask)) > 0
            else None
        ),
        "baseline_overall": se.compute_skill_summary(yc_ev, add_c_ev),
        "trace_clamp_overall": se.compute_skill_summary(yc_ev, trace_c_ev),
        "hurdle_p065_overall": se.compute_skill_summary(yc_ev, hurdle_c_ev),
    }

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "conus_pivotal_vs_additive": {
            "additive": _eval_with_group_std(ev_c, yc_ev, add_c_ev, "state"),
            "pivotal": _eval_with_group_std(ev_c, yc_ev, piv_c_ev, "state"),
        },
        "global_pivotal_vs_additive": {
            "additive": _eval_with_group_std(ev_g, yg_ev, add_g_ev, "macro_region"),
            "pivotal": _eval_with_group_std(ev_g, yg_ev, piv_g_ev, "macro_region"),
        },
        "zero_inflated_hurdle": zero_eval,
    }

    out_dir = REPO_ROOT / "apps/engine/experiments"
    (out_dir / "scientific_benchmark_pivotal_hurdle.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )

    c_add = report["conus_pivotal_vs_additive"]["additive"]
    c_piv = report["conus_pivotal_vs_additive"]["pivotal"]
    g_add = report["global_pivotal_vs_additive"]["additive"]
    g_piv = report["global_pivotal_vs_additive"]["pivotal"]

    zero_str = (
        f"Baseline `{zero_eval['baseline_zero_cov'] * 100:.2f}%` -> "
        f"Trace Clamp (`PR #269`) `{zero_eval['trace_clamp_zero_cov'] * 100:.2f}%` -> "
        f"Hurdle (`p_snow < 0.65`) `{zero_eval['hurdle_p065_zero_cov'] * 100:.2f}%`"
        if zero_eval["n_zero"] > 0
        else (
            "N/A (offline backfill parquet is storm-only; "
            "live all-weather D1 monitors dry/zero windows)"
        )
    )
    md_lines = [
        "# Pivotal-Score Mondrian CQR & Zero-Inflated Hurdle Benchmark",
        "",
        "## 1. Pivotal-Score (Spread-Normalized) vs Additive Mondrian Conformal",
        "",
        "| Domain | Method | CRPS (cm) | 80% Cov | Heavy (`>=30cm`) Cov | Group Cov Std |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
        (
            f"| CONUS `2025-26` (n={len(ev_c):,}) | Additive Mondrian (`Cirque-3.0`) | "
            f"{c_add['crps_cm']:.4f} | {c_add['coverage_80pct'] * 100:.2f}% | "
            f"{c_add['heavy_30cm_coverage'] * 100:.2f}% | {c_add['group_cov_std']:.4f} |"
        ),
        (
            f"| CONUS `2025-26` (n={len(ev_c):,}) | Pivotal-Score Mondrian | "
            f"{c_piv['crps_cm']:.4f} | {c_piv['coverage_80pct'] * 100:.2f}% | "
            f"{c_piv['heavy_30cm_coverage'] * 100:.2f}% | {c_piv['group_cov_std']:.4f} |"
        ),
        (
            f"| Global `v5` `2024-25` (n={len(ev_g):,}) | Additive Mondrian (`Cirque-3.0`) | "
            f"{g_add['crps_cm']:.4f} | {g_add['coverage_80pct'] * 100:.2f}% | "
            f"{g_add['heavy_30cm_coverage'] * 100:.2f}% | {g_add['group_cov_std']:.4f} |"
        ),
        (
            f"| Global `v5` `2024-25` (n={len(ev_g):,}) | Pivotal-Score Mondrian | "
            f"{g_piv['crps_cm']:.4f} | {g_piv['coverage_80pct'] * 100:.2f}% | "
            f"{g_piv['heavy_30cm_coverage'] * 100:.2f}% | {g_piv['group_cov_std']:.4f} |"
        ),
        "",
        "## 2. Zero-Inflated Hurdle & Trace `p10 = 0` Clamp (CONUS `2025-26`)",
        "",
        (
            f"- **Zero-snow slice (`obs == 0.0`, n={zero_eval['n_zero']:,})**: {zero_str}"
        ),
        (
            f"- **Overall CRPS**: Baseline `{zero_eval['baseline_overall']['crps_cm']:.4f} cm` | "
            f"Trace Clamp `{zero_eval['trace_clamp_overall']['crps_cm']:.4f} cm` | "
            f"Hurdle `{zero_eval['hurdle_p065_overall']['crps_cm']:.4f} cm`"
        ),
        "",
    ]
    (out_dir / "scientific_benchmark_pivotal_hurdle.md").write_text(
        "\n".join(md_lines), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
