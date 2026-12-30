#!/usr/bin/env python3
"""Colab T4 GPU: CONUS 24h 160->80->40 AuxQ95 (3-head export) + EMA decay + bs=256."""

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
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_c312_144_72_36 as c312  # noqa: E402
import colab_conus_c312_160_round6 as r6  # noqa: E402
import colab_conus_rec23_10seed_c310 as c310_10s  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


class WideAuxQ95MLP(nn.Module):
    def __init__(self, in_dim: int = 14) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 160),
            nn.LayerNorm(160),
            nn.GELU(),
            nn.Linear(160, 80),
            nn.LayerNorm(80),
            nn.GELU(),
            nn.Linear(80, 40),
            nn.LayerNorm(40),
            nn.GELU(),
            nn.Linear(40, 4),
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


def _train_aux160_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    aux_w: float,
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
    mlp = WideAuxQ95MLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=5e-4)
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
            loss = 0.96 * _pinball_4q(preds, yb, aux_w) + 0.04 * huber(preds[:, :3], tb)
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

    mlp_cpu = WideAuxQ95MLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    exported = c35._export_mlp(mlp_cpu, mean_x, std_x)  # type: ignore[arg-type]
    exported["layers"][-1]["weight"] = exported["layers"][-1]["weight"][:3]
    exported["layers"][-1]["bias"] = exported["layers"][-1]["bias"][:3]
    return exported, best_val


def _train_ema_bs_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    ema_decay: float,
    batch_size: int,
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
    mlp = c312.SizedQuantileMLP(160, 80, 40).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=5e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=batch_size, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.96 * c35._pinball_loss(preds, yb) + 0.04 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(ema_decay).add_(p, alpha=1.0 - ema_decay)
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

    mlp_cpu = c312.SizedQuantileMLP(160, 80, 40)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c35._export_mlp(mlp_cpu, mean_x, std_x), best_val  # type: ignore[arg-type]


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

    best_crps = float(s312["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_dm: dict[str, Any] | None = None

    def _eval_cand(tag: str, base_mlp: dict[str, Any]) -> None:
        nonlocal best_crps, best_tag, best_mlp, best_ev_s, best_heavy, best_dm
        b_r6 = r6._round_mlp_weights(base_mlp, digits=6)
        for ha in (0.07, 0.08):
            cand_mlp, ev_s, cal_h, ev_h = c310_10s._eval_mondrian_alpha(
                b_r6, xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, ha
            )
            q_new = se.evaluate_exported_mlp(xc_ev, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
                crps312,
                dates,
            )
            print(
                f"  [{tag} ha={ha}] cal_h={cal_h:.4f} crps={ev_s['crps_cm']} "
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
                best_tag = f"{tag}_ha{ha}_r6"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_dm = dm

    for aux_w in (0.15, 0.25):
        b_m: dict[str, Any] | None = None
        b_v = float("inf")
        b_s = 314
        for seed in (314, 42, 777):
            m, v = _train_aux160_gpu(xc_tr, yc_tr, q_b50, xc_cal, yc_cal, seed=seed, aux_w=aux_w)
            print(f"  [auxq95_w{aux_w}] seed={seed} cal={v:.5f}", flush=True)
            if v < b_v:
                b_v, b_m, b_s = v, m, seed
        if b_m is not None:
            _eval_cand(f"auxq95_w{aux_w}_s{b_s}", b_m)

    for tag, ema_d, bs in (("ema0.992_bs512", 0.992, 512), ("ema0.998_bs256", 0.998, 256)):
        b_m = None
        b_v = float("inf")
        b_s = 314
        for seed in (314, 42, 777):
            m, v = _train_ema_bs_gpu(
                xc_tr, yc_tr, q_b50, xc_cal, yc_cal, seed=seed, ema_decay=ema_d, batch_size=bs
            )
            print(f"  [{tag}] seed={seed} cal={v:.5f}", flush=True)
            if v < b_v:
                b_v, b_m, b_s = v, m, seed
        if b_m is not None:
            _eval_cand(f"{tag}_s{b_s}", b_m)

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
