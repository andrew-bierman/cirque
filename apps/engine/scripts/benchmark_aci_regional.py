#!/usr/bin/env python3
"""Benchmark Online Adaptive Conformal Inference (ACI) Regional Recalibration."""

from __future__ import annotations

import json
import sys
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "apps/engine/src"))

from cirque_engine.eval.records import (  # noqa: E402
    ensure_writable,
    overwrite_requested,
    require_inputs,
    write_record,
)
from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE_DIR = Path.home() / ".cache/cirque"
EXPERIMENTS_DIR = REPO_ROOT / "apps/engine/experiments"
GAMMA_GRID: tuple[float, ...] = (0.02, 0.05, 0.10)
TARGET_ALPHA = 0.20
ROLLING_SCORE_WINDOW = 200
MIN_WARMUP_SCORES = 20


def _rolling_stability_stats(y: np.ndarray, preds: np.ndarray) -> dict[str, float | int]:
    """Compute rolling 80% coverage stability statistics along a chronological stream."""
    n = len(y)
    if n == 0:
        return {
            "rolling_cov_window": 0,
            "rolling_cov_std": 0.0,
            "rolling_cov_mad": 0.0,
            "rolling_cov_min": 0.0,
            "rolling_cov_max": 0.0,
        }
    win = min(50, max(15, n // 4)) if n >= 15 else n
    covered = ((y >= preds[:, 0] - 1e-9) & (y <= preds[:, 2] + 1e-9)).astype(np.float64)
    if n <= win:
        cov = float(np.mean(covered))
        return {
            "rolling_cov_window": int(win),
            "rolling_cov_std": 0.0,
            "rolling_cov_mad": round(abs(cov - 0.80), 4),
            "rolling_cov_min": round(cov, 4),
            "rolling_cov_max": round(cov, 4),
        }
    cumsum = np.concatenate([[0.0], np.cumsum(covered)])
    roll = (cumsum[win:] - cumsum[:-win]) / float(win)
    return {
        "rolling_cov_window": int(win),
        "rolling_cov_std": round(float(np.std(roll)), 4),
        "rolling_cov_mad": round(float(np.mean(np.abs(roll - 0.80))), 4),
        "rolling_cov_min": round(float(np.min(roll)), 4),
        "rolling_cov_max": round(float(np.max(roll)), 4),
    }


def _evaluate_stream(y: np.ndarray, preds: np.ndarray) -> dict[str, Any]:
    """Compute standard skill summary plus rolling coverage stability."""
    summary: dict[str, Any] = se.compute_skill_summary(y, preds)
    summary.update(_rolling_stability_stats(y, preds))
    return summary


def run_aci_region_stream(
    dates: np.ndarray,
    raw_q: np.ndarray,
    static_q: np.ndarray,
    y: np.ndarray,
    *,
    gamma: float,
    asymmetric: bool,
    alpha_target: float = TARGET_ALPHA,
    score_window: int = ROLLING_SCORE_WINDOW,
    min_warmup: int = MIN_WARMUP_SCORES,
) -> tuple[np.ndarray, float]:
    """Run zero-leakage per-date ACI over a chronologically sorted regional stream."""
    n = len(y)
    if not (len(dates) == len(raw_q) == len(static_q) == n):
        raise ValueError("dates, raw_q, static_q, and y must have equal length")
    if n > 1 and np.any(dates[1:] < dates[:-1]):
        raise ValueError(
            "ACI stream must be sorted chronologically by date; unsorted input would let "
            "later observations calibrate earlier predictions"
        )
    preds = np.empty_like(raw_q)
    alpha_t = alpha_target
    lo_buf: deque[float] = deque(maxlen=score_window)
    hi_buf: deque[float] = deque(maxlen=score_window)
    sym_buf: deque[float] = deque(maxlen=score_window)

    # Group contiguous indices by date (stream is already sorted chronologically).
    unique_dates, start_idx = np.unique(dates, return_index=True)
    order = np.argsort(start_idx)
    starts = start_idx[order]
    ends = np.append(starts[1:], n)

    for s_idx, e_idx in zip(starts, ends, strict=True):
        if len(sym_buf) < min_warmup:
            batch_pred = static_q[s_idx:e_idx].copy()
        elif asymmetric:
            q_lvl = float(np.clip(1.0 - alpha_t / 2.0, 0.0, 1.0))
            lo_off = float(np.quantile(np.asarray(lo_buf, dtype=np.float64), q_lvl))
            hi_off = float(np.quantile(np.asarray(hi_buf, dtype=np.float64), q_lvl))
            p10 = np.maximum(0.0, raw_q[s_idx:e_idx, 0] - lo_off)
            p50 = np.maximum(p10, raw_q[s_idx:e_idx, 1])
            p90 = np.maximum(p50, raw_q[s_idx:e_idx, 2] + hi_off)
            batch_pred = np.column_stack([p10, p50, p90])
        else:
            q_lvl = float(np.clip(1.0 - alpha_t, 0.0, 1.0))
            off = float(np.quantile(np.asarray(sym_buf, dtype=np.float64), q_lvl))
            p10 = np.maximum(0.0, raw_q[s_idx:e_idx, 0] - off)
            p50 = np.maximum(p10, raw_q[s_idx:e_idx, 1])
            p90 = np.maximum(p50, raw_q[s_idx:e_idx, 2] + off)
            batch_pred = np.column_stack([p10, p50, p90])

        preds[s_idx:e_idx] = batch_pred

        # Observe outcomes after predicting this date and update alpha_t + score buffers.
        y_day = y[s_idx:e_idx]
        err_day = float(
            np.mean((y_day < batch_pred[:, 0] - 1e-9) | (y_day > batch_pred[:, 2] + 1e-9))
        )
        alpha_t = float(np.clip(alpha_t + gamma * (alpha_target - err_day), 0.01, 0.95))

        s_lo = raw_q[s_idx:e_idx, 0] - y_day
        s_hi = y_day - raw_q[s_idx:e_idx, 2]
        s_sym = np.maximum(s_lo, s_hi)
        lo_buf.extend(s_lo.tolist())
        hi_buf.extend(s_hi.tolist())
        sym_buf.extend(s_sym.tolist())

    return preds, round(alpha_t, 4)


def _sort_chronological(df: pd.DataFrame) -> pd.DataFrame:
    sort_cols = ["date", "station_id"] if "station_id" in df.columns else ["date"]
    return df.sort_values(sort_cols, kind="mergesort").reset_index(drop=True)


def _benchmark_domain(
    df: pd.DataFrame,
    mlp_dict: dict[str, Any],
    region_col: str | None,
    region_names: list[str],
) -> dict[str, Any]:
    """Run static Mondrian vs symmetric/asymmetric ACI across gamma sweep."""
    df_sorted = _sort_chronological(df)
    x_all = se.extract_14_feature_matrix(df_sorted)
    y_all = np.maximum(0.0, df_sorted["obs_snow_cm"].to_numpy(dtype=np.float64))
    raw_all = se.evaluate_exported_mlp(x_all, mlp_dict, apply_conformal=False)
    static_all = se.evaluate_exported_mlp(x_all, mlp_dict, apply_conformal=True)
    dates_all = df_sorted["date"].astype(str).to_numpy()

    methods: list[tuple[str, bool, float | None]] = [("static_mondrian", False, None)]
    for asym_label, is_asym in (("sym", False), ("asym", True)):
        for g in GAMMA_GRID:
            methods.append((f"aci_{asym_label}_g{g:.2f}", is_asym, g))

    results: dict[str, Any] = {"overall": {}, "by_region": {r: {} for r in region_names}}

    for method_name, is_asym, gamma in methods:
        if gamma is None:
            preds_all = static_all
            final_alphas: dict[str, float] = {}
        else:
            preds_all = np.empty_like(raw_all)
            final_alphas = {}
            if region_col is None:
                preds_all, a_end = run_aci_region_stream(
                    dates_all, raw_all, static_all, y_all, gamma=gamma, asymmetric=is_asym
                )
                final_alphas[region_names[0]] = a_end
            else:
                for reg in region_names:
                    mask = (df_sorted[region_col] == reg).to_numpy()
                    if not np.any(mask):
                        continue
                    reg_preds, a_end = run_aci_region_stream(
                        dates_all[mask],
                        raw_all[mask],
                        static_all[mask],
                        y_all[mask],
                        gamma=gamma,
                        asymmetric=is_asym,
                    )
                    preds_all[mask] = reg_preds
                    final_alphas[reg] = a_end

        overall_metrics = _evaluate_stream(y_all, preds_all)
        if final_alphas:
            overall_metrics["final_alpha_by_region"] = final_alphas
        results["overall"][method_name] = overall_metrics

        for reg in region_names:
            if region_col is None:
                reg_metrics = dict(overall_metrics)
            else:
                mask = (df_sorted[region_col] == reg).to_numpy()
                if not np.any(mask):
                    continue
                reg_metrics = _evaluate_stream(y_all[mask], preds_all[mask])
                if reg in final_alphas:
                    reg_metrics["final_alpha"] = final_alphas[reg]
            results["by_region"][reg][method_name] = reg_metrics

    return results


def _build_markdown(report: dict[str, Any]) -> str:
    def _n(domain: str) -> int:
        return int(next(iter(report[domain]["overall"].values()))["n"])

    lines: list[str] = [
        "# Online Adaptive Conformal Inference (ACI) Regional Benchmark",
        "",
        f"Generated: `{report['generated_at']}`",
        "",
        f"## CONUS `2025–26` Unseen Holdout (`US`, `n={_n('conus_2025_26'):,}`)",
        "",
        "| Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std | Roll Cov MAD |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for m, v in report["conus_2025_26"]["overall"].items():
        lines.append(
            f"| `{m}` | {v['crps_cm']:.4f} | {v['mae_cm']:.4f} | {v['coverage_80pct']:.2%} "
            f"| {v['rolling_cov_std']:.4f} | {v['rolling_cov_mad']:.4f} |"
        )

    lines.extend(
        [
            "",
            f"## Global `2024–25` Holdout (`v6_10yr`, `n={_n('global_2024_25'):,}`)",
            "",
            "| Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std | Roll Cov MAD |",
            "| --- | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for m, v in report["global_2024_25"]["overall"].items():
        lines.append(
            f"| `{m}` | {v['crps_cm']:.4f} | {v['mae_cm']:.4f} | {v['coverage_80pct']:.2%} "
            f"| {v['rolling_cov_std']:.4f} | {v['rolling_cov_mad']:.4f} |"
        )

    lines.extend(
        [
            "",
            "### Global Per-Macro-Region Breakdown "
            "(`static_mondrian` vs `aci_asym_g0.05` & `aci_sym_g0.05`)",
            "",
        ]
    )
    lines.append("| Region | N | Method | CRPS (cm) | MAE (cm) | 80% Cov | Roll Cov Std |")
    lines.append("| --- | ---: | --- | ---: | ---: | ---: | ---: |")
    for reg, reg_dict in report["global_2024_25"]["by_region"].items():
        for m in ("static_mondrian", "aci_sym_g0.05", "aci_asym_g0.05"):
            if m not in reg_dict:
                continue
            v = reg_dict[m]
            lines.append(
                f"| {reg} | {v['n']} | `{m}` | {v['crps_cm']:.4f} | {v['mae_cm']:.4f} "
                f"| {v['coverage_80pct']:.2%} | {v['rolling_cov_std']:.4f} |"
            )

    lines.append("")
    return "\n".join(lines)


def main() -> None:
    overwrite = overwrite_requested()
    json_path = EXPERIMENTS_DIR / "scientific_benchmark_aci_regional.json"
    md_path = EXPERIMENTS_DIR / "scientific_benchmark_aci_regional.md"
    ensure_writable([json_path, md_path], overwrite=overwrite)
    conus_parquet = CACHE_DIR / "cirque2/snotel_hrrr_3km_2026_backfill.parquet"
    global_parquet = CACHE_DIR / "cirque31/global_mountain_arco_era5_v6_10yr.parquet"
    conus_model = CACHE_DIR / "cirque30/cirque-3.0-conus.json"
    global_model = CACHE_DIR / "cirque30/cirque-3.0-global.json"
    require_inputs([conus_parquet, global_parquet, conus_model, global_model])

    conus_df = pd.read_parquet(conus_parquet)
    global_df = pd.read_parquet(global_parquet)
    global_holdout = global_df[global_df["season"] == 2025].reset_index(drop=True)

    c30_conus = json.loads(conus_model.read_text(encoding="utf-8"))["mlp"]
    c30_global = json.loads(global_model.read_text(encoding="utf-8"))["mlp"]

    conus_res = _benchmark_domain(conus_df, c30_conus, region_col=None, region_names=["US"])
    global_res = _benchmark_domain(
        global_holdout,
        c30_global,
        region_col="macro_region",
        region_names=["North America", "Europe", "Nordics", "Japan"],
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "config": {
            "target_alpha": TARGET_ALPHA,
            "gamma_grid": list(GAMMA_GRID),
            "rolling_score_window": ROLLING_SCORE_WINDOW,
            "min_warmup_scores": MIN_WARMUP_SCORES,
        },
        "conus_2025_26": conus_res,
        "global_2024_25": global_res,
    }

    write_record(json_path, report, overwrite=overwrite)
    write_record(md_path, _build_markdown(report), overwrite=overwrite)
    print(f"Wrote {json_path} and {md_path}")


if __name__ == "__main__":
    main()
