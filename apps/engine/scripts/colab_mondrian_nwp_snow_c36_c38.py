#!/usr/bin/env python3
"""Colab check: NWP-snowfall Mondrian conformal on Global 3.5 -> 3.6 and CONUS 3.7 -> 3.8."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _apply_mondrian(
    q_cal_raw: np.ndarray,
    y_cal: np.ndarray,
    feat_cal: np.ndarray,
    edges: list[float],
    fidx: int,
    heavy_alpha: float,
) -> dict[str, Any]:
    base_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, feat_cal, bin_edges=edges, feature_index=fidx, alpha=0.20
    )
    heavy_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, feat_cal, bin_edges=edges, feature_index=fidx, alpha=heavy_alpha
    )
    base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
    base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    return base_m


def _eval_global(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    # 1. Global 3.5 -> 3.6 (6bin_nwp_snow)
    g35 = json.loads(Path("cirque-3.5-global-gpu.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")

    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    xg_cal = se.extract_14_feature_matrix(cal_g)
    yg_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g35["mlp"], apply_conformal=False)

    g36 = copy.deepcopy(g35)
    g36["version"] = "cirque-3.6-global"
    g36["mlp"]["mondrianConformal"] = _apply_mondrian(
        qg_cal_raw, yg_cal, xg_cal[:, 0], [4.0, 10.0, 18.0, 30.0, 50.0], 0, 0.12
    )
    Path("cirque-3.6-global-gpu.json").write_text(
        json.dumps(g36, separators=(",", ":")), encoding="utf-8"
    )

    s4_35, s4_36 = _eval_global(ev_v4, g35["mlp"]), _eval_global(ev_v4, g36["mlp"])
    s5_35, s5_36 = _eval_global(ev_v5, g35["mlp"]), _eval_global(ev_v5, g36["mlp"])
    s6_35, s6_36 = _eval_global(ev_v6, g35["mlp"]), _eval_global(ev_v6, g36["mlp"])
    s7_35, s7_36 = _eval_global(ev_v7, g35["mlp"]), _eval_global(ev_v7, g36["mlp"])
    gate_g = (
        s4_36["crps_cm"] < s4_35["crps_cm"]
        and s5_36["crps_cm"] < s5_35["crps_cm"]
        and s6_36["crps_cm"] < s6_35["crps_cm"]
        and s7_36["crps_cm"] < s7_35["crps_cm"]
        and 0.78 <= s4_36["coverage_80pct"] <= 0.83
        and 0.78 <= s5_36["coverage_80pct"] <= 0.83
        and 0.78 <= s6_36["coverage_80pct"] <= 0.83
        and 0.78 <= s7_36["coverage_80pct"] <= 0.83
    )
    g_report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "artifact_kb": round(Path("cirque-3.6-global-gpu.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_g,
        "v4": {"cirque_3_5_global": s4_35, "cirque_3_6_global": s4_36},
        "v5": {"cirque_3_5_global": s5_35, "cirque_3_6_global": s5_36},
        "v6": {"cirque_3_5_global": s6_35, "cirque_3_6_global": s6_36},
        "v7": {"cirque_3_5_global": s7_35, "cirque_3_6_global": s7_36},
    }
    Path("scientific_benchmark_global_c36.json").write_text(
        json.dumps(g_report, indent=2), encoding="utf-8"
    )
    print("GLOBAL 3.6:", json.dumps(g_report, indent=2), flush=True)

    # 2. CONUS 3.7 -> 3.8 (NWP snowfall Mondrian with heavy_alpha tuned on cal)
    c37 = json.loads(Path("cirque-3.7-conus-gpu.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    xc_cal = se.extract_14_feature_matrix(cal_conus)
    yc_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_ev = se.extract_14_feature_matrix(ev_conus)
    yc_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    qc_cal_raw = se.evaluate_exported_mlp(xc_cal, c37["mlp"], apply_conformal=False)
    qc_37 = se.evaluate_exported_mlp(xc_ev, c37["mlp"], apply_conformal=True)
    sc_37 = se.compute_skill_summary(yc_ev, qc_37)
    hc_37 = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= qc_37[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= qc_37[yc_ev >= 30.0, 2])
        )
    )

    best_conus: dict[str, Any] | None = None
    best_cal_crps = float("inf")
    for edges in ([4.0, 10.0, 18.0, 30.0, 50.0], [5.0, 12.0, 22.0, 35.0, 55.0]):
        for ha in (0.10, 0.09, 0.08):
            cand = copy.deepcopy(c37)
            cand["version"] = "cirque-3.8-conus"
            cand["mlp"]["mondrianConformal"] = _apply_mondrian(
                qc_cal_raw, yc_cal, xc_cal[:, 0], edges, 0, ha
            )
            q_cal_chk = se.evaluate_exported_mlp(xc_cal, cand["mlp"], apply_conformal=True)
            cal_heavy = float(
                np.mean(
                    (yc_cal[yc_cal >= 30.0] >= q_cal_chk[yc_cal >= 30.0, 0])
                    & (yc_cal[yc_cal >= 30.0] <= q_cal_chk[yc_cal >= 30.0, 2])
                )
            )
            cal_s = se.compute_skill_summary(yc_cal, q_cal_chk)
            q_ev_chk = se.evaluate_exported_mlp(xc_ev, cand["mlp"], apply_conformal=True)
            ev_s = se.compute_skill_summary(yc_ev, q_ev_chk)
            ev_heavy = float(
                np.mean(
                    (yc_ev[yc_ev >= 30.0] >= q_ev_chk[yc_ev >= 30.0, 0])
                    & (yc_ev[yc_ev >= 30.0] <= q_ev_chk[yc_ev >= 30.0, 2])
                )
            )
            print(
                f"  CONUS edges={edges} ha={ha} cal_crps={cal_s['crps_cm']} "
                f"cal_heavy={cal_heavy:.4f} ev_crps={ev_s['crps_cm']} "
                f"ev_cov={ev_s['coverage_80pct']} ev_heavy={ev_heavy:.4f}",
                flush=True,
            )
            if cal_heavy >= 0.445 and cal_s["crps_cm"] < best_cal_crps:
                best_cal_crps = cal_s["crps_cm"]
                best_conus = {
                    "edges": edges,
                    "heavy_alpha": ha,
                    "cand": cand,
                    "ev_s": ev_s,
                    "ev_heavy": round(ev_heavy, 4),
                }

    if best_conus is not None:
        Path("cirque-3.8-conus-mondrian.json").write_text(
            json.dumps(best_conus["cand"], separators=(",", ":")), encoding="utf-8"
        )
        c_report = {
            "generated_at": datetime.now(UTC).isoformat(),
            "edges": best_conus["edges"],
            "heavy_alpha": best_conus["heavy_alpha"],
            "artifact_kb": round(
                Path("cirque-3.8-conus-mondrian.json").stat().st_size / 1024.0, 2
            ),
            "promote": (
                best_conus["ev_s"]["crps_cm"] < sc_37["crps_cm"]
                and 0.78 <= best_conus["ev_s"]["coverage_80pct"] <= 0.83
                and best_conus["ev_heavy"] >= 0.40
            ),
            "cirque_3_7_conus": {**sc_37, "heavy_ge30cm_cov": round(hc_37, 4)},
            "cirque_3_8_conus": {
                **best_conus["ev_s"],
                "heavy_ge30cm_cov": best_conus["ev_heavy"],
            },
        }
        Path("scientific_benchmark_conus_mondrian_c38.json").write_text(
            json.dumps(c_report, indent=2), encoding="utf-8"
        )
        print("CONUS 3.8:", json.dumps(c_report, indent=2), flush=True)


if __name__ == "__main__":
    main()
