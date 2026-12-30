#!/usr/bin/env python3
"""Test Gaussian input-noise regularization + EMA=0.998 on cached CONUS 60/40 Res+Dir teacher."""

from __future__ import annotations

import copy
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import torch
import torch.nn as nn

SCRIPT_DIR = Path(__file__).resolve().parent
ENGINE_SRC = SCRIPT_DIR.parent / "src"
sys.path.insert(0, str(SCRIPT_DIR))
sys.path.insert(0, str(ENGINE_SRC))

import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

CACHE = Path.home() / ".cache/cirque"
TEACHER_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_noise_c35"


def _distill_regularized(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    noise_std: float,
    ema_decay: float = 0.998,
    wd: float = 5e-4,
    teacher_weight: float = 0.30,
    lr: float = 1.8e-3,
    epochs: int = 100,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = c30.DistilledQuantileMLP(14).to(dev)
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
            if noise_std > 0.0:
                xb = xb + noise_std * torch.randn_like(xb)
            opt.zero_grad()
            preds = mlp(xb)
            loss = (1.0 - teacher_weight) * c30._pinball_loss(preds, yb) + teacher_weight * huber(
                preds, tb
            )
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(ema_decay).add_(p, alpha=1.0 - ema_decay)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(c30._pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 16:
                break

    mlp_cpu = c30.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()
    return c30._export_mlp(mlp_cpu, mean_x, std_x), best_val


def main() -> None:
    torch.set_num_threads(8)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    q_res = np.load(TEACHER_DIR / "teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load(TEACHER_DIR / "teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_b60 = 0.60 * q_res + 0.40 * q_dir
    q_b60.sort(axis=1)

    base_c33 = json.loads((TEACHER_DIR / "cirque-3.3-conus.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet(CACHE / "phase6/snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet(CACHE / "cirque2/snotel_hrrr_3km_2026_backfill.parquet").reset_index(
        drop=True
    )
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    y_tr = c30._nonneg_finite_target(tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = c30._nonneg_finite_target(cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = c30._nonneg_finite_target(ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, noise_std in (("noise0.02_ema998", 0.02), ("noise0.04_ema998", 0.04)):
        for seed in (42, 108, 314, 777):
            mlp_dict, val_pinball = _distill_regularized(
                x_tr_14, y_tr, q_b60, x_cal, y_cal, seed=seed, noise_std=noise_std
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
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
        cal_heavy, _ = c30._interval_coverage(y_cal, q_cal_chk, y_cal >= 30.0)
        selected_heavy_alpha = candidate_alpha
        if cal_heavy >= 0.445:
            break

    model_c35 = copy.deepcopy(base_c33)
    model_c35["version"] = "cirque-3.5-conus"
    model_c35["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.5-conus-noise.json"
    c30._save_edge_model(out_model, model_c35)

    q_c33 = se.evaluate_exported_mlp(x_ev, base_c33["mlp"], apply_conformal=True)
    q_c35 = se.evaluate_exported_mlp(x_ev, model_c35["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c33_crps = se.per_sample_crps_quantiles(y_ev, q_c33[:, 0], q_c33[:, 1], q_c33[:, 2])
    c35_crps = se.per_sample_crps_quantiles(y_ev, q_c35[:, 0], q_c35[:, 1], q_c35[:, 2])
    s33 = se.compute_skill_summary(y_ev, q_c33)
    s35 = se.compute_skill_summary(y_ev, q_c35)
    heavy_c35, heavy_n = c30._interval_coverage(y_ev, q_c35, y_ev >= 30.0)
    heavy_c33, _ = c30._interval_coverage(y_ev, q_c33, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(c35_crps, c33_crps, dates)

    promote = (
        s35["crps_cm"] < s33["crps_cm"]
        and 0.78 <= s35["coverage_80pct"] <= 0.83
        and heavy_c35 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_3_conus": {**s33, "heavy_ge30cm_cov": round(heavy_c33, 4)},
        "cirque_3_5_conus": {
            **s35,
            "heavy_ge30cm_cov": round(heavy_c35, 4),
            "dm_vs_c33": dm,
        },
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_noise_c35.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
