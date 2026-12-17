#!/usr/bin/env python3
"""Benchmark 2D Regime Mondrian Conformal (SWE x Wet-Bulb Temp) on CONUS Holdouts."""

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

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.physics.elevation import wet_bulb_temp_c  # noqa: E402

CACHE_DIR = Path.home() / ".cache/cirque"
SWE_BIN_EDGES: list[float] = [8.0, 20.0, 40.0, 65.0]
WET_BULB_EDGES_C: list[float] = [-4.0, -1.5]
LIVE_C30_CRPS_2026_CM = 2.6967


def _compute_wet_bulb(df: pd.DataFrame) -> np.ndarray:
    """Compute Stull (2011) wet-bulb temperature (°C) for each row."""
    return np.array(
        [
            wet_bulb_temp_c(float(t), float(r))
            for t, r in zip(df["temp_c"], df["rh_pct"], strict=True)
        ],
        dtype=np.float64,
    )


def _quantile_offset(scores: np.ndarray, alpha: float) -> float:
    n = len(scores)
    if n == 0:
        return 0.0
    level = min(1.0, max(0.0, math.ceil((n + 1) * (1.0 - alpha / 2.0)) / n))
    return round(float(np.quantile(scores, level, method="higher")), 4)


def fit_1d_mondrian_conformal(
    q_preds: np.ndarray,
    obs: np.ndarray,
    swe_vals: np.ndarray,
    swe_edges: list[float],
    *,
    alpha_base: float = 0.20,
    alpha_heavy: float = 0.12,
    heavy_tail_bins: int = 2,
) -> dict[str, Any]:
    """Fit 1D SWE Mondrian conformal offsets matching Cirque-3.0-Edge-CONUS layout."""
    base = se.fit_mondrian_conformal(
        q_preds,
        obs,
        swe_vals,
        bin_edges=swe_edges,
        feature_index=2,
        alpha=alpha_base,
    )
    if heavy_tail_bins > 0 and alpha_heavy != alpha_base:
        heavy = se.fit_mondrian_conformal(
            q_preds,
            obs,
            swe_vals,
            bin_edges=swe_edges,
            feature_index=2,
            alpha=alpha_heavy,
        )
        base["lowerOffsetsCm"][-heavy_tail_bins:] = heavy["lowerOffsetsCm"][-heavy_tail_bins:]
        base["upperOffsetsCm"][-heavy_tail_bins:] = heavy["upperOffsetsCm"][-heavy_tail_bins:]
    return base


def fit_2d_mondrian_conformal(
    q_preds: np.ndarray,
    obs: np.ndarray,
    swe_vals: np.ndarray,
    wet_bulb_vals: np.ndarray,
    swe_edges: list[float],
    wet_bulb_edges: list[float],
    *,
    alpha_base: float = 0.20,
    alpha_heavy: float = 0.12,
    heavy_tail_bins: int = 2,
    min_bin_samples: int = 25,
) -> dict[str, Any]:
    """Fit 2D (SWE bin x wet-bulb regime) Mondrian conformal offsets with 1D SWE fallback."""
    q = np.asarray(q_preds, dtype=np.float64)
    y = np.asarray(obs, dtype=np.float64)
    swe = np.asarray(swe_vals, dtype=np.float64)
    wb = np.asarray(wet_bulb_vals, dtype=np.float64)

    s_lo = q[:, 0] - y
    s_hi = y - q[:, 2]

    swe_idx = np.digitize(swe, swe_edges, right=False)
    wb_idx = np.digitize(wb, wet_bulb_edges, right=False)
    n_swe = len(swe_edges) + 1
    n_wb = len(wet_bulb_edges) + 1

    lo_2d: list[list[float]] = []
    hi_2d: list[list[float]] = []
    counts_2d: list[list[int]] = []
    fallback_cells: list[list[int]] = []

    for sb in range(n_swe):
        alpha = alpha_heavy if sb >= n_swe - heavy_tail_bins else alpha_base
        swe_mask = swe_idx == sb
        fb_lo = _quantile_offset(s_lo[swe_mask], alpha)
        fb_hi = _quantile_offset(s_hi[swe_mask], alpha)
        row_lo: list[float] = []
        row_hi: list[float] = []
        row_cnt: list[int] = []
        for tb in range(n_wb):
            mask = swe_mask & (wb_idx == tb)
            cnt = int(np.sum(mask))
            row_cnt.append(cnt)
            if cnt >= min_bin_samples:
                row_lo.append(_quantile_offset(s_lo[mask], alpha))
                row_hi.append(_quantile_offset(s_hi[mask], alpha))
            else:
                row_lo.append(fb_lo)
                row_hi.append(fb_hi)
                fallback_cells.append([sb, tb])
        lo_2d.append(row_lo)
        hi_2d.append(row_hi)
        counts_2d.append(row_cnt)

    return {
        "sweBinEdges": [float(e) for e in swe_edges],
        "wetBulbBinEdgesC": [float(e) for e in wet_bulb_edges],
        "lowerOffsetsCm": lo_2d,
        "upperOffsetsCm": hi_2d,
        "binCounts": counts_2d,
        "fallbackCells": fallback_cells,
        "minBinSamples": int(min_bin_samples),
        "alphaBase": float(alpha_base),
        "alphaHeavy": float(alpha_heavy),
    }


def apply_2d_mondrian_conformal(
    q_preds: np.ndarray,
    swe_vals: np.ndarray,
    wet_bulb_vals: np.ndarray,
    mondrian_2d: dict[str, Any],
) -> np.ndarray:
    """Apply 2D regime-conditional conformal offsets while preserving monotonicity."""
    q = np.asarray(q_preds, dtype=np.float64)
    swe = np.asarray(swe_vals, dtype=np.float64)
    wb = np.asarray(wet_bulb_vals, dtype=np.float64)
    swe_edges = [float(e) for e in mondrian_2d["sweBinEdges"]]
    wb_edges = [float(e) for e in mondrian_2d["wetBulbBinEdgesC"]]
    lo_2d = np.asarray(mondrian_2d["lowerOffsetsCm"], dtype=np.float64)
    hi_2d = np.asarray(mondrian_2d["upperOffsetsCm"], dtype=np.float64)

    swe_idx = np.clip(np.digitize(swe, swe_edges, right=False), 0, lo_2d.shape[0] - 1)
    wb_idx = np.clip(np.digitize(wb, wb_edges, right=False), 0, lo_2d.shape[1] - 1)
    p10 = np.maximum(0.0, q[:, 0] - lo_2d[swe_idx, wb_idx])
    p50 = np.maximum(p10, q[:, 1])
    p90 = np.maximum(p50, q[:, 2] + hi_2d[swe_idx, wb_idx])
    return np.column_stack([p10, p50, p90])


def _evaluate_split(
    y: np.ndarray,
    wet_bulb: np.ndarray,
    preds: np.ndarray,
) -> dict[str, Any]:
    summary = se.compute_skill_summary(y, preds)
    warm_mask = wet_bulb >= -2.0
    heavy_mask = y >= 30.0
    warm_summary = se.compute_skill_summary(y[warm_mask], preds[warm_mask])
    heavy_cov = (
        round(
            float(
                np.mean(
                    (y[heavy_mask] >= preds[heavy_mask, 0])
                    & (y[heavy_mask] <= preds[heavy_mask, 2])
                )
            ),
            4,
        )
        if int(np.sum(heavy_mask)) > 0
        else 0.0
    )
    return {
        **summary,
        "n_samples": int(len(y)),
        "warm_n": int(np.sum(warm_mask)),
        "warm_crps_cm": warm_summary["crps_cm"],
        "warm_mae_cm": warm_summary["mae_cm"],
        "warm_coverage_80pct": warm_summary["coverage_80pct"],
        "heavy_n": int(np.sum(heavy_mask)),
        "heavy_30cm_coverage": heavy_cov,
    }


def main() -> None:
    conus_v3 = pd.read_parquet(CACHE_DIR / "phase6/snotel_hrrr_3km_v3.parquet")
    conus_26 = pd.read_parquet(CACHE_DIR / "cirque2/snotel_hrrr_3km_2026_backfill.parquet")
    c30_mlp = json.loads((CACHE_DIR / "cirque30/cirque-3.0-conus.json").read_text())["mlp"]

    cal_df = conus_v3[conus_v3["season"] == 2024].reset_index(drop=True)
    ev25_df = conus_v3[conus_v3["season"] == 2025].reset_index(drop=True)
    ev26_df = conus_26.reset_index(drop=True)

    x_cal = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    wb_cal = _compute_wet_bulb(cal_df)
    raw_cal = se.evaluate_exported_mlp(x_cal, c30_mlp, apply_conformal=False)

    x_25 = se.extract_14_feature_matrix(ev25_df)
    y_25 = np.maximum(0.0, ev25_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    wb_25 = _compute_wet_bulb(ev25_df)
    raw_25 = se.evaluate_exported_mlp(x_25, c30_mlp, apply_conformal=False)
    live_25 = se.evaluate_exported_mlp(x_25, c30_mlp, apply_conformal=True)

    x_26 = se.extract_14_feature_matrix(ev26_df)
    y_26 = np.maximum(0.0, ev26_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    wb_26 = _compute_wet_bulb(ev26_df)
    raw_26 = se.evaluate_exported_mlp(x_26, c30_mlp, apply_conformal=False)
    live_26 = se.evaluate_exported_mlp(x_26, c30_mlp, apply_conformal=True)

    m1d_cal24 = fit_1d_mondrian_conformal(
        raw_cal, y_cal, x_cal[:, 2], SWE_BIN_EDGES, alpha_base=0.20, alpha_heavy=0.12
    )
    p1d_25 = se.apply_mondrian_conformal(raw_25, x_25[:, 2], m1d_cal24)
    p1d_26 = se.apply_mondrian_conformal(raw_26, x_26[:, 2], m1d_cal24)

    m2d_cal24 = fit_2d_mondrian_conformal(
        raw_cal,
        y_cal,
        x_cal[:, 2],
        wb_cal,
        SWE_BIN_EDGES,
        WET_BULB_EDGES_C,
        alpha_base=0.20,
        alpha_heavy=0.12,
        min_bin_samples=25,
    )
    p2d_25 = apply_2d_mondrian_conformal(raw_25, x_25[:, 2], wb_25, m2d_cal24)
    p2d_26 = apply_2d_mondrian_conformal(raw_26, x_26[:, 2], wb_26, m2d_cal24)

    m2d_uni = fit_2d_mondrian_conformal(
        raw_cal,
        y_cal,
        x_cal[:, 2],
        wb_cal,
        SWE_BIN_EDGES,
        WET_BULB_EDGES_C,
        alpha_base=0.20,
        alpha_heavy=0.20,
        min_bin_samples=25,
    )
    p2d_uni_25 = apply_2d_mondrian_conformal(raw_25, x_25[:, 2], wb_25, m2d_uni)
    p2d_uni_26 = apply_2d_mondrian_conformal(raw_26, x_26[:, 2], wb_26, m2d_uni)

    results = {
        "live_1d_cirque30": {
            "label": "Live `Cirque-3.0-Edge-CONUS` (1D SWE, `cal=2025`)",
            "2024_25": _evaluate_split(y_25, wb_25, live_25),
            "2025_26": _evaluate_split(y_26, wb_26, live_26),
        },
        "val24_1d_swe": {
            "label": "1D SWE Mondrian (`val=2023-24`, `heavy alpha=0.12`)",
            "params": m1d_cal24,
            "2024_25": _evaluate_split(y_25, wb_25, p1d_25),
            "2025_26": _evaluate_split(y_26, wb_26, p1d_26),
        },
        "val24_2d_swe_wetbulb": {
            "label": "2D SWE x Wet-Bulb Mondrian (`val=2023-24`, `heavy alpha=0.12`)",
            "params": m2d_cal24,
            "2024_25": _evaluate_split(y_25, wb_25, p2d_25),
            "2025_26": _evaluate_split(y_26, wb_26, p2d_26),
        },
        "val24_2d_swe_wetbulb_uniform": {
            "label": "2D SWE x Wet-Bulb Mondrian (`val=2023-24`, uniform `alpha=0.20`)",
            "params": m2d_uni,
            "2024_25": _evaluate_split(y_25, wb_25, p2d_uni_25),
            "2025_26": _evaluate_split(y_26, wb_26, p2d_uni_26),
        },
    }

    cand_26 = results["val24_2d_swe_wetbulb"]["2025_26"]
    promote = (
        cand_26["crps_cm"] < LIVE_C30_CRPS_2026_CM
        and 0.78 <= cand_26["coverage_80pct"] <= 0.83
        and cand_26["heavy_30cm_coverage"] >= 0.40
    )
    verdict = "PROMOTE" if promote else "HOLD"

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "calibration_season": 2024,
        "calibration_n": int(len(cal_df)),
        "swe_bin_edges_mm": SWE_BIN_EDGES,
        "wet_bulb_bin_edges_c": WET_BULB_EDGES_C,
        "promotion_gate": {
            "target_crps_2026_lt_cm": LIVE_C30_CRPS_2026_CM,
            "target_cov_range": [0.78, 0.83],
            "target_heavy_cov_gte": 0.40,
            "verdict": verdict,
        },
        "methods": results,
    }

    out_dir = REPO_ROOT / "apps/engine/experiments"
    (out_dir / "scientific_benchmark_conus_2d_mondrian.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )

    md_lines = [
        "# CONUS 2D Regime Mondrian Conformal Benchmark (`SWE x Wet-Bulb Temp`)",
        "",
        f"- **Calibration Split**: `val = 2023–24` (`season == 2024`, `n = {len(cal_df):,}`)",
        f"- **2D Regime Grid**: `nwp_p90_swe_mm` edges `{SWE_BIN_EDGES}` mm × "
        f"`wet_bulb_temp_c` edges `{WET_BULB_EDGES_C}` °C (`cold < -4°C`, `mid -4..-1.5°C`, "
        f"`warm >= -1.5°C`, fallback to 1D SWE bin when `n < 25`)",
        f"- **Verdict**: **`{verdict}`** (gate: `2025–26` CRPS `< {LIVE_C30_CRPS_2026_CM} cm`, "
        "`80%` cov in `78–83%`, `>= 30 cm` cov `>= 40%`)",
        "",
        f"## 1. `2024–25` Holdout (`n = {len(ev25_df):,}`)",
        "",
        "| Method | CRPS (cm) | MAE (cm) | 80% Cov | Warm (`Tw >= -2°C`) CRPS "
        "| Warm 80% Cov | Heavy (`>=30cm`) Cov |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for key in (
        "live_1d_cirque30",
        "val24_1d_swe",
        "val24_2d_swe_wetbulb",
        "val24_2d_swe_wetbulb_uniform",
    ):
        r = results[key]["2024_25"]
        md_lines.append(
            f"| {results[key]['label']} | {r['crps_cm']:.4f} | {r['mae_cm']:.4f} | "
            f"{r['coverage_80pct'] * 100:.2f}% | {r['warm_crps_cm']:.4f} | "
            f"{r['warm_coverage_80pct'] * 100:.2f}% | {r['heavy_30cm_coverage'] * 100:.2f}% |"
        )

    md_lines.extend(
        [
            "",
            f"## 2. Unseen `2025–26` Holdout (`n = {len(ev26_df):,}`)",
            "",
            "| Method | CRPS (cm) | MAE (cm) | 80% Cov | Warm (`Tw >= -2°C`) CRPS "
            "| Warm 80% Cov | Heavy (`>=30cm`) Cov |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for key in (
        "live_1d_cirque30",
        "val24_1d_swe",
        "val24_2d_swe_wetbulb",
        "val24_2d_swe_wetbulb_uniform",
    ):
        r = results[key]["2025_26"]
        md_lines.append(
            f"| {results[key]['label']} | {r['crps_cm']:.4f} | {r['mae_cm']:.4f} | "
            f"{r['coverage_80pct'] * 100:.2f}% | {r['warm_crps_cm']:.4f} | "
            f"{r['warm_coverage_80pct'] * 100:.2f}% | {r['heavy_30cm_coverage'] * 100:.2f}% |"
        )

    md_lines.extend(
        [
            "",
            "## 3. Summary",
            "",
            f"- Relative to `val=2023–24` 1D SWE Mondrian on unseen `2025–26`, 2D `SWE x Wet-Bulb` "
            f"Mondrian nudged CRPS from `{results['val24_1d_swe']['2025_26']['crps_cm']:.4f} cm` "
            f"to `{cand_26['crps_cm']:.4f} cm`, warm (`Tw >= -2°C`) CRPS from "
            f"`{results['val24_1d_swe']['2025_26']['warm_crps_cm']:.4f} cm` to "
            f"`{cand_26['warm_crps_cm']:.4f} cm`, and `>= 30 cm` heavy coverage from "
            f"`{results['val24_1d_swe']['2025_26']['heavy_30cm_coverage'] * 100:.2f}%` to "
            f"`{cand_26['heavy_30cm_coverage'] * 100:.2f}%`.",
            f"- However, `{cand_26['crps_cm']:.4f} cm` does not beat live "
            f"`Cirque-3.0-Edge-CONUS` (`{LIVE_C30_CRPS_2026_CM:.4f} cm`), "
            f"so verdict is **`{verdict}`** "
            "(keep `models/cirque-3.0-conus.json` unchanged).",
            "",
        ]
    )

    (out_dir / "scientific_benchmark_conus_2d_mondrian.md").write_text(
        "\n".join(md_lines), encoding="utf-8"
    )
    print(f"Benchmark complete. Verdict={verdict} (2025-26 CRPS={cand_26['crps_cm']:.4f} cm)")


if __name__ == "__main__":
    main()
