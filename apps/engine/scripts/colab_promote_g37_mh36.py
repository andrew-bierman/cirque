#!/usr/bin/env python3
"""Generate Cirque-3.7-Edge-Global and Cirque-3.6-Edge-CONUS-MH artifacts and reports."""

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

import colab_export_holdout_preds as ex  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_global(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    # 1. Global 3.7 (7bin_g)
    g36 = json.loads(Path("cirque-3.6-global-gpu.json").read_text(encoding="utf-8"))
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
    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g36["mlp"], apply_conformal=False)

    g_edges = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]
    bm = se.fit_mondrian_conformal(
        qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=g_edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=g_edges, feature_index=0, alpha=0.12
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]

    g37 = copy.deepcopy(g36)
    g37["version"] = "cirque-3.7-global"
    g37["mlp"]["mondrianConformal"] = bm
    Path("cirque-3.7-global-gpu.json").write_text(
        json.dumps(g37, separators=(",", ":")), encoding="utf-8"
    )
    ex._build_preds_df(ev_v7, g37["mlp"]).to_parquet("preds_global_g37_v7.parquet", index=False)

    s4_36, s4_37 = _eval_global(ev_v4, g36["mlp"]), _eval_global(ev_v4, g37["mlp"])
    s5_36, s5_37 = _eval_global(ev_v5, g36["mlp"]), _eval_global(ev_v5, g37["mlp"])
    s6_36, s6_37 = _eval_global(ev_v6, g36["mlp"]), _eval_global(ev_v6, g37["mlp"])
    s7_36, s7_37 = _eval_global(ev_v7, g36["mlp"]), _eval_global(ev_v7, g37["mlp"])
    g_report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "edges": g_edges,
        "artifact_kb": round(Path("cirque-3.7-global-gpu.json").stat().st_size / 1024.0, 2),
        "gate_passed": (
            s4_37["crps_cm"] < s4_36["crps_cm"]
            and s5_37["crps_cm"] < s5_36["crps_cm"]
            and s6_37["crps_cm"] < s6_36["crps_cm"]
            and s7_37["crps_cm"] < s7_36["crps_cm"]
            and 0.78 <= s4_37["coverage_80pct"] <= 0.83
            and 0.78 <= s5_37["coverage_80pct"] <= 0.83
            and 0.78 <= s6_37["coverage_80pct"] <= 0.83
            and 0.78 <= s7_37["coverage_80pct"] <= 0.83
        ),
        "v4": {"cirque_3_6_global": s4_36, "cirque_3_7_global": s4_37},
        "v5": {"cirque_3_6_global": s5_36, "cirque_3_7_global": s5_37},
        "v6": {"cirque_3_6_global": s6_36, "cirque_3_7_global": s6_37},
        "v7": {"cirque_3_6_global": s7_36, "cirque_3_7_global": s7_37},
    }
    Path("scientific_benchmark_global_c37.json").write_text(
        json.dumps(g_report, indent=2), encoding="utf-8"
    )
    print("GLOBAL 3.7:", json.dumps(g_report, indent=2), flush=True)

    # 2. CONUS-MH 3.6 (8bin_mh)
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh35 = json.loads(Path("cirque-3.5-conus-mh-gpu.json").read_text(encoding="utf-8"))
    mh_v3 = p8.build_multihorizon_hrrr_dataset(v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)
    cal_mh = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    xm_cal = se.extract_14_feature_matrix(cal_mh)
    ym_cal = np.maximum(0.0, cal_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    qm_cal_raw = se.evaluate_exported_mlp(xm_cal, mh35["mlp"], apply_conformal=False)

    mh_edges = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    bm2 = se.fit_mondrian_conformal(
        qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.20
    )
    hm2 = se.fit_mondrian_conformal(
        qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.12
    )
    bm2["lowerOffsetsCm"][-2:] = hm2["lowerOffsetsCm"][-2:]
    bm2["upperOffsetsCm"][-2:] = hm2["upperOffsetsCm"][-2:]

    mh36 = copy.deepcopy(mh35)
    mh36["version"] = "cirque-3.6-conus-mh"
    mh36["mlp"]["mondrianConformal"] = bm2
    Path("cirque-3.6-conus-mh-gpu.json").write_text(
        json.dumps(mh36, separators=(",", ":")), encoding="utf-8"
    )
    ex._build_preds_df(ev_mh, mh36["mlp"]).to_parquet("preds_conus_mh_c36.parquet", index=False)

    smh_35 = mh31._eval_conus(ev_mh, mh35["mlp"])
    smh_36 = mh31._eval_conus(ev_mh, mh36["mlp"])
    by_h_36 = {
        f"{h}h": mh31._eval_conus(ev_mh[ev_mh["horizon_hours"] == h], mh36["mlp"])
        for h in (24, 48, 72)
    }
    xm_ev = se.extract_14_feature_matrix(ev_mh)
    ym_ev = np.maximum(0.0, ev_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    q35 = se.evaluate_exported_mlp(xm_ev, mh35["mlp"], apply_conformal=True)
    q36 = se.evaluate_exported_mlp(xm_ev, mh36["mlp"], apply_conformal=True)
    c35 = se.per_sample_crps_quantiles(ym_ev, q35[:, 0], q35[:, 1], q35[:, 2])
    c36 = se.per_sample_crps_quantiles(ym_ev, q36[:, 0], q36[:, 1], q36[:, 2])
    dm = se.diebold_mariano_clustered(c36, c35, ev_mh["date"].astype(str).to_numpy())
    mh_report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "edges": mh_edges,
        "artifact_kb": round(Path("cirque-3.6-conus-mh-gpu.json").stat().st_size / 1024.0, 2),
        "promote": (
            smh_36["crps_cm"] < smh_35["crps_cm"] and 0.78 <= smh_36["coverage_80pct"] <= 0.83
        ),
        "overall": {"cirque_3_5_conus_mh": smh_35, "cirque_3_6_conus_mh": smh_36},
        "by_horizon_3_6": by_h_36,
        "dm_vs_c35": dm,
    }
    Path("scientific_benchmark_conus_mh_c36.json").write_text(
        json.dumps(mh_report, indent=2), encoding="utf-8"
    )
    print("CONUS-MH 3.6:", json.dumps(mh_report, indent=2), flush=True)


if __name__ == "__main__":
    main()
