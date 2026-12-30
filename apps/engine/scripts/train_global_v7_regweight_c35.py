#!/usr/bin/env python3
"""Test gentle regional-balance sample weighting on cached v7 Global teachers."""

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
import train_global_c33 as g33  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _weighted_pinball(preds: torch.Tensor, target: torch.Tensor, w: torch.Tensor) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9], device=preds.device, dtype=preds.dtype).view(1, 3)
    err = target.unsqueeze(1) - preds
    loss = torch.maximum(qs * err, (qs - 1.0) * err)
    return torch.mean(w.unsqueeze(1) * loss)


def _train_weighted(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    w_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    teacher_weight: float = 0.45,
    epochs: int = 85,
    lr: float = 2.0e-3,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    w_tr_t = torch.tensor(w_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = c30.DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, w_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)
    huber_none = nn.SmoothL1Loss(beta=1.25, reduction="none")

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, wb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            p_loss = _weighted_pinball(preds, yb, wb)
            t_loss = torch.mean(wb.unsqueeze(1) * huber_none(preds, tb))
            loss = (1.0 - teacher_weight) * p_loss + teacher_weight * t_loss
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
            if patience >= 16:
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
    torch.set_num_threads(8)
    base_dir = Path.home() / ".cache/cirque/cirque32res"
    v7_dir = Path.home() / ".cache/cirque-ml/global_v7"
    out_dir = Path.home() / ".cache/cirque-ml/global_regw_c35"
    out_dir.mkdir(parents=True, exist_ok=True)

    champ = json.loads((v7_dir / "cirque-3.4-global.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet(base_dir / "global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet(v7_dir / "global_mountain_arco_era5_v7.parquet")

    tr_g = v7[v7["season"] <= 2023].reset_index(drop=True)
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal_14 = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load(v7_dir / "teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load(v7_dir / "teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b70 = 0.70 * q_res + 0.30 * q_dir
    q_b70.sort(axis=1)

    counts = tr_g["macro_region"].value_counts()
    n_total = len(tr_g)
    k_reg = len(counts)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for power in (0.20, 0.35):
        raw_w = tr_g["macro_region"].map(lambda r: (n_total / (k_reg * counts[r])) ** power).to_numpy(
            dtype=np.float64
        )
        w_tr = np.clip(raw_w, 0.7, 3.0)
        w_tr = w_tr / np.mean(w_tr)
        tag = f"regw_p{power:.2f}"
        for seed in (42, 314, 777):
            mlp_dict, val_pinball = _train_weighted(
                x_tr_14, y_tr, w_tr, q_b70, x_cal_14, y_cal, seed=seed
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    assert best_mlp is not None
    model_c35 = copy.deepcopy(champ)
    model_c35["version"] = "cirque-3.5-global"
    model_c35["mlp"] = best_mlp
    out_model = out_dir / "cirque-3.5-global-regw.json"
    c30._save_edge_model(out_model, model_c35)

    s4_34, s4_35 = g33._eval_split(ev_v4, champ["mlp"]), g33._eval_split(ev_v4, model_c35["mlp"])
    s5_34, s5_35 = g33._eval_split(ev_v5, champ["mlp"]), g33._eval_split(ev_v5, model_c35["mlp"])
    s6_34, s6_35 = g33._eval_split(ev_v6, champ["mlp"]), g33._eval_split(ev_v6, model_c35["mlp"])
    s7_34, s7_35 = g33._eval_split(ev_v7, champ["mlp"]), g33._eval_split(ev_v7, model_c35["mlp"])

    gate_passed = (
        s4_35["crps_cm"] < s4_34["crps_cm"]
        and s5_35["crps_cm"] < s5_34["crps_cm"]
        and s6_35["crps_cm"] < s6_34["crps_cm"]
        and s7_35["crps_cm"] < s7_34["crps_cm"]
        and 0.78 <= s4_35["coverage_80pct"] <= 0.83
        and 0.78 <= s5_35["coverage_80pct"] <= 0.83
        and 0.78 <= s6_35["coverage_80pct"] <= 0.83
        and 0.78 <= s7_35["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_4_global": s4_34, "cirque_3_5_global": s4_35},
        "v5": {"cirque_3_4_global": s5_34, "cirque_3_5_global": s5_35},
        "v6": {"cirque_3_4_global": s6_34, "cirque_3_5_global": s6_35},
        "v7": {"cirque_3_4_global": s7_34, "cirque_3_5_global": s7_35},
    }
    c30._write_json_atomic(
        out_dir / "scientific_benchmark_global_regw_c35.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
