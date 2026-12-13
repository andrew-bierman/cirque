#!/usr/bin/env python3
"""Calibrate Cirque-2.0 Mondrian conformal models on season 2024 (2025/2026 untouched)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from cirque_engine.ml.scientific_eval import (
    compute_skill_summary,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
)

DEFAULT_CONUS_PARQUET = Path.home() / ".cache/cirque/phase6/artifacts/snotel_hrrr_3km_v3.parquet"
DEFAULT_CONUS_MODEL = Path.home() / ".cache/cirque/phase6/edge_model_v4.json"
DEFAULT_GLOBAL_PARQUET = Path.home() / ".cache/cirque/phase7/global_mountain_era5_v3.parquet"
DEFAULT_GLOBAL_MODEL = Path.home() / ".cache/cirque/phase7/edge_model_global_v6.json"
OUT_DIR = Path.home() / ".cache/cirque/cirque2"

STORM_BINS = [
    ("light_<5cm", 0.0, 5.0),
    ("moderate_5_15cm", 5.0, 15.0),
    ("significant_15_30cm", 15.0, 30.0),
    ("heavy_ge30cm", 30.0, 1e6),
]


def _storm_breakdown(obs: np.ndarray, q_preds: np.ndarray) -> dict[str, dict[str, float | int]]:
    out: dict[str, dict[str, float | int]] = {}
    for label, lo, hi in STORM_BINS:
        mask = (obs >= lo) & (obs < hi)
        if not np.any(mask):
            continue
        p10, p50, p90 = q_preds[mask, 0], q_preds[mask, 1], q_preds[mask, 2]
        y = obs[mask]
        cov = float(np.mean((y >= p10 - 1e-9) & (y <= p90 + 1e-9)))
        mae = float(np.mean(np.abs(p50 - y)))
        bias = float(np.mean(p50 - y))
        out[label] = {
            "n": int(np.sum(mask)),
            "mae_cm": round(mae, 3),
            "bias_cm": round(bias, 3),
            "coverage_80pct": round(cov, 4),
        }
    return out


def _calibrate_region(
    name: str,
    parquet_path: Path,
    base_model_path: Path,
    out_model_path: Path,
    version_tag: str,
    *,
    bin_edges: list[float],
) -> dict[str, Any]:
    df = pd.read_parquet(parquet_path)
    base_model = json.loads(base_model_path.read_text(encoding="utf-8"))

    cal_df = df[df["season"] == 2024].reset_index(drop=True)
    eval_df = df[df["season"] == 2025].reset_index(drop=True)

    x_cal = extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    q_cal_raw = evaluate_exported_mlp(x_cal, base_model["mlp"], apply_conformal=False)

    mondrian = fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],  # nwp_p90_swe_mm
        bin_edges=bin_edges,
        feature_index=2,
        alpha=0.20,
    )

    new_model = copy.deepcopy(base_model)
    new_model["version"] = version_tag
    new_model["mlp"]["mondrianConformal"] = mondrian
    out_model_path.parent.mkdir(parents=True, exist_ok=True)
    out_model_path.write_text(json.dumps(new_model), encoding="utf-8")

    x_eval = extract_14_feature_matrix(eval_df)
    y_eval = np.maximum(0.0, eval_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    q_before = evaluate_exported_mlp(x_eval, base_model["mlp"], apply_conformal=True)
    q_after = evaluate_exported_mlp(x_eval, new_model["mlp"], apply_conformal=True)

    return {
        "region": name,
        "cal_rows_2024": int(len(cal_df)),
        "eval_rows_2025": int(len(eval_df)),
        "artifact_kb": round(out_model_path.stat().st_size / 1024.0, 2),
        "mondrian": mondrian,
        "before_2025": {
            "summary": compute_skill_summary(y_eval, q_before),
            "by_storm_size": _storm_breakdown(y_eval, q_before),
        },
        "after_2025": {
            "summary": compute_skill_summary(y_eval, q_after),
            "by_storm_size": _storm_breakdown(y_eval, q_after),
        },
    }


def main() -> None:
    conus = _calibrate_region(
        "CONUS",
        DEFAULT_CONUS_PARQUET,
        DEFAULT_CONUS_MODEL,
        OUT_DIR / "edge_model_v5.json",
        "edge-ml-v5-mondrian",
        bin_edges=[8.0, 20.0, 40.0, 65.0],
    )
    global_res = _calibrate_region(
        "Global",
        DEFAULT_GLOBAL_PARQUET,
        DEFAULT_GLOBAL_MODEL,
        OUT_DIR / "edge_model_global_v7.json",
        "edge-ml-global-v7-mondrian",
        bin_edges=[8.0, 20.0, 40.0, 65.0],
    )
    report = {"conus": conus, "global": global_res}
    (OUT_DIR / "calibration_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
