#!/usr/bin/env python3
"""Fast Colab check: NWP-snowfall Mondrian conformal on CONUS 3.7 and CONUS-MH 3.4."""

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

import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")

    # 1. CONUS 3.7 with [-3:] heavy widening on nwp_snow_cm
    c37 = json.loads(Path("cirque-3.7-conus-gpu.json").read_text(encoding="utf-8"))
    cal_c = v3[v3["season"] == 2025].reset_index(drop=True)
    ev_c = df_26.reset_index(drop=True)
    xc_cal = se.extract_14_feature_matrix(cal_c)
    yc_cal = np.maximum(0.0, cal_c["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_ev = se.extract_14_feature_matrix(ev_c)
    yc_ev = np.maximum(0.0, ev_c["obs_snow_cm"].to_numpy(dtype=np.float64))
    qc_cal_raw = se.evaluate_exported_mlp(xc_cal, c37["mlp"], apply_conformal=False)

    for edges in ([4.0, 10.0, 18.0, 30.0, 50.0], [8.0, 20.0, 40.0, 65.0]):
        for k_tail in (2, 3):
            for ha in (0.12, 0.11, 0.10):
                cand = copy.deepcopy(c37)
                bm = se.fit_mondrian_conformal(
                    qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
                )
                hm = se.fit_mondrian_conformal(
                    qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
                )
                bm["lowerOffsetsCm"][-k_tail:] = hm["lowerOffsetsCm"][-k_tail:]
                bm["upperOffsetsCm"][-k_tail:] = hm["upperOffsetsCm"][-k_tail:]
                cand["mlp"]["mondrianConformal"] = bm
                s_cal = se.compute_skill_summary(
                    yc_cal, se.evaluate_exported_mlp(xc_cal, cand["mlp"], apply_conformal=True)
                )
                q_ev = se.evaluate_exported_mlp(xc_ev, cand["mlp"], apply_conformal=True)
                s_ev = se.compute_skill_summary(yc_ev, q_ev)
                hv = float(
                    np.mean(
                        (yc_ev[yc_ev >= 30.0] >= q_ev[yc_ev >= 30.0, 0])
                        & (yc_ev[yc_ev >= 30.0] <= q_ev[yc_ev >= 30.0, 2])
                    )
                )
                print(
                    f"CONUS edges={edges} tail={k_tail} ha={ha} cal={s_cal['crps_cm']} "
                    f"ev={s_ev['crps_cm']} cov={s_ev['coverage_80pct']} heavy={hv:.4f}",
                    flush=True,
                )

    # 2. CONUS-MH 3.4 with nwp_snow_cm Mondrian
    mh34 = json.loads(Path("cirque-3.4-conus-mh.json").read_text(encoding="utf-8"))
    mh_v3 = p8.build_multihorizon_hrrr_dataset(v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)
    cal_mh = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)
    xm_cal = se.extract_14_feature_matrix(cal_mh)
    ym_cal = np.maximum(0.0, cal_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    qm_cal_raw = se.evaluate_exported_mlp(xm_cal, mh34["mlp"], apply_conformal=False)
    print(f"CONUS-MH 3.4 baseline: {mh31._eval_conus(ev_mh, mh34['mlp'])}", flush=True)

    for edges in ([4.0, 10.0, 18.0, 30.0, 50.0], [8.0, 20.0, 40.0, 65.0]):
        for fidx in (0, 2):
            cand = copy.deepcopy(mh34)
            bm = se.fit_mondrian_conformal(
                qm_cal_raw, ym_cal, xm_cal[:, fidx], bin_edges=edges, feature_index=fidx, alpha=0.20
            )
            hm = se.fit_mondrian_conformal(
                qm_cal_raw, ym_cal, xm_cal[:, fidx], bin_edges=edges, feature_index=fidx, alpha=0.12
            )
            bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
            bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
            cand["mlp"]["mondrianConformal"] = bm
            s_cal = mh31._eval_conus(cal_mh, cand["mlp"])
            s_ev = mh31._eval_conus(ev_mh, cand["mlp"])
            print(
                f"MH fidx={fidx} edges={edges} cal={s_cal['crps_cm']} "
                f"ev={s_ev['crps_cm']} cov={s_ev['coverage_80pct']}",
                flush=True,
            )


if __name__ == "__main__":
    main()
