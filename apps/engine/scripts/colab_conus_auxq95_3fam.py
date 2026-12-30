#!/usr/bin/env python3
"""Colab T4 GPU: AuxQ95QuantileMLP (14->128->64->32->4, 3-head export) on 50/50 3-family CONUS."""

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


class AuxQ95QuantileMLP(nn.Module):
    def __init__(self, in_dim: int = 14) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 64),
            nn.LayerNorm(64),
            nn.GELU(),
            nn.Linear(64, 32),
            nn.LayerNorm(32),
            nn.GELU(),
            nn.Linear(32, 4),
        )
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.net(x)
        q10 = self.softplus(h[:, 0:1])
        q50 = q10 + self.softplus(h[:, 1:2])
        q90 = q50 + self.softplus(h[:, 2:3])
        q95 = q90 + self.softplus(h[:, 3:4])
        return torch.cat([q10, q50, q90, q95], dim=1)


def _pinball_4q(preds: torch.Tensor, target: torch.Tensor, aux_w: float) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9, 0.95], device=preds.device, dtype=preds.dtype).view(1, 4)
    ws = torch.tensor([1.0, 1.0, 1.0, aux_w], device=preds.device, dtype=preds.dtype).view(1, 4)
    err = target.unsqueeze(1) - preds
    return torch.mean(ws * torch.maximum(qs * err, (qs - 1.0) * err))


def _export_aux(model: AuxQ95QuantileMLP, mean: np.ndarray, std: np.ndarray) -> dict[str, Any]:
    exported = c35._export_mlp(model, mean, std)  # type: ignore[arg-type]
    exported["layers"][-1]["weight"] = exported["layers"][-1]["weight"][:3]
    exported["layers"][-1]["bias"] = exported["layers"][-1]["bias"][:3]
    return exported


def _train_aux_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_3q: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    aux_w: float = 0.25,
    tw: float = 0.25,
    lr: float = 2.0e-3,
    epochs: int = 100,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_3q, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = AuxQ95QuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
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
            loss = (1.0 - tw) * _pinball_4q(preds, yb, aux_w) + tw * huber(preds[:, :3], tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(c35._pinball_loss(ema_mlp(x_cal_s)[:, :3], y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 16:
                break

    mlp_cpu = AuxQ95QuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return _export_aux(mlp_cpu, mean_x, std_x), best_val


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.5-conus-gpu.json").read_text(encoding="utf-8"))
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

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for aux_w in (0.15, 0.30):
        tag = f"auxq95_w{aux_w:.2f}"
        for seed in (42, 314, 777, 1337, 2025):
            mlp_dict, val_pinball = _train_aux_gpu(
                x_tr_14, y_tr, q_b50, x_cal, y_cal, seed=seed, aux_w=aux_w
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

    model_c36 = copy.deepcopy(champ)
    model_c36["version"] = "cirque-3.6-conus"
    model_c36["mlp"] = best_mlp
    Path("cirque-3.6-conus-auxq95.json").write_text(
        json.dumps(model_c36, separators=(",", ":")), encoding="utf-8"
    )

    q_c35 = se.evaluate_exported_mlp(x_ev, champ["mlp"], apply_conformal=True)
    q_c36 = se.evaluate_exported_mlp(x_ev, model_c36["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()
    c35_crps = se.per_sample_crps_quantiles(y_ev, q_c35[:, 0], q_c35[:, 1], q_c35[:, 2])
    c36_crps = se.per_sample_crps_quantiles(y_ev, q_c36[:, 0], q_c36[:, 1], q_c36[:, 2])
    s35 = se.compute_skill_summary(y_ev, q_c35)
    s36 = se.compute_skill_summary(y_ev, q_c36)
    heavy_c36 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c36[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c36[y_ev >= 30.0, 2])
        )
    )
    heavy_c35 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c35[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c35[y_ev >= 30.0, 2])
        )
    )
    dm = se.diebold_mariano_clustered(c36_crps, c35_crps, dates)
    promote = (
        s36["crps_cm"] < s35["crps_cm"]
        and 0.78 <= s36["coverage_80pct"] <= 0.83
        and heavy_c36 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(Path("cirque-3.6-conus-auxq95.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "cirque_3_5_conus": {**s35, "heavy_ge30cm_cov": round(heavy_c35, 4)},
        "cirque_3_6_conus": {**s36, "heavy_ge30cm_cov": round(heavy_c36, 4), "dm_vs_c35": dm},
    }
    Path("scientific_benchmark_conus_auxq95_c36.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
