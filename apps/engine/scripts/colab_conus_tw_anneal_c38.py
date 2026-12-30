#!/usr/bin/env python3
"""Colab T4 GPU: cosine teacher-weight annealing (tw_start -> tw_end) on CONUS b50."""

from __future__ import annotations

import copy
import json
import math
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


def _train_anneal_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    tw_start: float,
    tw_end: float,
    lr: float,
    epochs: int,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = c35.DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for epoch in range(epochs):
        progress = epoch / max(1, epochs - 1)
        tw = tw_end + 0.5 * (tw_start - tw_end) * (1.0 + math.cos(math.pi * progress))
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = (1.0 - tw) * c35._pinball_loss(preds, yb) + tw * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(c35._pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-5:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 24:
                break

    mlp_cpu = c35.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c35._export_mlp(mlp_cpu, mean_x, std_x), best_val


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.7-conus-gpu.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    y_tr = np.maximum(0.0, tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b50 = 0.50 * q_res + 0.50 * q_dir
    q_b50.sort(axis=1)

    schedules = [
        ("anneal_0.35_to_0.05", 0.35, 0.05),
        ("anneal_0.25_to_0.03", 0.25, 0.03),
        ("anneal_0.20_to_0.05", 0.20, 0.05),
        ("anneal_0.15_to_0.05", 0.15, 0.05),
    ]

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tw_s, tw_e in schedules:
        for seed in (42, 314, 777, 1337, 2025):
            mlp_dict, val_pinball = _train_anneal_gpu(
                x_tr_14,
                y_tr,
                q_b50,
                x_cal,
                y_cal,
                seed=seed,
                tw_start=tw_s,
                tw_end=tw_e,
                lr=2.0e-3,
                epochs=120,
            )
            print(f"  [{tag}] seed={seed} cal={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    selected_heavy_alpha = 0.12
    for candidate_alpha in (0.12, 0.11, 0.10):
        base_m = se.fit_mondrian_conformal(
            q_cal_raw,
            y_cal,
            x_cal[:, 2],
            bin_edges=[8.0, 20.0, 40.0, 65.0],
            feature_index=2,
            alpha=0.20,
        )
        heavy_m = se.fit_mondrian_conformal(
            q_cal_raw,
            y_cal,
            x_cal[:, 2],
            bin_edges=[8.0, 20.0, 40.0, 65.0],
            feature_index=2,
            alpha=candidate_alpha,
        )
        base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
        base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
        best_mlp["mondrianConformal"] = base_m
        q_cal_chk = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=True)
        cal_heavy = float(
            np.mean(
                (y_cal[y_cal >= 30.0] >= q_cal_chk[y_cal >= 30.0, 0])
                & (y_cal[y_cal >= 30.0] <= q_cal_chk[y_cal >= 30.0, 2])
            )
        )
        selected_heavy_alpha = candidate_alpha
        if cal_heavy >= 0.445:
            break

    model_c38 = copy.deepcopy(champ)
    model_c38["version"] = "cirque-3.8-conus"
    model_c38["mlp"] = best_mlp
    Path("cirque-3.8-conus-anneal.json").write_text(
        json.dumps(model_c38, separators=(",", ":")), encoding="utf-8"
    )

    q_c37 = se.evaluate_exported_mlp(x_ev, champ["mlp"], apply_conformal=True)
    q_c38 = se.evaluate_exported_mlp(x_ev, model_c38["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()
    c37_crps = se.per_sample_crps_quantiles(y_ev, q_c37[:, 0], q_c37[:, 1], q_c37[:, 2])
    c38_crps = se.per_sample_crps_quantiles(y_ev, q_c38[:, 0], q_c38[:, 1], q_c38[:, 2])
    s37 = se.compute_skill_summary(y_ev, q_c37)
    s38 = se.compute_skill_summary(y_ev, q_c38)
    heavy_c38 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c38[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c38[y_ev >= 30.0, 2])
        )
    )
    heavy_c37 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c37[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c37[y_ev >= 30.0, 2])
        )
    )
    dm = se.diebold_mariano_clustered(c38_crps, c37_crps, dates)
    promote = (
        s38["crps_cm"] < s37["crps_cm"]
        and 0.78 <= s38["coverage_80pct"] <= 0.83
        and heavy_c38 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(Path("cirque-3.8-conus-anneal.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "cirque_3_7_conus": {**s37, "heavy_ge30cm_cov": round(heavy_c37, 4)},
        "cirque_3_8_conus": {**s38, "heavy_ge30cm_cov": round(heavy_c38, 4), "dm_vs_c37": dm},
    }
    Path("scientific_benchmark_conus_anneal_c38.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
