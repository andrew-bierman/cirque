#!/usr/bin/env python3
"""Fast Colab check: finer Mondrian conformal bin edges on Cirque-3.7-CONUS & Cirque-3.5-Global."""

from __future__ import annotations

import copy
import json
import os
import sys
import tarfile
from pathlib import Path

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


def main() -> None:
    # 1. CONUS 3.7
    c37 = json.loads(Path("cirque-3.7-conus-gpu.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_cal_raw = se.evaluate_exported_mlp(x_cal, c37["mlp"], apply_conformal=False)
    base_ev = se.compute_skill_summary(
        y_ev, se.evaluate_exported_mlp(x_ev, c37["mlp"], apply_conformal=True)
    )
    print(f"CONUS c37 baseline: {base_ev}", flush=True)

    edge_candidates = [
        ("5bin_default", [8.0, 20.0, 40.0, 65.0], 2),
        ("6bin_swe", [5.0, 12.0, 22.0, 38.0, 60.0], 2),
        ("7bin_swe", [4.0, 10.0, 18.0, 28.0, 42.0, 65.0], 2),
        ("8bin_swe", [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 65.0], 2),
        ("6bin_nwp_snow", [4.0, 10.0, 18.0, 30.0, 50.0], 0),
    ]
    for name, edges, fidx in edge_candidates:
        for heavy_alpha in (0.12, 0.11, 0.10):
            cand = copy.deepcopy(c37)
            base_m = se.fit_mondrian_conformal(
                q_cal_raw, y_cal, x_cal[:, fidx], bin_edges=edges, feature_index=fidx, alpha=0.20
            )
            heavy_m = se.fit_mondrian_conformal(
                q_cal_raw,
                y_cal,
                x_cal[:, fidx],
                bin_edges=edges,
                feature_index=fidx,
                alpha=heavy_alpha,
            )
            base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
            base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
            cand["mlp"]["mondrianConformal"] = base_m
            q_cal_chk = se.evaluate_exported_mlp(x_cal, cand["mlp"], apply_conformal=True)
            cal_s = se.compute_skill_summary(y_cal, q_cal_chk)
            q_ev_chk = se.evaluate_exported_mlp(x_ev, cand["mlp"], apply_conformal=True)
            ev_s = se.compute_skill_summary(y_ev, q_ev_chk)
            heavy_ev = float(
                np.mean(
                    (y_ev[y_ev >= 30.0] >= q_ev_chk[y_ev >= 30.0, 0])
                    & (y_ev[y_ev >= 30.0] <= q_ev_chk[y_ev >= 30.0, 2])
                )
            )
            print(
                f"  [{name} ha={heavy_alpha}] cal_crps={cal_s['crps_cm']} "
                f"ev_crps={ev_s['crps_cm']} cov={ev_s['coverage_80pct']} heavy={heavy_ev:.4f}",
                flush=True,
            )

    # 2. Global 3.5
    g35 = json.loads(Path("cirque-3.5-global-gpu.json").read_text(encoding="utf-8"))
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    xg_cal = se.extract_14_feature_matrix(cal_g)
    yg_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    xg_v5 = se.extract_14_feature_matrix(ev_v5)
    yg_v5 = np.maximum(0.0, ev_v5["obs_snow_cm"].to_numpy(dtype=np.float64))
    xg_v7 = se.extract_14_feature_matrix(ev_v7)
    yg_v7 = np.maximum(0.0, ev_v7["obs_snow_cm"].to_numpy(dtype=np.float64))

    qg_cal_raw = se.evaluate_exported_mlp(xg_cal, g35["mlp"], apply_conformal=False)
    b_v5 = se.compute_skill_summary(
        yg_v5, se.evaluate_exported_mlp(xg_v5, g35["mlp"], apply_conformal=True)
    )
    b_v7 = se.compute_skill_summary(
        yg_v7, se.evaluate_exported_mlp(xg_v7, g35["mlp"], apply_conformal=True)
    )
    print(f"Global g35 baseline v5={b_v5['crps_cm']} v7={b_v7['crps_cm']}", flush=True)
    for name, edges, fidx in edge_candidates:
        cand = copy.deepcopy(g35)
        base_m = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, fidx], bin_edges=edges, feature_index=fidx, alpha=0.20
        )
        heavy_m = se.fit_mondrian_conformal(
            qg_cal_raw, yg_cal, xg_cal[:, fidx], bin_edges=edges, feature_index=fidx, alpha=0.12
        )
        base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
        base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = base_m
        s_cal = se.compute_skill_summary(
            yg_cal, se.evaluate_exported_mlp(xg_cal, cand["mlp"], apply_conformal=True)
        )
        s_v5 = se.compute_skill_summary(
            yg_v5, se.evaluate_exported_mlp(xg_v5, cand["mlp"], apply_conformal=True)
        )
        s_v7 = se.compute_skill_summary(
            yg_v7, se.evaluate_exported_mlp(xg_v7, cand["mlp"], apply_conformal=True)
        )
        print(
            f"  [Global {name}] cal_crps={s_cal['crps_cm']} v5={s_v5['crps_cm']} "
            f"v7={s_v7['crps_cm']} cov5={s_v5['coverage_80pct']}",
            flush=True,
        )


if __name__ == "__main__":
    main()
