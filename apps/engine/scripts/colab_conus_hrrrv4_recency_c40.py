#!/usr/bin/env python3
"""Colab T4 GPU: HRRRv4-era recency weighting (season >= 2021 = 1.0, <2021 = w_old) on CONUS."""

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

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _weighted_pinball(preds: torch.Tensor, target: torch.Tensor, w: torch.Tensor) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9], device=preds.device, dtype=preds.dtype).view(1, 3)
    err = target.unsqueeze(1) - preds
    loss = torch.maximum(qs * err, (qs - 1.0) * err)
    return torch.sum(loss * w.unsqueeze(1)) / (torch.sum(w) * 3.0)


def _train_recency_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    weights: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    epochs: int = 100,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=5e-4)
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
            loss = 0.92 * _weighted_pinball(preds, yb, wb) + 0.08 * huber(preds, tb)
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
    champ = json.loads(Path("cirque-3.9-conus-gpu.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    y_tr = np.maximum(0.0, tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    seasons = tr_conus["season"].to_numpy(dtype=np.int64)
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b50 = 0.50 * q_res + 0.50 * q_dir
    q_b50.sort(axis=1)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for w_old in (0.60, 0.80):
        tag = f"recent23_wold{w_old:.2f}"
        w_vec = np.where(seasons >= 2023, 1.0, w_old)
        for seed in (42, 314, 777, 1337):
            mlp_dict, val_pinball = _train_recency_gpu(
                x_tr_14, y_tr, q_b50, w_vec, x_cal, y_cal, seed=seed
            )
            print(f"  [{tag}] seed={seed} cal={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    bm = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.08
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    best_mlp["mondrianConformal"] = bm

    model_c40 = copy.deepcopy(champ)
    model_c40["version"] = "cirque-3.10-conus"
    model_c40["mlp"] = best_mlp
    Path("cirque-3.10-conus-recency.json").write_text(
        json.dumps(model_c40, separators=(",", ":")), encoding="utf-8"
    )

    q_c39 = se.evaluate_exported_mlp(x_ev, champ["mlp"], apply_conformal=True)
    q_c40 = se.evaluate_exported_mlp(x_ev, model_c40["mlp"], apply_conformal=True)
    s39 = se.compute_skill_summary(y_ev, q_c39)
    s40 = se.compute_skill_summary(y_ev, q_c40)
    heavy_c40 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c40[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c40[y_ev >= 30.0, 2])
        )
    )
    promote = (
        s40["crps_cm"] < s39["crps_cm"]
        and 0.78 <= s40["coverage_80pct"] <= 0.83
        and heavy_c40 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.10-conus-recency.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "cirque_3_9_conus": s39,
        "cirque_3_10_conus": {**s40, "heavy_ge30cm_cov": round(heavy_c40, 4)},
    }
    Path("scientific_benchmark_conus_recency_c40.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
