#!/usr/bin/env python3
"""Colab check: ha=0.16/0.18/0.20 on Global 3.8 -> 3.9 and CONUS-MH 3.6 -> 3.7."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pandas as pd

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_export_holdout_preds as ex  # noqa: E402
import colab_global_recency_c38 as rec38  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    # 1. Global 3.8 -> 3.9
    g38 = json.loads(Path("cirque-3.8-global-recency.json").read_text(encoding="utf-8"))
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
    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g38["mlp"], apply_conformal=False)
    g_edges = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]

    best_ha = 0.16
    best_cal = float("inf")
    best_g39 = None
    for ha in (0.16, 0.18, 0.20):
        cand = copy.deepcopy(g38)
        cand["version"] = "cirque-3.9-global"
        bm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=g_edges, feature_index=0, alpha=0.20
        )
        hm = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, 0], bin_edges=g_edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = bm
        s_cal = rec38._eval_split(cal_g, cand["mlp"])
        s_v5 = rec38._eval_split(ev_v5, cand["mlp"])
        print(
            f"Global ha={ha} cal={s_cal['crps_cm']} v5={s_v5['crps_cm']} "
            f"cov5={s_v5['coverage_80pct']}",
            flush=True,
        )
        if s_cal["crps_cm"] < best_cal:
            best_cal = s_cal["crps_cm"]
            best_ha = ha
            best_g39 = cand

    assert best_g39 is not None
    Path("cirque-3.9-global-gpu.json").write_text(
        json.dumps(best_g39, separators=(",", ":")), encoding="utf-8"
    )
    ex._build_preds_df(ev_v7, best_g39["mlp"]).to_parquet(
        "preds_global_g39_v7.parquet", index=False
    )

    ev = rec38._eval_split
    s4_38, s4_39 = ev(ev_v4, g38["mlp"]), ev(ev_v4, best_g39["mlp"])
    s5_38, s5_39 = ev(ev_v5, g38["mlp"]), ev(ev_v5, best_g39["mlp"])
    s6_38, s6_39 = ev(ev_v6, g38["mlp"]), ev(ev_v6, best_g39["mlp"])
    s7_38, s7_39 = ev(ev_v7, g38["mlp"]), ev(ev_v7, best_g39["mlp"])
    g_report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "edges": g_edges,
        "heavy_alpha": best_ha,
        "artifact_kb": round(Path("cirque-3.9-global-gpu.json").stat().st_size / 1024.0, 2),
        "gate_passed": (
            s4_39["crps_cm"] < s4_38["crps_cm"]
            and s5_39["crps_cm"] < s5_38["crps_cm"]
            and s6_39["crps_cm"] < s6_38["crps_cm"]
            and s7_39["crps_cm"] < s7_38["crps_cm"]
            and 0.78 <= s4_39["coverage_80pct"] <= 0.83
            and 0.78 <= s5_39["coverage_80pct"] <= 0.83
            and 0.78 <= s6_39["coverage_80pct"] <= 0.83
            and 0.78 <= s7_39["coverage_80pct"] <= 0.83
        ),
        "v4": {"cirque_3_8_global": s4_38, "cirque_3_9_global": s4_39},
        "v5": {"cirque_3_8_global": s5_38, "cirque_3_9_global": s5_39},
        "v6": {"cirque_3_8_global": s6_38, "cirque_3_9_global": s6_39},
        "v7": {"cirque_3_8_global": s7_38, "cirque_3_9_global": s7_39},
    }
    Path("scientific_benchmark_global_c39.json").write_text(
        json.dumps(g_report, indent=2), encoding="utf-8"
    )
    print("GLOBAL 3.9:", json.dumps(g_report, indent=2), flush=True)

    # 2. Check CONUS-MH 3.6 with ha=0.13/0.14 (must keep cov >= 0.78!)
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh36 = json.loads(Path("cirque-3.6-conus-mh-gpu.json").read_text(encoding="utf-8"))
    mh_v3 = p8.build_multihorizon_hrrr_dataset(v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)
    cal_mh = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)
    xm_cal = se.extract_14_feature_matrix(cal_mh)
    ym_cal = np.maximum(0.0, cal_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    qm_cal_raw = se.evaluate_exported_mlp(xm_cal, mh36["mlp"], apply_conformal=False)
    mh_edges = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    for ha in (0.13, 0.14):
        cand = copy.deepcopy(mh36)
        bm = se.fit_mondrian_conformal(
            qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.20
        )
        hm = se.fit_mondrian_conformal(
            qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=mh_edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = bm
        s_ev = mh31._eval_conus(ev_mh, cand["mlp"])
        print(f"MH ha={ha} ev={s_ev['crps_cm']} cov={s_ev['coverage_80pct']}", flush=True)


if __name__ == "__main__":
    main()
