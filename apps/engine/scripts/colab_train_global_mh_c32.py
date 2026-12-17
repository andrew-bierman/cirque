#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CB+LGBM+XGB global multi-horizon (24h/48h/72h) distilled MLP."""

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

if Path("/global_mountain_arco_era5_v6_10yr.parquet").exists():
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

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _extract_teacher_features(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            df["horizon_hours"].fillna(24.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["ivt_proxy"].fillna(0.0).to_numpy(dtype=np.float64),
            df["lapse_rate_c_per_km"].fillna(0.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _eval_global(df: pd.DataFrame, mlp: dict[str, Any]) -> dict[str, Any]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp, apply_conformal=True)
    summary = se.compute_skill_summary(y, preds)
    heavy = y >= 30.0
    if int(np.sum(heavy)) > 0:
        in_heavy = (y[heavy] >= preds[heavy, 0]) & (y[heavy] <= preds[heavy, 2])
        summary["heavy_30cm_coverage"] = round(float(np.mean(in_heavy)), 4)
        summary["heavy_30cm_n"] = int(np.sum(heavy))
    else:
        summary["heavy_30cm_coverage"] = 0.0
        summary["heavy_30cm_n"] = 0
    return summary


def main() -> None:
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")
    v6 = v6[v6["horizon_hours"].isin([24, 48, 72])].reset_index(drop=True)

    tr_df = v6[v6["season"] <= 2023].reset_index(drop=True)
    cal_df = v6[v6["season"] == 2024].reset_index(drop=True)
    ev_df = v6[v6["season"] == 2025].reset_index(drop=True)

    print(
        f"Global Multi-Horizon (v6_10yr): train={len(tr_df):,}, "
        f"cal={len(cal_df):,}, holdout={len(ev_df):,}",
        flush=True,
    )

    x_tr_teacher = _extract_teacher_features(tr_df)
    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_df["station_id"].astype(str).to_numpy()

    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    oof = c30._oof_3family_teacher(x_tr_teacher, y_tr, g_tr, seed=322)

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

    assert best_mlp is not None
    base_30 = json.loads(Path("cirque-3.0-global.json").read_text(encoding="utf-8"))

    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    cal_cond = x_cal_14[:, 2]
    edges = np.quantile(cal_cond, [0.2, 0.4, 0.6, 0.8]).tolist()
    lower_offs: list[float] = []
    upper_offs: list[float] = []
    counts: list[int] = []
    for b in range(5):
        lo_e = -float("inf") if b == 0 else edges[b - 1]
        hi_e = float("inf") if b == 4 else edges[b]
        mask = (cal_cond >= lo_e) & (cal_cond < hi_e)
        counts.append(int(np.sum(mask)))
        alpha_b = 0.12 if b == 4 else 0.20
        q_lo = float(np.quantile(cal_preds[mask, 0] - y_cal[mask], 1.0 - alpha_b / 2.0))
        q_hi = float(np.quantile(y_cal[mask] - cal_preds[mask, 2], 1.0 - alpha_b / 2.0))
        lower_offs.append(round(max(0.0, q_lo), 4))
        upper_offs.append(round(max(0.0, q_hi), 4))

    best_mlp["mondrianConformal"] = {
        "featureIndex": 2,
        "binEdges": [round(float(e), 4) for e in edges],
        "lowerOffsetsCm": lower_offs,
        "upperOffsetsCm": upper_offs,
        "binCounts": counts,
        "alpha": 0.20,
    }

    model_mh = copy.deepcopy(base_30)
    model_mh["version"] = "cirque-3.2-global-mh"
    model_mh["mlp"] = best_mlp
    Path("cirque-3.2-global-mh.json").write_text(json.dumps(model_mh), encoding="utf-8")

    smh_30 = _eval_global(ev_df, base_30["mlp"])
    smh_mh = _eval_global(ev_df, model_mh["mlp"])

    by_h: dict[str, Any] = {}
    for h_val, grp in ev_df.groupby("horizon_hours"):
        by_h[f"{int(h_val)}h"] = {
            "n": int(len(grp)),
            "cirque_3_0_global": _eval_global(grp, base_30["mlp"]),
            "cirque_3_2_global_mh": _eval_global(grp, model_mh["mlp"]),
        }

    s48_30 = by_h["48h"]["cirque_3_0_global"]
    s48_mh = by_h["48h"]["cirque_3_2_global_mh"]
    s72_30 = by_h["72h"]["cirque_3_0_global"]
    s72_mh = by_h["72h"]["cirque_3_2_global_mh"]

    promote = (
        s48_mh["crps_cm"] < s48_30["crps_cm"]
        and s72_mh["crps_cm"] < s72_30["crps_cm"]
        and 0.78 <= s48_mh["coverage_80pct"] <= 0.83
        and 0.78 <= s72_mh["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.2-global-mh.json").stat().st_size / 1024.0, 2),
        "v6_rows": int(len(v6)),
        "v6_stations": int(v6["station_id"].nunique()),
        "holdout_rows": int(len(ev_df)),
        "promote": promote,
        "holdout_mh": {"cirque_3_0_global": smh_30, "cirque_3_2_global_mh": smh_mh},
        "by_horizon": by_h,
    }
    Path("scientific_benchmark_global_mh_c32.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )

    rows_md = []
    for h_label in ("24h", "48h", "72h"):
        entry = by_h[h_label]
        n_h = entry["n"]
        for key, label in (
            ("cirque_3_0_global", "Cirque-3.0-Edge-Global"),
            ("cirque_3_2_global_mh", "Cirque-3.2-Edge-Global-MH"),
        ):
            s = entry[key]
            rows_md.append(
                f"| {h_label} (n={n_h:,}) | {label} | {s['crps_cm']:.4f} | "
                f"{s['mae_cm']:.4f} | {s['coverage_80pct'] * 100:.1f}% | "
                f"{s['heavy_30cm_coverage'] * 100:.1f}% |"
            )
    for key, label in (
        ("cirque_3_0_global", "Cirque-3.0-Edge-Global"),
        ("cirque_3_2_global_mh", "Cirque-3.2-Edge-Global-MH"),
    ):
        s = report["holdout_mh"][key]
        rows_md.append(
            f"| Overall MH (n={len(ev_df):,}) | {label} | {s['crps_cm']:.4f} | "
            f"{s['mae_cm']:.4f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{s['heavy_30cm_coverage'] * 100:.1f}% |"
        )

    md_lines = [
        "# Cirque-3.2-Edge-Global-MH (24h/48h/72h) vs Cirque-3.0-Edge-Global",
        "",
        (
            f"- **Dataset `v6_10yr`**: `{len(v6):,}` rows across "
            f"`{v6['station_id'].nunique()}` stations (`2024–25` holdout `n={len(ev_df):,}`)"
        ),
        f"- **Best Seed**: `{best_seed}` (cal pinball `{best_val:.5f}`)",
        f"- **Artifact Size**: `{report['artifact_kb']:.2f} KB`",
        f"- **Verdict**: `{'PROMOTE' if promote else 'HOLD'}`",
        "",
        "| Horizon | Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
        *rows_md,
        "",
    ]
    Path("scientific_benchmark_global_mh_c32.md").write_text(
        "\n".join(md_lines), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
