#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold 3-family (CB+LGBM+XGB) teacher -> 7-seed Cirque-3.2-Global."""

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

if Path("/global_mountain_arco_era5_v4.parquet").exists():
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
import colab_train_global_cirque30 as g30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    base_g30 = g30.load_edge_model("cirque-3.0-global.json")
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")

    tr_g = v6[v6["season"] <= 2023].reset_index(drop=True)
    cal_g = v6[v6["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    g30.require_rows(
        train=tr_g, calibration=cal_g, holdout_v4=ev_v4, holdout_v5=ev_v5, holdout_v6=ev_v6
    )

    x_tr = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold CB+LGBM+XGB 14f global teacher on v6_10yr "
        f"(train={len(tr_g)}, cal={len(cal_g)})...",
        flush=True,
    )
    oof_g = c30._oof_3family_teacher(x_tr, y_tr, g_tr, seed=320)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512, 777, 1024):
        mlp_dict, val_pinball = c30._train_distilled_gpu(
            x_tr, y_tr, oof_g, x_cal, y_cal, seed=seed
        )
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")
    model_g32 = copy.deepcopy(base_g30)
    model_g32["version"] = "cirque-3.2-global"
    model_g32["mlp"] = best_mlp
    g30.save_edge_model("cirque-3.2-global.json", model_g32)

    s4_30 = _eval_split(ev_v4, base_g30["mlp"])
    s4_32 = _eval_split(ev_v4, model_g32["mlp"])
    s5_30 = _eval_split(ev_v5, base_g30["mlp"])
    s5_32 = _eval_split(ev_v5, model_g32["mlp"])
    s6_30 = _eval_split(ev_v6, base_g30["mlp"])
    s6_32 = _eval_split(ev_v6, model_g32["mlp"])

    by_region: dict[str, Any] = {}
    for reg, grp in ev_v6.groupby("macro_region"):
        by_region[str(reg)] = {
            "n": int(len(grp)),
            "cirque_3_0_global": _eval_split(grp, base_g30["mlp"]),
            "cirque_3_2_global": _eval_split(grp, model_g32["mlp"]),
        }

    gate_passed = (
        s4_32["crps_cm"] < min(3.3147, s4_30["crps_cm"])
        and s5_32["crps_cm"] < min(3.1465, s5_30["crps_cm"])
        and s6_32["crps_cm"] < 3.1439
        and 0.78 <= s4_32["coverage_80pct"] <= 0.83
        and 0.78 <= s5_32["coverage_80pct"] <= 0.83
        and 0.78 <= s6_32["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.2-global.json").stat().st_size / 1024.0, 2),
        "v6_rows": int(len(v6)),
        "v6_stations": int(v6["station_id"].nunique()),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_0_global": s4_30, "cirque_3_2_global": s4_32},
        "v5": {"cirque_3_0_global": s5_30, "cirque_3_2_global": s5_32},
        "v6": {"cirque_3_0_global": s6_30, "cirque_3_2_global": s6_32},
        "v6_by_region": by_region,
    }
    g30.atomic_write_text("scientific_benchmark_global_v8_c32.json", json.dumps(report, indent=2))

    md_lines = [
        "# Cirque-3.2-Edge-Global (3-Family Teacher on 10-Winter v6) vs Cirque-3.0-Edge-Global",
        "",
        (
            f"- **Dataset `v6_10yr`**: `{len(v6):,}` rows across "
            f"`{v6['station_id'].nunique()}` stations"
        ),
        f"- **Best Seed**: `{best_seed}` (cal pinball `{best_val:.5f}`)",
        f"- **Artifact Size**: `{report['artifact_kb']:.2f} KB`",
        f"- **Promote Gate**: `{'PASS' if gate_passed else 'HOLD'}`",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: |",
        *(
            f"| {bench} | {label} | "
            f"{s['crps_cm']:.4f} | {s['mae_cm']:.4f} | "
            f"{s['coverage_80pct'] * 100:.1f}% |"
            for bench, label, s in (
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.0-Edge-Global", s4_30),
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.2-Edge-Global", s4_32),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.0-Edge-Global", s5_30),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.2-Edge-Global", s5_32),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.0-Edge-Global", s6_30),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.2-Edge-Global", s6_32),
            )
        ),
        "",
    ]
    g30.atomic_write_text("scientific_benchmark_global_v8_c32.md", "\n".join(md_lines))
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
