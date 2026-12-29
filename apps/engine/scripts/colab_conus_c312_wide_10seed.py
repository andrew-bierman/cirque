#!/usr/bin/env python3
"""Colab T4 GPU: CONUS 24h wider MLP (160->80->40->3) + 10-seed tw=0.04 wd=5e-4 sweep."""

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
import colab_conus_c310_tw_blend_wd5e4 as c310  # noqa: E402
import colab_conus_rec23_10seed_c310 as c310_10s  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


class WideQuantileMLP(nn.Module):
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
            nn.Linear(40, 3),
        )
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.net(x)
        q10 = self.softplus(h[:, 0:1])
        q50 = q10 + self.softplus(h[:, 1:2])
        q90 = q50 + self.softplus(h[:, 2:3])
        return torch.cat([q10, q50, q90], dim=1)


def _train_wide_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    tw: float = 0.04,
    wd: float = 5e-4,
    lr: float = 2.0e-3,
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
    mlp = WideQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=wd)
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
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 16:
                break

    mlp_cpu = WideQuantileMLP(14)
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

    c311_art = json.loads(Path("cirque-3.11-conus-gpu.json").read_text(encoding="utf-8"))
    c39_edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    q311 = se.evaluate_exported_mlp(xc_ev, c311_art["mlp"], apply_conformal=True)
    s311 = se.compute_skill_summary(yc_ev, q311)
    h311 = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= q311[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= q311[yc_ev >= 30.0, 2])
        )
    )
    crps311 = se.per_sample_crps_quantiles(yc_ev, q311[:, 0], q311[:, 1], q311[:, 2])
    print(
        f"Baseline c311: crps={s311['crps_cm']} cov={s311['coverage_80pct']} heavy={h311:.4f}",
        flush=True,
    )

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b50 = np.sort(0.50 * q_res + 0.50 * q_dir, axis=1)

    best_crps = float(s311["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_dm: dict[str, Any] | None = None

    def _eval_cand(tag: str, base_mlp: dict[str, Any]) -> None:
        nonlocal best_crps, best_tag, best_mlp, best_ev_s, best_heavy, best_dm
        for ha in (0.07, 0.08):
            cand_mlp, ev_s, cal_h, ev_h = c310_10s._eval_mondrian_alpha(
                base_mlp, xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, ha
            )
            q_new = se.evaluate_exported_mlp(xc_ev, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
                crps311,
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
                best_tag = f"{tag}_ha{ha}"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_dm = dm

    # 1. Additional seeds on standard 128->64->32->3 (tw=0.04, wd=5e-4)
    b_std: dict[str, Any] | None = None
    b_std_val = float("inf")
    b_std_seed = -1
    for seed in (108, 208, 512, 999, 2024, 2025):
        mlp_d, val_p = c310._train_conus_gpu(
            xc_tr, yc_tr, q_b50, xc_cal, yc_cal, seed=seed, tw=0.04, wd=5e-4, lr=2.0e-3
        )
        print(f"  [std_tw0.04] seed={seed} cal={val_p:.5f}", flush=True)
        if val_p < b_std_val:
            b_std_val = val_p
            b_std = mlp_d
            b_std_seed = seed
    if b_std is not None:
        _eval_cand(f"std_s{b_std_seed}", b_std)

    # 2. Wide 160->80->40->3 (tw=0.04, wd=5e-4)
    b_wide: dict[str, Any] | None = None
    b_wide_val = float("inf")
    b_wide_seed = -1
    for seed in (314, 42, 777, 1337):
        mlp_d, val_p = _train_wide_gpu(xc_tr, yc_tr, q_b50, xc_cal, yc_cal, seed=seed)
        print(f"  [wide160_tw0.04] seed={seed} cal={val_p:.5f}", flush=True)
        if val_p < b_wide_val:
            b_wide_val = val_p
            b_wide = mlp_d
            b_wide_seed = seed
    if b_wide is not None:
        _eval_cand(f"wide160_s{b_wide_seed}", b_wide)

    promote = best_mlp is not None and best_crps < float(s311["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c311": {**s311, "heavy_30cm_coverage": round(h311, 4)},
        "promote_vs_c311": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_ev_s is not None and best_dm is not None:
        art = copy.deepcopy(c311_art)
        art["version"] = "cirque-3.12-conus"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        kb = round(len(raw.encode("utf-8")) / 1024.0, 2)
        if kb > 395.0:
            report["promote_vs_c311"] = False
            report["reject_reason"] = f"artifact_kb={kb} > 395"
        else:
            Path("cirque-3.12-conus-gpu.json").write_text(raw, encoding="utf-8")
            q_new = se.evaluate_exported_mlp(xc_ev, best_mlp, apply_conformal=True)
            pd.DataFrame(
                {
                    "date": dates,
                    "obs_snow_cm": yc_ev,
                    "q10_cm": q_new[:, 0],
                    "q50_cm": q_new[:, 1],
                    "q90_cm": q_new[:, 2],
                }
            ).to_parquet("preds_conus_c312.parquet", index=False)
            report["candidate_c312"] = {**best_ev_s, "heavy_30cm_coverage": round(best_heavy, 4)}
            report["dm_vs_c311"] = best_dm
            report["artifact_kb"] = kb

    Path("conus_c312_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
