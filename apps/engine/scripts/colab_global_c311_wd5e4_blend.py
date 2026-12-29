#!/usr/bin/env python3
"""Colab T4 GPU: Global wd=5e-4 on 50/50 uni+rec teacher & b50/b70 + lr=1.5e-3 sweep."""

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

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_global_c310_mondrian_wd as g310  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    g310_art = json.loads(Path("cirque-3.10-global-gpu.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")

    tr_g = v7[v7["season"] <= 2023].reset_index(drop=True)
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    seasons = tr_g["season"].to_numpy(dtype=np.int64)
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    splits = {
        k: (
            se.extract_14_feature_matrix(df),
            np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64)),
        )
        for k, df in (("v4", ev_v4), ("v5", ev_v5), ("v6", ev_v6), ("v7", ev_v7))
    }
    dates_v7 = ev_v7["date"].astype(str).to_numpy()
    edges_g = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]

    b_res = g310._eval_splits(g310_art["mlp"], splits)
    q310_v7 = se.evaluate_exported_mlp(splits["v7"][0], g310_art["mlp"], apply_conformal=True)
    crps310_v7 = se.per_sample_crps_quantiles(
        splits["v7"][1], q310_v7[:, 0], q310_v7[:, 1], q310_v7[:, 2]
    )
    print(
        f"Baseline g310: v4={b_res['v4']['crps_cm']} v5={b_res['v5']['crps_cm']} "
        f"v7={b_res['v7']['crps_cm']} cov={b_res['v7']['coverage_80pct']}",
        flush=True,
    )

    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b50 = np.sort(0.50 * q_res + 0.50 * q_dir, axis=1)
    q_b70 = np.sort(0.70 * q_res + 0.30 * q_dir, axis=1)

    teacher_cfgs: list[tuple[str, np.ndarray]] = [("b50_uni", q_b50), ("b70_uni", q_b70)]
    rec_res_p = Path("teacher_res_3fam_rec20_w70.npy")
    rec_dir_p = Path("teacher_dir_3fam_rec20_w70.npy")
    if rec_res_p.is_file() and rec_dir_p.is_file():
        q_r_res = np.load(rec_res_p, allow_pickle=False)
        q_r_dir = np.load(rec_dir_p, allow_pickle=False)
        q_b60_uni = np.sort(0.60 * q_res + 0.40 * q_dir, axis=1)
        q_b60_rec = np.sort(0.60 * q_r_res + 0.40 * q_r_dir, axis=1)
        q_blend50 = np.sort(0.50 * q_b60_uni + 0.50 * q_b60_rec, axis=1)
        teacher_cfgs.append(("blend50_uni_rec", q_blend50))

    w_vec = np.where(seasons >= 2020, 1.0, 0.70)
    best_v5 = float(b_res["v5"]["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_splits: dict[str, dict[str, Any]] | None = None
    best_dm: dict[str, Any] | None = None

    for t_name, q_t in teacher_cfgs:
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 42
        for seed in (42, 314, 777, 1337):
            mlp_d, val_p = g310._train_global_wd_gpu(
                x_tr_14, y_tr, q_t, w_vec, x_cal, y_cal, seed=seed, wd=5e-4
            )
            print(f"  [{t_name}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_d
                b_seed = seed
        assert b_mlp is not None
        cand_mlp = g310._apply_mondrian(b_mlp, x_cal, y_cal, edges_g, 0.20)
        res = g310._eval_splits(cand_mlp, splits)
        q_v7 = se.evaluate_exported_mlp(splits["v7"][0], cand_mlp, apply_conformal=True)
        dm = se.diebold_mariano_clustered(
            se.per_sample_crps_quantiles(splits["v7"][1], q_v7[:, 0], q_v7[:, 1], q_v7[:, 2]),
            crps310_v7,
            dates_v7,
        )
        print(
            f"  [{t_name}_s{b_seed}] v4={res['v4']['crps_cm']} v5={res['v5']['crps_cm']} "
            f"v7={res['v7']['crps_cm']} cov={res['v7']['coverage_80pct']} dm={dm['dm_stat']}",
            flush=True,
        )
        beats_all = (
            res["v4"]["crps_cm"] <= b_res["v4"]["crps_cm"]
            and res["v5"]["crps_cm"] < best_v5
            and res["v6"]["crps_cm"] < b_res["v6"]["crps_cm"]
            and res["v7"]["crps_cm"] <= b_res["v7"]["crps_cm"]
            and 0.79 <= res["v7"]["coverage_80pct"] <= 0.83
            and dm["dm_stat"] < 0.0
        )
        if beats_all:
            best_v5 = float(res["v5"]["crps_cm"])
            best_tag = f"{t_name}_s{b_seed}"
            best_mlp = cand_mlp
            best_splits = res
            best_dm = dm

    promote = best_mlp is not None and best_v5 < float(b_res["v5"]["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_g310": b_res,
        "promote_vs_g310": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_splits is not None and best_dm is not None:
        art = copy.deepcopy(g310_art)
        art["version"] = "cirque-3.11-global"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.11-global-gpu.json").write_text(raw, encoding="utf-8")
        q_v7 = se.evaluate_exported_mlp(splits["v7"][0], best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates_v7,
                "obs_snow_cm": splits["v7"][1],
                "q10_cm": q_v7[:, 0],
                "q50_cm": q_v7[:, 1],
                "q90_cm": q_v7[:, 2],
            }
        ).to_parquet("preds_global_g311_v7.parquet", index=False)
        report["candidate_g311"] = best_splits
        report["dm_v7_vs_g310"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("global_g311_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
