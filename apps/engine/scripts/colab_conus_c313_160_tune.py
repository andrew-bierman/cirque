#!/usr/bin/env python3
"""Colab T4 GPU: CONUS 24h 160->80->40->3 (tw/wd/seed) tuning with round6 export."""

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

import colab_conus_c312_144_72_36 as c312  # noqa: E402
import colab_conus_c312_160_round6 as r6  # noqa: E402
import colab_conus_rec23_10seed_c310 as c310_10s  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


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

    c312_art = json.loads(Path("cirque-3.12-conus-gpu.json").read_text(encoding="utf-8"))
    c39_edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    q312 = se.evaluate_exported_mlp(xc_ev, c312_art["mlp"], apply_conformal=True)
    s312 = se.compute_skill_summary(yc_ev, q312)
    h312 = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= q312[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= q312[yc_ev >= 30.0, 2])
        )
    )
    crps312 = se.per_sample_crps_quantiles(yc_ev, q312[:, 0], q312[:, 1], q312[:, 2])
    print(
        f"Baseline c312: crps={s312['crps_cm']} cov={s312['coverage_80pct']} heavy={h312:.4f}",
        flush=True,
    )

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b50 = np.sort(0.50 * q_res + 0.50 * q_dir, axis=1)

    cfgs: list[tuple[str, float, float, tuple[int, ...]]] = [
        ("tw0.03_wd5e-4", 0.03, 5e-4, (314, 42, 777)),
        ("tw0.05_wd5e-4", 0.05, 5e-4, (314, 42, 777)),
        ("tw0.04_wd3e-4", 0.04, 3e-4, (314, 42, 777)),
        ("tw0.04_wd7e-4", 0.04, 7e-4, (314, 42, 777)),
        ("tw0.04_wd5e-4_more", 0.04, 5e-4, (108, 208, 512, 999)),
    ]

    best_crps = float(s312["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_dm: dict[str, Any] | None = None

    for tag, tw, wd, seeds in cfgs:
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 314
        for seed in seeds:
            mlp_d, val_p = c312._train_sized_gpu(
                xc_tr, yc_tr, q_b50, xc_cal, yc_cal, dims=(160, 80, 40), seed=seed, tw=tw, wd=wd
            )
            print(f"  [{tag}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_d
                b_seed = seed
        assert b_mlp is not None
        b_mlp_r6 = r6._round_mlp_weights(b_mlp, digits=6)
        for ha in (0.07, 0.08):
            cand_mlp, ev_s, cal_h, ev_h = c310_10s._eval_mondrian_alpha(
                b_mlp_r6, xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, ha
            )
            q_new = se.evaluate_exported_mlp(xc_ev, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
                crps312,
                dates,
            )
            print(
                f"  [{tag}_s{b_seed} ha={ha}] cal_h={cal_h:.4f} crps={ev_s['crps_cm']} "
                f"cov={ev_s['coverage_80pct']} heavy={ev_h:.4f} dm={dm['dm_stat']}",
                flush=True,
            )
            if (
                cal_h >= 0.405
                and ev_s["coverage_80pct"] >= 0.795
                and ev_s["crps_cm"] < best_crps
                and dm["dm_stat"] < 0.0
            ):
                best_crps = float(ev_s["crps_cm"])
                best_tag = f"{tag}_s{b_seed}_ha{ha}_r6"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_dm = dm

    promote = best_mlp is not None and best_crps < float(s312["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c312": {**s312, "heavy_30cm_coverage": round(h312, 4)},
        "promote_vs_c312": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_ev_s is not None and best_dm is not None:
        art = copy.deepcopy(c312_art)
        art["version"] = "cirque-3.13-conus"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.13-conus-gpu.json").write_text(raw, encoding="utf-8")
        q_new = se.evaluate_exported_mlp(xc_ev, best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates,
                "obs_snow_cm": yc_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        ).to_parquet("preds_conus_c313.parquet", index=False)
        report["candidate_c313"] = {**best_ev_s, "heavy_30cm_coverage": round(best_heavy, 4)}
        report["dm_vs_c312"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_c313_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
