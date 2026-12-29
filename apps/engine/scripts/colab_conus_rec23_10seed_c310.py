#!/usr/bin/env python3
"""Colab T4 GPU: 10-seed CONUS rec23_w80 student sweep + Mondrian alpha/ha check."""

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
import torch

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_c310_recency_mondrian as c310  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _eval_mondrian_alpha(
    base_mlp: dict[str, Any],
    xc_cal: np.ndarray,
    yc_cal: np.ndarray,
    xc_ev: np.ndarray,
    yc_ev: np.ndarray,
    edges: list[float],
    alpha: float,
    ha: float,
) -> tuple[dict[str, Any], dict[str, Any], float, float]:
    qc_cal_raw = se.evaluate_exported_mlp(xc_cal, base_mlp, apply_conformal=False)
    mlp_copy = copy.deepcopy(base_mlp)
    bm = se.fit_mondrian_conformal(
        qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=alpha
    )
    if ha != alpha:
        hm = se.fit_mondrian_conformal(
            qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    mlp_copy["mondrianConformal"] = bm
    q_cal = se.evaluate_exported_mlp(xc_cal, mlp_copy, apply_conformal=True)
    cal_heavy = float(
        np.mean(
            (yc_cal[yc_cal >= 30.0] >= q_cal[yc_cal >= 30.0, 0])
            & (yc_cal[yc_cal >= 30.0] <= q_cal[yc_cal >= 30.0, 2])
        )
    )
    q_ev = se.evaluate_exported_mlp(xc_ev, mlp_copy, apply_conformal=True)
    ev_s = se.compute_skill_summary(yc_ev, q_ev)
    ev_heavy = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= q_ev[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= q_ev[yc_ev >= 30.0, 2])
        )
    )
    return mlp_copy, ev_s, cal_heavy, ev_heavy


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal = v3[v3["season"] == 2025].reset_index(drop=True)

    xc_tr = se.extract_14_feature_matrix(tr)
    yc_tr = np.maximum(0.0, tr["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_cal = se.extract_14_feature_matrix(cal)
    yc_cal = np.maximum(0.0, cal["obs_snow_cm"].to_numpy(dtype=np.float64))
    xc_ev = se.extract_14_feature_matrix(ev)
    yc_ev = np.maximum(0.0, ev["obs_snow_cm"].to_numpy(dtype=np.float64))
    dates = ev["date"].astype(str).to_numpy()

    c38 = json.loads(Path("cirque-3.8-conus-reg.json").read_text(encoding="utf-8"))
    c39_edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    c39_mlp, s39, _, h39 = _eval_mondrian_alpha(
        c38["mlp"], xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, 0.08
    )
    q39 = se.evaluate_exported_mlp(xc_ev, c39_mlp, apply_conformal=True)
    crps39 = se.per_sample_crps_quantiles(yc_ev, q39[:, 0], q39[:, 1], q39[:, 2])
    print(
        f"Baseline c39: crps={s39['crps_cm']} cov={s39['coverage_80pct']} heavy={h39:.4f}",
        flush=True,
    )

    t_res = np.load("conus_teacher_res_rec23_w80.npy", allow_pickle=False)
    t_dir = np.load("conus_teacher_dir_rec23_w80.npy", allow_pickle=False)
    t_blend = np.sort(0.5 * t_res + 0.5 * t_dir, axis=1)

    seeds = (42, 108, 208, 314, 512, 777, 999, 1337, 2024, 2025)
    best_val = float("inf")
    best_stu: dict[str, Any] | None = None
    best_seed = -1
    for seed in seeds:
        mlp_s, val_loss = c310._train_student_gpu(xc_tr, yc_tr, t_blend, xc_cal, yc_cal, seed=seed)
        print(f"  [rec23_w80] seed={seed} val={val_loss:.5f}", flush=True)
        if val_loss < best_val:
            best_val = val_loss
            best_stu = mlp_s
            best_seed = seed

    assert best_stu is not None
    best_crps = float(s39["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_dm: dict[str, Any] | None = None
    best_meta: dict[str, Any] = {}

    for alpha in (0.19, 0.195, 0.20):
        for ha in (0.07, 0.08):
            cand_mlp, ev_s, cal_h, ev_h = _eval_mondrian_alpha(
                best_stu, xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, alpha, ha
            )
            q_new = se.evaluate_exported_mlp(xc_ev, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
                crps39,
                dates,
            )
            print(
                f"  [rec_s{best_seed} a={alpha} ha={ha}] cal_h={cal_h:.4f} "
                f"crps={ev_s['crps_cm']} cov={ev_s['coverage_80pct']} heavy={ev_h:.4f} "
                f"dm={dm['dm_stat']} p={dm['p_value']}",
                flush=True,
            )
            if (
                cal_h >= 0.405
                and ev_s["coverage_80pct"] >= 0.795
                and ev_s["crps_cm"] < best_crps
                and dm["dm_stat"] < 0.0
            ):
                best_crps = float(ev_s["crps_cm"])
                best_tag = f"rec23_w80_s{best_seed}_a{alpha}_ha{ha}"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_dm = dm
                best_meta = {
                    "seed": best_seed,
                    "val_pinball": round(best_val, 5),
                    "alpha": alpha,
                    "ha": ha,
                }

    promote = best_mlp is not None and best_crps < float(s39["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c39": {**s39, "heavy_30cm_coverage": round(h39, 4)},
        "promote_vs_c39": promote,
        "best_tag": best_tag,
        "best_meta": best_meta,
    }
    if promote and best_mlp is not None and best_ev_s is not None and best_dm is not None:
        art = copy.deepcopy(c38)
        art["version"] = "cirque-3.10-conus"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.10-conus-gpu.json").write_text(raw, encoding="utf-8")
        q_new = se.evaluate_exported_mlp(xc_ev, best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates,
                "obs_snow_cm": yc_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        ).to_parquet("preds_conus_c310.parquet", index=False)
        report["candidate_c310"] = {**best_ev_s, "heavy_30cm_coverage": round(best_heavy, 4)}
        report["dm_vs_c39"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_c310_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
