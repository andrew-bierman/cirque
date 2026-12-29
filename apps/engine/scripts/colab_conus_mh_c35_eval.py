#!/usr/bin/env python3
"""Colab check: full evaluation of Cirque-3.5-Edge-CONUS-MH (6-bin nwp_snow_cm Mondrian)."""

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
    mh34 = json.loads(Path("cirque-3.4-conus-mh.json").read_text(encoding="utf-8"))

    mh_v3 = p8.build_multihorizon_hrrr_dataset(v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)
    cal_mh = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    xm_cal = se.extract_14_feature_matrix(cal_mh)
    ym_cal = np.maximum(0.0, cal_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    qm_cal_raw = se.evaluate_exported_mlp(xm_cal, mh34["mlp"], apply_conformal=False)

    edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    bm = se.fit_mondrian_conformal(
        qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        qm_cal_raw, ym_cal, xm_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.12
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]

    mh35 = copy.deepcopy(mh34)
    mh35["version"] = "cirque-3.5-conus-mh"
    mh35["mlp"]["mondrianConformal"] = bm
    Path("cirque-3.5-conus-mh-gpu.json").write_text(
        json.dumps(mh35, separators=(",", ":")), encoding="utf-8"
    )

    smh_34 = mh31._eval_conus(ev_mh, mh34["mlp"])
    smh_35 = mh31._eval_conus(ev_mh, mh35["mlp"])
    by_h_34 = {
        f"{h}h": mh31._eval_conus(ev_mh[ev_mh["horizon_hours"] == h], mh34["mlp"])
        for h in (24, 48, 72)
    }
    by_h_35 = {
        f"{h}h": mh31._eval_conus(ev_mh[ev_mh["horizon_hours"] == h], mh35["mlp"])
        for h in (24, 48, 72)
    }
    xm_ev = se.extract_14_feature_matrix(ev_mh)
    ym_ev = np.maximum(0.0, ev_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    q34 = se.evaluate_exported_mlp(xm_ev, mh34["mlp"], apply_conformal=True)
    q35 = se.evaluate_exported_mlp(xm_ev, mh35["mlp"], apply_conformal=True)
    c34 = se.per_sample_crps_quantiles(ym_ev, q34[:, 0], q34[:, 1], q34[:, 2])
    c35 = se.per_sample_crps_quantiles(ym_ev, q35[:, 0], q35[:, 1], q35[:, 2])
    dm = se.diebold_mariano_clustered(c35, c34, ev_mh["date"].astype(str).to_numpy())

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "artifact_kb": round(Path("cirque-3.5-conus-mh-gpu.json").stat().st_size / 1024.0, 2),
        "promote": (
            smh_35["crps_cm"] < smh_34["crps_cm"] and 0.78 <= smh_35["coverage_80pct"] <= 0.83
        ),
        "overall": {"cirque_3_4_conus_mh": smh_34, "cirque_3_5_conus_mh": smh_35},
        "by_horizon": {"cirque_3_4_conus_mh": by_h_34, "cirque_3_5_conus_mh": by_h_35},
        "dm_vs_c34": dm,
    }
    Path("scientific_benchmark_conus_mh_c35.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
