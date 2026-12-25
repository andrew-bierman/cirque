#!/usr/bin/env python3
"""Benchmark Localized Climate-Cluster Conformal Calibration (LCMQR) on Global Holdouts."""

from __future__ import annotations

import json
import math
import sys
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
ELEV_EDGES_M: tuple[float, ...] = (1000.0, 2000.0)
SWE_EDGES_MM: tuple[float, ...] = (8.0, 20.0, 40.0, 65.0)
REGIONS: tuple[str, ...] = ("North America", "Europe", "Nordics", "Japan")
MIN_CELL_SAMPLES = 30

PROMOTE_GATES = {
    "v4_crps_lt": 3.3147,
    "v5_crps_lt": 3.1465,
    "v6_crps_lt": 3.1439,
    "cov_min": 0.78,
    "cov_max": 0.83,
}


def _q_offset(scores: np.ndarray, alpha: float) -> float:
    n = len(scores)
    if n == 0:
        return 0.0
    if not np.all(np.isfinite(scores)):
        raise ValueError(
            f"{int(np.sum(~np.isfinite(scores)))} non-finite conformity score(s) out of {n}; "
            "NaN predictions or observations cannot be calibrated"
        )
    level = min(1.0, max(0.0, math.ceil((n + 1) * (1.0 - alpha / 2.0)) / n))
    return round(float(np.quantile(scores, level, method="higher")), 4)


def _require_finite_bins(df: pd.DataFrame) -> None:
    """``np.digitize`` files NaN in the LAST bin, i.e. as a > 65 mm storm above 2000 m."""
    for col in ("elevation_m", "nwp_p90_swe_mm"):
        values = df[col].to_numpy(dtype=np.float64)
        bad = int(np.sum(~np.isfinite(values)))
        if bad:
            raise ValueError(
                f"{col} has {bad} non-finite value(s) out of {values.size}; they would be "
                "binned as the highest elevation band / heaviest SWE bin"
            )


def _elev_band(elev_m: np.ndarray) -> np.ndarray:
    return np.digitize(elev_m, ELEV_EDGES_M, right=False)


def _swe_bin(swe_mm: np.ndarray) -> np.ndarray:
    return np.digitize(swe_mm, SWE_EDGES_MM, right=False)


def fit_lcmqr_tables(
    df_val: pd.DataFrame,
    raw_val: np.ndarray,
    y_val: np.ndarray,
    *,
    min_samples: int = MIN_CELL_SAMPLES,
) -> dict[str, Any]:
    """Fit hierarchical localized conformal tables strictly on val (2023-24)."""
    if len(y_val) == 0:
        # An empty validation season used to yield all-zero "global" offsets, i.e. the raw
        # uncalibrated quantiles were scored and published as an LCMQR-calibrated variant.
        raise ValueError("LCMQR needs a non-empty validation set to fit conformal offsets")
    if len(df_val) != len(y_val) or len(raw_val) != len(y_val):
        raise ValueError(
            f"validation inputs are misaligned: frame={len(df_val)}, "
            f"quantiles={len(raw_val)}, observations={len(y_val)}"
        )
    _require_finite_bins(df_val)
    s_lo = raw_val[:, 0] - y_val
    s_hi = y_val - raw_val[:, 2]
    regions = df_val["macro_region"].astype(str).to_numpy()
    elev_b = _elev_band(df_val["elevation_m"].to_numpy(dtype=np.float64))
    swe_b = _swe_bin(df_val["nwp_p90_swe_mm"].to_numpy(dtype=np.float64))

    global_off = (_q_offset(s_lo, 0.20), _q_offset(s_hi, 0.20))

    by_region: dict[str, tuple[float, float]] = {}
    for r in np.unique(regions):
        m = regions == r
        if int(np.sum(m)) >= min_samples:
            by_region[str(r)] = (_q_offset(s_lo[m], 0.20), _q_offset(s_hi[m], 0.20))

    by_elev: dict[int, tuple[float, float]] = {}
    for eb in range(len(ELEV_EDGES_M) + 1):
        m = elev_b == eb
        if int(np.sum(m)) >= min_samples:
            by_elev[eb] = (_q_offset(s_lo[m], 0.20), _q_offset(s_hi[m], 0.20))

    by_region_elev: dict[tuple[str, int], tuple[float, float]] = {}
    for r in np.unique(regions):
        for eb in range(len(ELEV_EDGES_M) + 1):
            m = (regions == r) & (elev_b == eb)
            if int(np.sum(m)) >= min_samples:
                by_region_elev[(str(r), eb)] = (_q_offset(s_lo[m], 0.20), _q_offset(s_hi[m], 0.20))

    # SWE-stratified tables (heavy tail alpha=0.12 for top 2 SWE bins, matching Cirque-3.0).
    n_swe = len(SWE_EDGES_MM) + 1
    by_swe: dict[int, tuple[float, float]] = {}
    for sb in range(n_swe):
        alpha = 0.12 if sb >= n_swe - 2 else 0.20
        m = swe_b == sb
        if int(np.sum(m)) >= min_samples:
            by_swe[sb] = (_q_offset(s_lo[m], alpha), _q_offset(s_hi[m], alpha))
        else:
            by_swe[sb] = global_off

    by_region_swe: dict[tuple[str, int], tuple[float, float]] = {}
    for r in np.unique(regions):
        for sb in range(n_swe):
            alpha = 0.12 if sb >= n_swe - 2 else 0.20
            m = (regions == r) & (swe_b == sb)
            if int(np.sum(m)) >= min_samples:
                by_region_swe[(str(r), sb)] = (_q_offset(s_lo[m], alpha), _q_offset(s_hi[m], alpha))

    by_elev_swe: dict[tuple[int, int], tuple[float, float]] = {}
    for eb in range(len(ELEV_EDGES_M) + 1):
        for sb in range(n_swe):
            alpha = 0.12 if sb >= n_swe - 2 else 0.20
            m = (elev_b == eb) & (swe_b == sb)
            if int(np.sum(m)) >= min_samples:
                by_elev_swe[(eb, sb)] = (_q_offset(s_lo[m], alpha), _q_offset(s_hi[m], alpha))

    by_region_elev_swe: dict[tuple[str, int, int], tuple[float, float]] = {}
    for r in np.unique(regions):
        for eb in range(len(ELEV_EDGES_M) + 1):
            for sb in range(n_swe):
                alpha = 0.12 if sb >= n_swe - 2 else 0.20
                m = (regions == r) & (elev_b == eb) & (swe_b == sb)
                if int(np.sum(m)) >= min_samples:
                    by_region_elev_swe[(str(r), eb, sb)] = (
                        _q_offset(s_lo[m], alpha),
                        _q_offset(s_hi[m], alpha),
                    )

    return {
        "global": global_off,
        "by_region": by_region,
        "by_elev": by_elev,
        "by_region_elev": by_region_elev,
        "by_swe": by_swe,
        "by_region_swe": by_region_swe,
        "by_elev_swe": by_elev_swe,
        "by_region_elev_swe": by_region_elev_swe,
    }


def apply_lcmqr_variant(
    df: pd.DataFrame,
    raw_q: np.ndarray,
    tables: dict[str, Any],
    variant: str,
) -> np.ndarray:
    """Apply localized conformal offsets with hierarchical min-count fallback."""
    _require_finite_bins(df)
    regions = df["macro_region"].astype(str).to_numpy()
    elev_b = _elev_band(df["elevation_m"].to_numpy(dtype=np.float64))
    swe_b = _swe_bin(df["nwp_p90_swe_mm"].to_numpy(dtype=np.float64))

    n = len(df)
    lo_arr = np.empty(n, dtype=np.float64)
    hi_arr = np.empty(n, dtype=np.float64)
    g_off = tables["global"]

    for i in range(n):
        r = regions[i]
        eb = int(elev_b[i])
        sb = int(swe_b[i])
        if variant == "lcmqr_region_only":
            off = tables["by_region"].get(r, g_off)
        elif variant == "lcmqr_region_elev":
            off = (
                tables["by_region_elev"].get((r, eb))
                or tables["by_region"].get(r)
                or tables["by_elev"].get(eb)
                or g_off
            )
        elif variant == "lcmqr_region_swe":
            off = (
                tables["by_region_swe"].get((r, sb))
                or tables["by_region"].get(r)
                or tables["by_swe"].get(sb)
                or g_off
            )
        elif variant == "lcmqr_region_elev_swe":
            off = (
                tables["by_region_elev_swe"].get((r, eb, sb))
                or tables["by_region_swe"].get((r, sb))
                or tables["by_elev_swe"].get((eb, sb))
                or tables["by_swe"].get(sb)
                or g_off
            )
        else:
            raise ValueError(f"Unknown variant: {variant}")
        lo_arr[i], hi_arr[i] = off

    p10 = np.maximum(0.0, raw_q[:, 0] - lo_arr)
    p50 = np.maximum(p10, raw_q[:, 1])
    p90 = np.maximum(p50, raw_q[:, 2] + hi_arr)
    return np.column_stack([p10, p50, p90])


def _eval_dataset(
    df_holdout: pd.DataFrame,
    mlp_dict: dict[str, Any],
    tables: dict[str, Any],
    variants: tuple[str, ...],
) -> dict[str, Any]:
    if len(df_holdout) == 0:
        raise ValueError("holdout frame is empty (no season == 2025 rows); nothing to score")
    x = se.extract_14_feature_matrix(df_holdout)
    y = np.maximum(0.0, df_holdout["obs_snow_cm"].to_numpy(dtype=np.float64))
    raw_q = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=False)
    static_q = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)

    out: dict[str, Any] = {"overall": {}, "by_region": {r: {} for r in REGIONS}}
    for var in variants:
        if var == "baseline_static_mondrian":
            preds = static_q
        else:
            preds = apply_lcmqr_variant(df_holdout, raw_q, tables, var)
        out["overall"][var] = se.compute_skill_summary(y, preds)
        for reg in REGIONS:
            mask = (df_holdout["macro_region"] == reg).to_numpy()
            if np.any(mask):
                out["by_region"][reg][var] = se.compute_skill_summary(y[mask], preds[mask])
    return out


def _check_gate(res_by_ds: dict[str, dict[str, Any]], variant: str) -> bool:
    v4 = res_by_ds["v4"]["overall"][variant]
    v5 = res_by_ds["v5"]["overall"][variant]
    v6 = res_by_ds["v6"]["overall"][variant]
    cov_ok = all(
        PROMOTE_GATES["cov_min"] <= m["coverage_80pct"] <= PROMOTE_GATES["cov_max"]
        for m in (v4, v5, v6)
    )
    return (
        cov_ok
        and v4["crps_cm"] < PROMOTE_GATES["v4_crps_lt"]
        and v5["crps_cm"] < PROMOTE_GATES["v5_crps_lt"]
        and v6["crps_cm"] < PROMOTE_GATES["v6_crps_lt"]
    )


def _build_markdown(report: dict[str, Any]) -> str:
    lines: list[str] = [
        "# Localized Climate-Cluster Conformal Calibration (`LCMQR`) Global Benchmark",
        "",
        f"Generated: `{report['generated_at']}`",
        f"Verdict: **`{report['verdict']}`**",
        "",
        "## Overall `2024–25` Holdout Comparison (`v4`, `v5`, `v6`)",
        "",
        "| Variant | v4 CRPS | v4 Cov | v5 CRPS | v5 Cov | v6 CRPS | v6 Cov | Gate |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ]
    for var in report["variants"]:
        v4 = report["datasets"]["v4"]["overall"][var]
        v5 = report["datasets"]["v5"]["overall"][var]
        v6 = report["datasets"]["v6"]["overall"][var]
        gate = "PASS" if report["gate_results"][var] else "HOLD"
        lines.append(
            f"| `{var}` | {v4['crps_cm']:.4f} | {v4['coverage_80pct']:.2%} "
            f"| {v5['crps_cm']:.4f} | {v5['coverage_80pct']:.2%} "
            f"| {v6['crps_cm']:.4f} | {v6['coverage_80pct']:.2%} | `{gate}` |"
        )

    lines.extend(["", "## `v6` `2024–25` Holdout by Macro-Region", ""])
    lines.append("| Region | N | Variant | CRPS (cm) | MAE (cm) | 80% Cov |")
    lines.append("| --- | ---: | --- | ---: | ---: | ---: |")
    for reg in REGIONS:
        reg_dict = report["datasets"]["v6"]["by_region"].get(reg, {})
        for var in report["variants"]:
            if var not in reg_dict:
                continue
            m = reg_dict[var]
            lines.append(
                f"| {reg} | {m['n']} | `{var}` | {m['crps_cm']:.4f} "
                f"| {m['mae_cm']:.4f} | {m['coverage_80pct']:.2%} |"
            )

    lines.append("")
    return "\n".join(lines)


def main() -> None:
    overwrite = overwrite_requested()
    json_path = EXPERIMENTS_DIR / "scientific_benchmark_lcmqr_global.json"
    md_path = EXPERIMENTS_DIR / "scientific_benchmark_lcmqr_global.md"
    ensure_writable([json_path, md_path], overwrite=overwrite)
    model_path = CACHE_DIR / "cirque30/cirque-3.0-global.json"
    v4_path = CACHE_DIR / "arco_era5/global_mountain_arco_era5_v4.parquet"
    v5_path = CACHE_DIR / "arco_era5/global_mountain_arco_era5_v5.parquet"
    v6_path = CACHE_DIR / "cirque31/global_mountain_arco_era5_v6_10yr.parquet"
    require_inputs([model_path, v4_path, v5_path, v6_path])

    c30_global = json.loads(model_path.read_text(encoding="utf-8"))["mlp"]

    v4_df = pd.read_parquet(v4_path)
    v5_df = pd.read_parquet(v5_path)
    v6_df = pd.read_parquet(v6_path)

    # Fit strictly on val = 2023-24 (season == 2024) of v6_10yr.
    val_df = v6_df[v6_df["season"] == 2024].reset_index(drop=True)
    x_val = se.extract_14_feature_matrix(val_df)
    y_val = np.maximum(0.0, val_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    raw_val = se.evaluate_exported_mlp(x_val, c30_global, apply_conformal=False)
    tables = fit_lcmqr_tables(val_df, raw_val, y_val)

    variants = (
        "baseline_static_mondrian",
        "lcmqr_region_only",
        "lcmqr_region_elev",
        "lcmqr_region_swe",
        "lcmqr_region_elev_swe",
    )

    datasets = {
        "v4": _eval_dataset(
            v4_df[v4_df["season"] == 2025].reset_index(drop=True), c30_global, tables, variants
        ),
        "v5": _eval_dataset(
            v5_df[v5_df["season"] == 2025].reset_index(drop=True), c30_global, tables, variants
        ),
        "v6": _eval_dataset(
            v6_df[v6_df["season"] == 2025].reset_index(drop=True), c30_global, tables, variants
        ),
    }

    gate_results = {var: _check_gate(datasets, var) for var in variants}
    any_promote = any(gate_results[v] for v in variants if v != "baseline_static_mondrian")
    verdict = "PROMOTE" if any_promote else "HOLD"

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "val_season": 2024,
        "val_n": int(len(val_df)),
        "elev_edges_m": list(ELEV_EDGES_M),
        "swe_edges_mm": list(SWE_EDGES_MM),
        "min_cell_samples": MIN_CELL_SAMPLES,
        "promote_gates": PROMOTE_GATES,
        "variants": list(variants),
        "gate_results": gate_results,
        "verdict": verdict,
        "datasets": datasets,
    }

    write_record(json_path, report, overwrite=overwrite)
    write_record(md_path, _build_markdown(report), overwrite=overwrite)
    print(f"Wrote {json_path} and {md_path} (verdict={verdict})")


if __name__ == "__main__":
    main()
