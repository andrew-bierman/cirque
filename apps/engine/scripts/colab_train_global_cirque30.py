#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CatBoost+LightGBM teacher -> 5-seed distilled Cirque-3.0-Global."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

if Path("/global_mountain_arco_era5_v4.parquet").exists():
    os.chdir("/")

import numpy as np
import pandas as pd
from sklearn.model_selection import GroupKFold


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("catboost", "lightgbm"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


_ensure_deps()

import lightgbm as lgb  # noqa: E402
from catboost import CatBoostRegressor  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    import tarfile

    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))
import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _oof_global_teacher(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    groups: np.ndarray,
    seed: int = 208,
) -> np.ndarray:
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_tr), 3), dtype=np.float64)
    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_tr, y_tr, groups)):
        print(f"  Global teacher fold {fold + 1}/5...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=8,
            verbose=0,
        )
        cb.fit(x_tr[tr_idx], y_tr[tr_idx])
        oof_cb[va_idx] = np.maximum(0.0, cb.predict(x_tr[va_idx]))

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=600,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                colsample_bytree=0.85,
                n_jobs=8,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_tr[tr_idx], y_tr[tr_idx])
            oof_lgb[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_tr[va_idx]))

    oof = 0.50 * oof_cb + 0.50 * oof_lgb
    oof.sort(axis=1)
    return oof


def main() -> None:
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")

    tr_g = v5[v5["season"] <= 2023].reset_index(drop=True)
    cal_g = v5[v5["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)

    x_tr = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold CB+LGBM 14f global teacher (train={len(tr_g)}, cal={len(cal_g)})...",
        flush=True,
    )
    oof_g = _oof_global_teacher(x_tr, y_tr, g_tr, seed=208)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(x_tr, y_tr, oof_g, x_cal, y_cal, seed=seed)
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    base_g23 = json.loads(Path("cirque-2.3-global.json").read_text(encoding="utf-8"))
    model_g30 = copy.deepcopy(base_g23)
    model_g30["version"] = "cirque-3.0-global"
    model_g30["mlp"] = best_mlp
    Path("cirque-3.0-global.json").write_text(json.dumps(model_g30), encoding="utf-8")

    x_ev_v4 = se.extract_14_feature_matrix(ev_v4)
    y_ev_v4 = np.maximum(0.0, ev_v4["obs_snow_cm"].to_numpy(dtype=np.float64))
    s4_23 = se.compute_skill_summary(
        y_ev_v4, se.evaluate_exported_mlp(x_ev_v4, base_g23["mlp"], apply_conformal=True)
    )
    s4_30 = se.compute_skill_summary(
        y_ev_v4, se.evaluate_exported_mlp(x_ev_v4, model_g30["mlp"], apply_conformal=True)
    )

    x_ev_v5 = se.extract_14_feature_matrix(ev_v5)
    y_ev_v5 = np.maximum(0.0, ev_v5["obs_snow_cm"].to_numpy(dtype=np.float64))
    s5_23 = se.compute_skill_summary(
        y_ev_v5, se.evaluate_exported_mlp(x_ev_v5, base_g23["mlp"], apply_conformal=True)
    )
    s5_30 = se.compute_skill_summary(
        y_ev_v5, se.evaluate_exported_mlp(x_ev_v5, model_g30["mlp"], apply_conformal=True)
    )

    promote = (
        s4_30["crps_cm"] < s4_23["crps_cm"]
        and s5_30["crps_cm"] < s5_23["crps_cm"]
        and 0.78 <= s4_30["coverage_80pct"] <= 0.83
        and 0.78 <= s5_30["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.0-global.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "v4": {"cirque_2_3_global": s4_23, "cirque_3_0_global": s4_30},
        "v5": {"cirque_2_3_global": s5_23, "cirque_3_0_global": s5_30},
    }
    Path("scientific_benchmark_global_v6_c30.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    md = [
        "# Cirque-3.0-Edge-Global vs Cirque-2.3-Edge-Global",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Best Seed:** `{best_seed}` | **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: |",
        *(
            f"| {bench} | {label} | "
            f"{s['crps_cm']:.2f} | {s['mae_cm']:.2f} | "
            f"{s['coverage_80pct'] * 100:.1f}% |"
            for bench, label, s in (
                (f"v4 (n={len(ev_v4):,})", "Cirque-2.3-Edge-Global", s4_23),
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.0-Edge-Global", s4_30),
                (f"v5 (n={len(ev_v5):,})", "Cirque-2.3-Edge-Global", s5_23),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.0-Edge-Global", s5_30),
            )
        ),
        "",
    ]
    Path("scientific_benchmark_global_v6_c30.md").write_text("\n".join(md), encoding="utf-8")
    print(
        f"DONE GLOBAL c30: v4={s4_30['crps_cm']:.2f} ({s4_30['coverage_80pct'] * 100:.1f}%) | "
        f"v5={s5_30['crps_cm']:.2f} ({s5_30['coverage_80pct'] * 100:.1f}%) | promote={promote}",
        flush=True,
    )


if __name__ == "__main__":
    main()
