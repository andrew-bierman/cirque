#!/usr/bin/env python3
"""Colab T4 GPU: sweep weight_decay (5e-4, 8e-4) & Huber beta (0.5, 1.0) on Global v7."""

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

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _train_global_wd_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    beta: float,
    wd: float,
    epochs: int = 100,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=wd)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=beta)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.75 * c35._pinball_loss(preds, yb) + 0.25 * huber(preds, tb)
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


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.6-global-gpu.json").read_text(encoding="utf-8"))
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
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    configs = [
        ("g_beta1.0_wd5e-4", 1.0, 5e-4),
        ("g_beta1.0_wd8e-4", 1.0, 8e-4),
        ("g_beta0.5_wd5e-4", 0.5, 5e-4),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, beta, wd in configs:
        for seed in (42, 314, 777, 1337):
            mlp_dict, val_pinball = _train_global_wd_gpu(
                x_tr_14, y_tr, q_b60, x_cal, y_cal, seed=seed, beta=beta, wd=wd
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
    base_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    heavy_m = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.12
    )
    base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
    base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    best_mlp["mondrianConformal"] = base_m

    model_c37 = copy.deepcopy(champ)
    model_c37["version"] = "cirque-3.7-global"
    model_c37["mlp"] = best_mlp
    Path("cirque-3.7-global-gpu.json").write_text(
        json.dumps(model_c37, separators=(",", ":")), encoding="utf-8"
    )

    s4_36, s4_37 = _eval_split(ev_v4, champ["mlp"]), _eval_split(ev_v4, model_c37["mlp"])
    s5_36, s5_37 = _eval_split(ev_v5, champ["mlp"]), _eval_split(ev_v5, model_c37["mlp"])
    s6_36, s6_37 = _eval_split(ev_v6, champ["mlp"]), _eval_split(ev_v6, model_c37["mlp"])
    s7_36, s7_37 = _eval_split(ev_v7, champ["mlp"]), _eval_split(ev_v7, model_c37["mlp"])

    gate_passed = (
        s4_37["crps_cm"] < s4_36["crps_cm"]
        and s5_37["crps_cm"] < s5_36["crps_cm"]
        and s6_37["crps_cm"] < s6_36["crps_cm"]
        and s7_37["crps_cm"] < s7_36["crps_cm"]
        and 0.78 <= s4_37["coverage_80pct"] <= 0.83
        and 0.78 <= s5_37["coverage_80pct"] <= 0.83
        and 0.78 <= s6_37["coverage_80pct"] <= 0.83
        and 0.78 <= s7_37["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.7-global-gpu.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_6_global": s4_36, "cirque_3_7_global": s4_37},
        "v5": {"cirque_3_6_global": s5_36, "cirque_3_7_global": s5_37},
        "v6": {"cirque_3_6_global": s6_36, "cirque_3_7_global": s6_37},
        "v7": {"cirque_3_6_global": s7_36, "cirque_3_7_global": s7_37},
    }
    Path("scientific_benchmark_global_c37.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
