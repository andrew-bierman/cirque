#!/usr/bin/env python3
"""Fast Colab check: 6-bin nwp_snow_cm Mondrian conformal on Cirque-3.8-Edge-CONUS."""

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

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    c38 = json.loads(Path("cirque-3.8-conus-reg.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    xc_cal = se.extract_14_feature_matrix(cal_conus)
    yc_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_ev = se.extract_14_feature_matrix(ev_conus)
    yc_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    qc_cal_raw = se.evaluate_exported_mlp(xc_cal, c38["mlp"], apply_conformal=False)
    qc_38 = se.evaluate_exported_mlp(xc_ev, c38["mlp"], apply_conformal=True)
    sc_38 = se.compute_skill_summary(yc_ev, qc_38)
    hc_38 = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= qc_38[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= qc_38[yc_ev >= 30.0, 2])
        )
    )

    edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    best_cand = None
    for ha in (0.09, 0.08, 0.07):
        cand = copy.deepcopy(c38)
        cand["version"] = "cirque-3.9-conus"
        bm = se.fit_mondrian_conformal(
            qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
        )
        hm = se.fit_mondrian_conformal(
            qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
        cand["mlp"]["mondrianConformal"] = bm
        q_cal_chk = se.evaluate_exported_mlp(xc_cal, cand["mlp"], apply_conformal=True)
        cal_heavy = float(
            np.mean(
                (yc_cal[yc_cal >= 30.0] >= q_cal_chk[yc_cal >= 30.0, 0])
                & (yc_cal[yc_cal >= 30.0] <= q_cal_chk[yc_cal >= 30.0, 2])
            )
        )
        q_ev_chk = se.evaluate_exported_mlp(xc_ev, cand["mlp"], apply_conformal=True)
        ev_s = se.compute_skill_summary(yc_ev, q_ev_chk)
        ev_heavy = float(
            np.mean(
                (yc_ev[yc_ev >= 30.0] >= q_ev_chk[yc_ev >= 30.0, 0])
                & (yc_ev[yc_ev >= 30.0] <= q_ev_chk[yc_ev >= 30.0, 2])
            )
        )
        print(
            f"ha={ha} cal_heavy={cal_heavy:.4f} ev_crps={ev_s['crps_cm']} "
            f"ev_cov={ev_s['coverage_80pct']} ev_heavy={ev_heavy:.4f}",
            flush=True,
        )
        if best_cand is None and cal_heavy >= 0.415:
            best_cand = (ha, cand, ev_s, ev_heavy)

    if best_cand is not None:
        ha, cand, ev_s, ev_heavy = best_cand
        Path("cirque-3.9-conus-gpu.json").write_text(
            json.dumps(cand, separators=(",", ":")), encoding="utf-8"
        )
        dates = ev_conus["date"].astype(str).to_numpy()
        c38_crps = se.per_sample_crps_quantiles(yc_ev, qc_38[:, 0], qc_38[:, 1], qc_38[:, 2])
        q39 = se.evaluate_exported_mlp(xc_ev, cand["mlp"], apply_conformal=True)
        c39_crps = se.per_sample_crps_quantiles(yc_ev, q39[:, 0], q39[:, 1], q39[:, 2])
        dm = se.diebold_mariano_clustered(c39_crps, c38_crps, dates)
        report = {
            "generated_at": datetime.now(UTC).isoformat(),
            "edges": edges,
            "heavy_alpha": ha,
            "artifact_kb": round(Path("cirque-3.9-conus-gpu.json").stat().st_size / 1024.0, 2),
            "promote": (
                ev_s["crps_cm"] < sc_38["crps_cm"]
                and 0.78 <= ev_s["coverage_80pct"] <= 0.83
                and ev_heavy >= 0.40
            ),
            "cirque_3_8_conus": {**sc_38, "heavy_ge30cm_cov": round(hc_38, 4)},
            "cirque_3_9_conus": {**ev_s, "heavy_ge30cm_cov": round(ev_heavy, 4), "dm_vs_c38": dm},
        }
        Path("scientific_benchmark_conus_c39.json").write_text(
            json.dumps(report, indent=2), encoding="utf-8"
        )
        print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
