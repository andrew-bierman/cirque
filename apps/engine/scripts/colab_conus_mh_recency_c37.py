#!/usr/bin/env python3
"""Colab T4 GPU: season >= 2023 recency weighting (w_old=0.75, 0.85) on CONUS-MH."""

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
import torch.nn as nn

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_hrrrv4_recency_c40 as rec  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _train_mh_recency_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    weights: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    epochs: int = 120,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    w_t = torch.tensor(weights, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = c35.DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=1.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t, w_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb, wb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.65 * rec._weighted_pinball(preds, yb, wb) + 0.35 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(c35._pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 16:
                break

    mlp_cpu = c35.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c35._export_mlp(mlp_cpu, mean_x, std_x), best_val


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ_mh = json.loads(Path("cirque-3.6-conus-mh-gpu.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    seasons = tr_df["season"].to_numpy(dtype=np.int64)
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_mh_res_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_mh_dir_3fam.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for w_old in (0.75, 0.85):
        tag = f"mh_recent23_wold{w_old:.2f}"
        w_vec = np.where(seasons >= 2023, 1.0, w_old)
        for seed in (42, 314, 777, 1337):
            mlp_dict, val_pinball = _train_mh_recency_gpu(
                x_tr_14, y_tr, q_b60, w_vec, x_cal_14, y_cal, seed=seed
            )
            print(f"  [{tag}] seed={seed} cal={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    cal_preds = se.evaluate_exported_mlp(x_cal_14, best_mlp, apply_conformal=False)
    mh_edges = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    bm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=mh_edges, feature_index=0, alpha=0.12
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    best_mlp["mondrianConformal"] = bm

    model_mh = copy.deepcopy(champ_mh)
    model_mh["version"] = "cirque-3.7-conus-mh"
    model_mh["mlp"] = best_mlp
    Path("cirque-3.7-conus-mh-recency.json").write_text(
        json.dumps(model_mh, separators=(",", ":")), encoding="utf-8"
    )

    smh_36 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    smh_37 = mh31._eval_conus(ev_mh, model_mh["mlp"])
    promote_mh = (
        smh_37["crps_cm"] < smh_36["crps_cm"] and 0.78 <= smh_37["coverage_80pct"] <= 0.83
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.7-conus-mh-recency.json").stat().st_size / 1024.0, 2),
        "promote_mh_vs_c36": promote_mh,
        "holdout_mh": {"cirque_3_6_conus_mh": smh_36, "cirque_3_7_conus_mh": smh_37},
    }
    Path("scientific_benchmark_conus_mh_recency_c37.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
