#!/usr/bin/env python3
"""Colab T4 GPU: 5-fold 24f Deep Quantile ResNet + 3-family GBDT teacher blend -> 14f CONUS."""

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
from sklearn.model_selection import GroupKFold

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402

RICH_COLS = (
    "hrrr_asnow_cm",
    "hrrr_kuchera_cm",
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "hrrr_10to1_cm",
    "rh_pct",
    "temp_500mb_c",
    "ivt_proxy",
    "lapse_rate_c_per_km",
    "elevation_m",
)


def _extract_24(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = [df[c].astype(np.float64).fillna(0.0).to_numpy() for c in RICH_COLS]
    return np.hstack([base14, np.column_stack(extra)])


class DeepQuantileResNet24(nn.Module):
    def __init__(self, in_dim: int = 24) -> None:
        super().__init__()
        self.in_proj = nn.Sequential(nn.Linear(in_dim, 256), nn.LayerNorm(256), nn.GELU())
        self.block1 = nn.Sequential(
            nn.Linear(256, 256),
            nn.LayerNorm(256),
            nn.GELU(),
            nn.Dropout(0.10),
            nn.Linear(256, 256),
            nn.LayerNorm(256),
        )
        self.block2 = nn.Sequential(
            nn.Linear(256, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Dropout(0.10),
            nn.Linear(128, 3),
        )
        self.act = nn.GELU()
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.in_proj(x)
        h = self.act(h + self.block1(h))
        out = self.block2(h)
        q10 = self.softplus(out[:, 0:1])
        q50 = q10 + self.softplus(out[:, 1:2])
        q90 = q50 + self.softplus(out[:, 2:3])
        return torch.cat([q10, q50, q90], dim=1)


def _oof_nn24_teacher(
    x24: np.ndarray, y: np.ndarray, groups: np.ndarray, seed: int = 707
) -> np.ndarray:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gkf = GroupKFold(n_splits=5)
    oof = np.zeros((len(y), 3), dtype=np.float64)
    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x24, y, groups)):
        mean = x24[tr_idx].mean(axis=0)
        std = np.maximum(1e-6, x24[tr_idx].std(axis=0))
        x_tr = torch.tensor((x24[tr_idx] - mean) / std, dtype=torch.float32, device=dev)
        y_tr = torch.tensor(y[tr_idx], dtype=torch.float32, device=dev)
        x_va = torch.tensor((x24[va_idx] - mean) / std, dtype=torch.float32, device=dev)
        y_va = torch.tensor(y[va_idx], dtype=torch.float32, device=dev)

        torch.manual_seed(seed + fold)
        net = DeepQuantileResNet24(24).to(dev)
        opt = torch.optim.AdamW(net.parameters(), lr=2.0e-3, weight_decay=3e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=50)
        loader = torch.utils.data.DataLoader(
            torch.utils.data.TensorDataset(x_tr, y_tr), batch_size=512, shuffle=True
        )
        best_val = float("inf")
        best_pred: np.ndarray | None = None
        for _ep in range(50):
            net.train()
            for xb, yb in loader:
                opt.zero_grad()
                loss = c35._pinball_loss(net(xb), yb)
                loss.backward()
                opt.step()
            sched.step()
            net.eval()
            with torch.no_grad():
                p_va = net(x_va)
                vloss = float(c35._pinball_loss(p_va, y_va).item())
                if vloss < best_val:
                    best_val = vloss
                    best_pred = p_va.detach().cpu().numpy()
        assert best_pred is not None
        oof[va_idx] = np.maximum(0.0, best_pred)
        print(f"  [nn24] fold {fold + 1}/5 best_val_pinball={best_val:.5f}", flush=True)
    oof.sort(axis=1)
    return oof


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.5-conus-gpu.json").read_text(encoding="utf-8"))
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    x_tr_24 = _extract_24(tr_conus)
    y_tr = np.maximum(0.0, tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_conus["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_kuchera_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_24f_3fam.npy", allow_pickle=False)
    q_gbdt = 0.50 * q_res + 0.50 * q_dir
    q_gbdt.sort(axis=1)

    q_nn24 = _oof_nn24_teacher(x_tr_24, y_tr, g_tr)
    gbdt_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_gbdt[:, 0], q_gbdt[:, 1], q_gbdt[:, 2]))
    )
    nn24_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_nn24[:, 0], q_nn24[:, 1], q_nn24[:, 2]))
    )
    q_mix15 = 0.85 * q_gbdt + 0.15 * q_nn24
    q_mix15.sort(axis=1)
    q_mix25 = 0.75 * q_gbdt + 0.25 * q_nn24
    q_mix25.sort(axis=1)
    m15_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_mix15[:, 0], q_mix15[:, 1], q_mix15[:, 2]))
    )
    m25_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_mix25[:, 0], q_mix25[:, 1], q_mix25[:, 2]))
    )
    print(
        f"OOF CRPS: gbdt={gbdt_crps:.4f}, nn24={nn24_crps:.4f}, "
        f"mix15={m15_crps:.4f}, mix25={m25_crps:.4f}",
        flush=True,
    )

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq in (("mix15_tw0.25", q_mix15), ("mix25_tw0.25", q_mix25)):
        for seed in (42, 314, 777, 1337, 2025):
            mlp_dict, val_pinball = c35._train_gpu(
                x_tr_14, y_tr, tq, x_cal, y_cal, seed=seed, tw=0.25, lr=2.0e-3, epochs=100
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
    Path("cirque-3.6-conus-nngbdt.json").write_text(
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
        "oof_crps": {
            "gbdt": round(gbdt_crps, 4),
            "nn24": round(nn24_crps, 4),
            "mix15": round(m15_crps, 4),
            "mix25": round(m25_crps, 4),
        },
        "selected_heavy_alpha": selected_heavy_alpha,
        "artifact_kb": round(Path("cirque-3.6-conus-nngbdt.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "cirque_3_5_conus": {**s35, "heavy_ge30cm_cov": round(heavy_c35, 4)},
        "cirque_3_6_conus": {**s36, "heavy_ge30cm_cov": round(heavy_c36, 4), "dm_vs_c35": dm},
    }
    Path("scientific_benchmark_conus_nngbdt_c36.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
