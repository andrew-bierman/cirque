#!/usr/bin/env python3
"""Colab T4 GPU: tune lr (1.5e-3, 2.5e-3) & tw (0.20, 0.30) on g_recent20_wold0.70."""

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

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_hrrrv4_recency_c40 as rec  # noqa: E402
import colab_global_recency_c38 as rec38  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _train_global_tune_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    weights: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    tw: float,
    lr: float,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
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
            loss = (1.0 - tw) * rec._weighted_pinball(preds, yb, wb) + tw * huber(preds, tb)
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
            if patience >= 18:
                break

    mlp_cpu = c35.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c35._export_mlp(mlp_cpu, mean_x, std_x), best_val


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.9-global-gpu.json").read_text(encoding="utf-8"))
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
    w_vec = np.where(seasons >= 2020, 1.0, 0.70)
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    configs = [
        ("tw0.20_lr2.0e-3", 0.20, 2.0e-3),
        ("tw0.30_lr2.0e-3", 0.30, 2.0e-3),
        ("tw0.25_lr1.5e-3", 0.25, 1.5e-3),
        ("tw0.25_lr2.5e-3", 0.25, 2.5e-3),
    ]

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tw, lr in configs:
        for seed in (42, 314):
            mlp_dict, val_pinball = _train_global_tune_gpu(
                x_tr_14, y_tr, q_b60, w_vec, x_cal, y_cal, seed=seed, tw=tw, lr=lr
            )
            print(f"  [{tag}] seed={seed} cal={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    q_cal_raw = se.evaluate_exported_mlp(x_cal, best_mlp, apply_conformal=False)
    edges = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]
    best_mlp["mondrianConformal"] = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )

    model_c310 = copy.deepcopy(champ)
    model_c310["version"] = "cirque-3.10-global"
    model_c310["mlp"] = best_mlp
    Path("cirque-3.10-global-tune.json").write_text(
        json.dumps(model_c310, separators=(",", ":")), encoding="utf-8"
    )

    ev = rec38._eval_split
    s4_39, s4_310 = ev(ev_v4, champ["mlp"]), ev(ev_v4, model_c310["mlp"])
    s5_39, s5_310 = ev(ev_v5, champ["mlp"]), ev(ev_v5, model_c310["mlp"])
    s6_39, s6_310 = ev(ev_v6, champ["mlp"]), ev(ev_v6, model_c310["mlp"])
    s7_39, s7_310 = ev(ev_v7, champ["mlp"]), ev(ev_v7, model_c310["mlp"])

    gate_passed = (
        s4_310["crps_cm"] < s4_39["crps_cm"]
        and s5_310["crps_cm"] < s5_39["crps_cm"]
        and s6_310["crps_cm"] < s6_39["crps_cm"]
        and s7_310["crps_cm"] < s7_39["crps_cm"]
        and 0.78 <= s4_310["coverage_80pct"] <= 0.83
        and 0.78 <= s5_310["coverage_80pct"] <= 0.83
        and 0.78 <= s6_310["coverage_80pct"] <= 0.83
        and 0.78 <= s7_310["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.10-global-tune.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_9_global": s4_39, "cirque_3_10_global": s4_310},
        "v5": {"cirque_3_9_global": s5_39, "cirque_3_10_global": s5_310},
        "v6": {"cirque_3_9_global": s6_39, "cirque_3_10_global": s6_310},
        "v7": {"cirque_3_9_global": s7_39, "cirque_3_10_global": s7_310},
    }
    Path("scientific_benchmark_global_tune_c310.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
