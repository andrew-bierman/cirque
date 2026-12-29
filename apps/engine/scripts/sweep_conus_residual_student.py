#!/usr/bin/env python3
"""Fast student distillation sweep on cached 3-family CONUS residual teacher."""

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
OUT_DIR = Path.home() / ".cache/cirque-ml/conus_residual_c32"


def _distill_student(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    teacher_weight: float,
    huber_beta: float,
    lr: float,
    epochs: int,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=huber_beta)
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
            loss = (1.0 - teacher_weight) * c30._pinball_loss(preds, yb) + teacher_weight * huber(
                preds, tb
            )
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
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
            if patience >= 15:
                break

    mlp_cpu = c30.DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()

    mlp_dict = c30._export_mlp(mlp_cpu, mean_x, std_x)
    q_cal_raw = se.evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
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
        alpha=0.12,
    )
    base_m["lowerOffsetsCm"][-2:] = heavy_m["lowerOffsetsCm"][-2:]
    base_m["upperOffsetsCm"][-2:] = heavy_m["upperOffsetsCm"][-2:]
    mlp_dict["mondrianConformal"] = base_m
    return mlp_dict, best_val


def main() -> None:
    torch.set_num_threads(4)
    oof = np.load(OUT_DIR / "teacher_res_kuchera_3fam.npy", allow_pickle=False)
    base_c30 = json.loads((CACHE / "cirque30/cirque-3.0-conus.json").read_text(encoding="utf-8"))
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

    configs = [
        ("tw0.35_b1.0_lr2e-3", 0.35, 1.0, 2.0e-3, 85),
        ("tw0.55_b1.0_lr2e-3", 0.55, 1.0, 2.0e-3, 85),
        ("tw0.65_b1.5_lr2e-3", 0.65, 1.5, 2.0e-3, 85),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tw, beta, lr, epochs in configs:
        for seed in (108, 314, 777, 1024):
            mlp_dict, val_pinball = _distill_student(
                x_tr_14,
                y_tr,
                oof,
                x_cal,
                y_cal,
                seed=seed,
                teacher_weight=tw,
                huber_beta=beta,
                lr=lr,
                epochs=epochs,
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    model_res = copy.deepcopy(base_c30)
    model_res["version"] = "cirque-3.2-conus-residual"
    model_res["mlp"] = best_mlp
    out_model = OUT_DIR / "cirque-3.2-conus-residual-sweep.json"
    c30._save_edge_model(out_model, model_res)

    q_c30 = se.evaluate_exported_mlp(x_ev, base_c30["mlp"], apply_conformal=True)
    q_res = se.evaluate_exported_mlp(x_ev, model_res["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    c30_crps = se.per_sample_crps_quantiles(y_ev, q_c30[:, 0], q_c30[:, 1], q_c30[:, 2])
    res_crps = se.per_sample_crps_quantiles(y_ev, q_res[:, 0], q_res[:, 1], q_res[:, 2])
    s30 = se.compute_skill_summary(y_ev, q_c30)
    sres = se.compute_skill_summary(y_ev, q_res)
    heavy_res, heavy_n = c30._interval_coverage(y_ev, q_res, y_ev >= 30.0)
    heavy_c30, _ = c30._interval_coverage(y_ev, q_c30, y_ev >= 30.0)
    dm = se.diebold_mariano_clustered(res_crps, c30_crps, dates)

    promote = (
        sres["crps_cm"] < s30["crps_cm"]
        and 0.78 <= sres["coverage_80pct"] <= 0.83
        and heavy_res >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "promote": promote,
        "heavy_ge30cm_n": heavy_n,
        "cirque_3_0_conus": {**s30, "heavy_ge30cm_cov": round(heavy_c30, 4)},
        "cirque_3_2_conus_residual": {
            **sres,
            "heavy_ge30cm_cov": round(heavy_res, 4),
            "dm_vs_c30": dm,
        },
    }
    c30._write_json_atomic(
        OUT_DIR / "scientific_benchmark_conus_residual_sweep.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
