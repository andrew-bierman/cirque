#!/usr/bin/env python3
"""Train, teacher-distill, Mondrian-calibrate, and benchmark Cirque-2.3-Edge-Global on v5."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train_distilled_cirque23 import (  # noqa: E402
    _oof_lgbm_teacher,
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
    compute_skill_summary,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
)

V4_PARQUET = Path.home() / ".cache/cirque/arco_era5/global_mountain_arco_era5_v4.parquet"
V5_PARQUET = Path.home() / ".cache/cirque/arco_era5/global_mountain_arco_era5_v5.parquet"
CIRQUE22_GLOBAL_PATH = Path.home() / ".cache/cirque/cirque23/cirque-2.2-global.json"
CIRQUE23_GLOBAL_PATH = Path.home() / ".cache/cirque/cirque23/cirque-2.3-global.json"

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_global_v5.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_global_v5.md"


def _region_breakdown(
    df_ev: pd.DataFrame,
    y_ev: np.ndarray,
    q_c22: np.ndarray,
    q_c23: np.ndarray,
) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for region, grp in df_ev.groupby("macro_region"):
        idx = grp.index.to_numpy()
        out[str(region)] = {
            "n": int(len(idx)),
            "cirque_2_2_edge_global": compute_skill_summary(y_ev[idx], q_c22[idx]),
            "cirque_2_3_edge_global": compute_skill_summary(y_ev[idx], q_c23[idx]),
        }
    return out


def main() -> None:
    overwrite = overwrite_requested()
    # Fail before training, not after it.
    ensure_writable([OUT_JSON, OUT_MD, CIRQUE23_GLOBAL_PATH], overwrite=overwrite)
    require_inputs([V4_PARQUET, V5_PARQUET, CIRQUE22_GLOBAL_PATH])
    v4 = pd.read_parquet(V4_PARQUET)
    v5 = pd.read_parquet(V5_PARQUET)

    tr_g = v5[v5["season"] <= 2023].reset_index(drop=True)
    cal_g = v5[v5["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    _require_rows(train=len(tr_g), cal=len(cal_g), eval_v5=len(ev_v5), eval_v4=len(ev_v4))

    x_tr = extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()

    x_cal = extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 14f LightGBM teacher for Cirque-2.3-Edge-Global "
        f"(train={len(tr_g)}, cal={len(cal_g)}, ev_v5={len(ev_v5)}, ev_v4={len(ev_v4)})...",
        flush=True,
    )
    oof_g = _oof_lgbm_teacher(x_tr, y_tr, g_tr, seed=208)
    mlp_g23, val_g23 = _train_distilled_student(x_tr, y_tr, oof_g, x_cal, y_cal, seed=208)

    base_g22 = json.loads(CIRQUE22_GLOBAL_PATH.read_text(encoding="utf-8"))
    model_g23 = copy.deepcopy(base_g22)
    model_g23["version"] = "cirque-2.3-global"
    model_g23["mlp"] = mlp_g23
    CIRQUE23_GLOBAL_PATH.parent.mkdir(parents=True, exist_ok=True)
    _save_edge_weights(CIRQUE23_GLOBAL_PATH, model_g23)

    # Score on v4 holdout
    x_ev_v4 = extract_14_feature_matrix(ev_v4)
    y_ev_v4 = np.maximum(0.0, ev_v4["obs_snow_cm"].to_numpy(dtype=np.float64))
    q_v4_22 = evaluate_exported_mlp(x_ev_v4, base_g22["mlp"], apply_conformal=True)
    q_v4_23 = evaluate_exported_mlp(x_ev_v4, model_g23["mlp"], apply_conformal=True)
    scores_v4 = _score_pair(
        y_ev_v4,
        ev_v4["date"].astype(str).to_numpy(),
        "cirque_2_2_edge_global",
        q_v4_22,
        "cirque_2_3_edge_global",
        q_v4_23,
    )

    # Score on v5 holdout
    x_ev_v5 = extract_14_feature_matrix(ev_v5)
    y_ev_v5 = np.maximum(0.0, ev_v5["obs_snow_cm"].to_numpy(dtype=np.float64))
    q_v5_22 = evaluate_exported_mlp(x_ev_v5, base_g22["mlp"], apply_conformal=True)
    q_v5_23 = evaluate_exported_mlp(x_ev_v5, model_g23["mlp"], apply_conformal=True)
    scores_v5 = _score_pair(
        y_ev_v5,
        ev_v5["date"].astype(str).to_numpy(),
        "cirque_2_2_edge_global",
        q_v5_22,
        "cirque_2_3_edge_global",
        q_v5_23,
    )

    s4_22 = scores_v4["cirque_2_2_edge_global"]["summary"]
    s4_23 = scores_v4["cirque_2_3_edge_global"]["summary"]
    s5_22 = scores_v5["cirque_2_2_edge_global"]["summary"]
    s5_23 = scores_v5["cirque_2_3_edge_global"]["summary"]

    promote = (
        s4_23["crps_cm"] < s4_22["crps_cm"]
        and s5_23["crps_cm"] < s5_22["crps_cm"]
        and 0.78 <= s4_23["coverage_80pct"] <= 0.83
        and 0.78 <= s5_23["coverage_80pct"] <= 0.83
    )

    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "dataset_v5": {
            "total_rows": int(len(v5)),
            "stations": int(v5["station_id"].nunique()),
            "by_macro_region": v5["macro_region"].value_counts().to_dict(),
            "n_train": int(len(tr_g)),
            "n_cal": int(len(cal_g)),
            "n_eval": int(len(ev_v5)),
        },
        "best_val_pinball": round(val_g23, 5),
        "artifact_kb": round(CIRQUE23_GLOBAL_PATH.stat().st_size / 1024.0, 2),
        "promote": promote,
        "v4_holdout": {"n_eval": int(len(ev_v4)), "models": scores_v4},
        "v5_holdout": {
            "n_eval": int(len(ev_v5)),
            "models": scores_v5,
            "by_macro_region": _region_breakdown(ev_v5, y_ev_v5, q_v5_22, q_v5_23),
        },
    }

    write_record(OUT_JSON, report, overwrite=overwrite)

    def _md_row(bench: str, label: str, s: dict[str, Any]) -> str:
        return (
            f"| {bench} | {label} | {s['crps_cm']:.2f} | {s['mae_cm']:.2f} | "
            f"{s['rmse_cm']:.2f} | {s['bias_cm']:+.2f} | {s['coverage_80pct']*100:.1f}% |"
        )

    md_lines = [
        "# CirqueBench-Global-v5: Cirque-2.3-Edge-Global vs Cirque-2.2-Edge-Global",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **v5 Dataset:** {len(v5):,} rows across {v5['station_id'].nunique()} stations",
        f"- **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "## Holdout Comparison",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | RMSE (cm) | Bias (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
        _md_row(f"v4 (n={len(ev_v4):,})", "Cirque-2.2-Edge-Global", s4_22),
        _md_row(f"v4 (n={len(ev_v4):,})", "Cirque-2.3-Edge-Global", s4_23),
        _md_row(f"v5 (n={len(ev_v5):,})", "Cirque-2.2-Edge-Global", s5_22),
        _md_row(f"v5 (n={len(ev_v5):,})", "Cirque-2.3-Edge-Global", s5_23),
        "",
    ]
    write_record(OUT_MD, "\n".join(md_lines), overwrite=overwrite)
    print(f"Saved {OUT_JSON} and {OUT_MD} | promote={promote}", flush=True)


if __name__ == "__main__":
    main()
