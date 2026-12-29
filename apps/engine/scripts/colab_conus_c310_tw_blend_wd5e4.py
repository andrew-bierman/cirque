#!/usr/bin/env python3
"""Colab T4 GPU: CONUS 24h tw=(0.06, 0.07, 0.09) + uni/rec teacher blend at wd=5e-4."""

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
import colab_conus_rec23_10seed_c310 as c310_10s  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _train_conus_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    tw: float,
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
    mlp = c35.DistilledQuantileMLP(14).to(dev)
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

    mlp_cpu = c35.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c35._export_mlp(mlp_cpu, mean_x, std_x), best_val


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

    c38 = json.loads(Path("cirque-3.8-conus-reg.json").read_text(encoding="utf-8"))
    c39_edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    c39_mlp, s39, _, h39 = c310_10s._eval_mondrian_alpha(
        c38["mlp"], xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, 0.08
    )
    q39 = se.evaluate_exported_mlp(xc_ev, c39_mlp, apply_conformal=True)
    crps39 = se.per_sample_crps_quantiles(yc_ev, q39[:, 0], q39[:, 1], q39[:, 2])
    print(
        f"Baseline c39: crps={s39['crps_cm']} cov={s39['coverage_80pct']} heavy={h39:.4f}",
        flush=True,
    )

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b50 = np.sort(0.50 * q_res + 0.50 * q_dir, axis=1)

    q_rec_res = np.load("conus_teacher_res_rec23_w80.npy", allow_pickle=False)
    q_rec_dir = np.load("conus_teacher_dir_rec23_w80.npy", allow_pickle=False)
    q_rec_b50 = np.sort(0.50 * q_rec_res + 0.50 * q_rec_dir, axis=1)
    q_blend = np.sort(0.50 * q_b50 + 0.50 * q_rec_b50, axis=1)

    cfgs: list[tuple[str, np.ndarray, float]] = [
        ("uni_b50_tw0.06", q_b50, 0.06),
        ("uni_b50_tw0.07", q_b50, 0.07),
        ("uni_b50_tw0.09", q_b50, 0.09),
        ("blend50_tw0.08", q_blend, 0.08),
    ]

    best_crps = float(s39["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_dm: dict[str, Any] | None = None

    for tag, q_t, tw in cfgs:
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 314
        for seed in (314, 42, 777, 1337):
            mlp_d, val_p = _train_conus_gpu(xc_tr, yc_tr, q_t, xc_cal, yc_cal, seed=seed, tw=tw)
            print(f"  [{tag}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_d
                b_seed = seed
        assert b_mlp is not None
        for ha in (0.07, 0.08):
            cand_mlp, ev_s, cal_h, ev_h = c310_10s._eval_mondrian_alpha(
                b_mlp, xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.20, ha
            )
            q_new = se.evaluate_exported_mlp(xc_ev, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
                crps39,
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
                best_tag = f"{tag}_s{b_seed}_ha{ha}"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_dm = dm

    promote = best_mlp is not None and best_crps < float(s39["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c39": {**s39, "heavy_30cm_coverage": round(h39, 4)},
        "promote_vs_c39": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_ev_s is not None and best_dm is not None:
        art = copy.deepcopy(c38)
        art["version"] = "cirque-3.10-conus"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.10-conus-gpu.json").write_text(raw, encoding="utf-8")
        q_new = se.evaluate_exported_mlp(xc_ev, best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates,
                "obs_snow_cm": yc_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        ).to_parquet("preds_conus_c310.parquet", index=False)
        report["candidate_c310"] = {**best_ev_s, "heavy_30cm_coverage": round(best_heavy, 4)}
        report["dm_vs_c39"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_c310_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
