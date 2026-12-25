#!/usr/bin/env python3
"""Train, teacher-distill (LGBM + HGBR ensemble), and benchmark Cirque-2.4-Edge-CONUS."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np
import pandas as pd
import torch
from sklearn.model_selection import GroupKFold

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train_distilled_cirque23 import (  # noqa: E402
    _extract_18_conus_features,
    _require_rows,
    _save_edge_weights,
    _score_pair,
    _train_distilled_student,
)

from cirque_engine.eval.records import (  # noqa: E402
    ensure_writable,
    overwrite_requested,
    require_inputs,
    write_record,
)
from cirque_engine.ml.scientific_eval import (  # noqa: E402
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
)

V3_PARQUET = Path.home() / ".cache/cirque/phase6/snotel_hrrr_3km_v3.parquet"
B26_PARQUET = Path.home() / ".cache/cirque/cirque2/snotel_hrrr_3km_2026_backfill.parquet"
CIRQUE20_CONUS_PATH = Path.home() / ".cache/cirque/cirque2/edge_model_v5.json"

OUT_DIR = Path.home() / ".cache/cirque/cirque24"
CIRQUE24_CONUS_PATH = OUT_DIR / "cirque-2.4-conus.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque24.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_cirque24.md"


def _nonneg_finite(values: Any, name: str = "obs_snow_cm") -> np.ndarray:
    """Clamp at zero, refusing NaN/inf instead of training or scoring on them."""
    arr = np.asarray(values, dtype=np.float64)
    bad = int(np.sum(~np.isfinite(arr)))
    if bad:
        raise ValueError(f"{name} has {bad} non-finite value(s) out of {arr.size}; clean the data")
    return np.maximum(0.0, arr)


def _oof_ensemble_teacher(
    x_teacher: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    seed: int = 42,
) -> np.ndarray:
    """5-fold GroupKFold 18-feature LightGBM quantile teacher."""
    gkf = GroupKFold(n_splits=5)
    oof = np.zeros((len(y), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y, groups)):
        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=550,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                colsample_bytree=0.85,
                n_jobs=4,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_teacher[tr_idx], y[tr_idx])
            oof[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_teacher[va_idx]))

    oof.sort(axis=1)
    return oof


def main() -> None:
    overwrite = overwrite_requested()
    # Fail before the multi-seed training run, not after it.
    ensure_writable([OUT_JSON, OUT_MD, CIRQUE24_CONUS_PATH], overwrite=overwrite)
    require_inputs([V3_PARQUET, B26_PARQUET, CIRQUE20_CONUS_PATH])
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    v3 = pd.read_parquet(V3_PARQUET)
    ev_conus = pd.read_parquet(B26_PARQUET).reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)
    _require_rows(train=len(tr_conus), cal=len(cal_conus), eval=len(ev_conus))

    x_tr_14 = extract_14_feature_matrix(tr_conus)
    x_tr_18 = _extract_18_conus_features(tr_conus)
    y_tr = _nonneg_finite(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_conus["station_id"].astype(str).to_numpy()

    x_cal = extract_14_feature_matrix(cal_conus)
    y_cal = _nonneg_finite(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    x_ev = extract_14_feature_matrix(ev_conus)
    y_ev = _nonneg_finite(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold LGBM+HGBR 18f teacher (train={len(tr_conus)}, cal={len(cal_conus)})...",
        flush=True,
    )
    oof_teacher = _oof_ensemble_teacher(x_tr_18, y_tr, g_tr, seed=42)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208):
        torch.manual_seed(seed)
        mlp_dict, val_pinball = _train_distilled_student(
            x_tr_14, y_tr, oof_teacher, x_cal, y_cal, seed=seed
        )
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("Every distillation seed diverged; refusing to export an untrained MLP")
    # Heavy-bin (40-65 mm & >=65 mm SWE) conformal calibration at alpha=0.12 on season==2025 cal set
    q_cal_raw = evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    heavy_mondrian = fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.12,
    )
    mondrian = best_mlp.get("mondrianConformal")
    if isinstance(mondrian, dict):
        for key in ("lowerOffsetsCm", "upperOffsetsCm"):
            if isinstance(mondrian.get(key), list) and len(mondrian[key]) >= 2:
                mondrian[key][-2:] = heavy_mondrian[key][-2:]

    base_c20 = json.loads(CIRQUE20_CONUS_PATH.read_text(encoding="utf-8"))
    model_c24 = copy.deepcopy(base_c20)
    model_c24["version"] = "cirque-2.4-conus"
    model_c24["mlp"] = best_mlp
    _save_edge_weights(CIRQUE24_CONUS_PATH, model_c24)

    q_c20 = evaluate_exported_mlp(x_ev, base_c20["mlp"], apply_conformal=True)
    q_c24 = evaluate_exported_mlp(x_ev, model_c24["mlp"], apply_conformal=True)
    scores = _score_pair(
        y_ev,
        ev_conus["date"].astype(str).to_numpy(),
        "cirque_2_0_edge_conus",
        q_c20,
        "cirque_2_4_edge_conus",
        q_c24,
    )

    s20 = scores["cirque_2_0_edge_conus"]["summary"]
    s24 = scores["cirque_2_4_edge_conus"]["summary"]
    heavy24 = (
        scores["cirque_2_4_edge_conus"]["by_storm_size"]
        .get("heavy_ge30cm", {})
        .get("coverage_80pct", 0.0)
    )
    promote = (
        s24["crps_cm"] < 2.71
        and 0.78 <= s24["coverage_80pct"] <= 0.83
        and heavy24 >= 0.40
    )

    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "n_train": int(len(tr_conus)),
        "n_cal": int(len(cal_conus)),
        "n_eval": int(len(ev_conus)),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(CIRQUE24_CONUS_PATH.stat().st_size / 1024.0, 2),
        "promote": promote,
        "models": scores,
    }
    write_record(OUT_JSON, report, overwrite=overwrite)

    dm = scores["cirque_2_0_edge_conus"]["dm_vs_candidate"]
    heavy20 = (
        scores["cirque_2_0_edge_conus"]["by_storm_size"]
        .get("heavy_ge30cm", {})
        .get("coverage_80pct", 0.0)
    )
    md_lines = [
        "# Cirque-2.4-Edge-CONUS Benchmark (2025-26 Unseen Holdout)",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Dataset:** `snotel_hrrr_3km_2026_backfill` (n={len(ev_conus):,}, seed={best_seed})",
        f"- **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.4 |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
        (
            f"| Cirque-2.0-Edge-CONUS | {s20['crps_cm']:.2f} | {s20['mae_cm']:.2f} | "
            f"{s20['coverage_80pct']*100:.1f}% | {heavy20*100:.1f}% | "
            f"`DM={dm['dm_stat']:.3f}, p={dm['p_value']:.2e}` |"
        ),
        (
            f"| Cirque-2.4-Edge-CONUS | {s24['crps_cm']:.2f} | {s24['mae_cm']:.2f} | "
            f"{s24['coverage_80pct']*100:.1f}% | {heavy24*100:.1f}% | — |"
        ),
        "",
    ]
    write_record(OUT_MD, "\n".join(md_lines), overwrite=overwrite)
    print(
        f"Saved {OUT_JSON} & {OUT_MD} | CRPS={s24['crps_cm']:.2f} | "
        f"Cov={s24['coverage_80pct']*100:.1f}% | Heavy={heavy24*100:.1f}% | promote={promote}",
        flush=True,
    )


if __name__ == "__main__":
    main()
