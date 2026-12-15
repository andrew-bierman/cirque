#!/usr/bin/env python3
"""Colab GPU trainer: 5-fold CB+LGBM+XGB teacher -> 5-seed distilled Cirque-3.0-CONUS."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

if Path("/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/")

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from sklearn.model_selection import GroupKFold


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("catboost", "lightgbm", "xgboost"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


_ensure_deps()

import lightgbm as lgb  # noqa: E402
import xgboost as xgb  # noqa: E402
from catboost import CatBoostRegressor  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    import tarfile

    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))
from cirque_engine.ml import scientific_eval as se  # noqa: E402


class DistilledQuantileMLP(nn.Module):
    """14 -> 128 -> 64 -> 32 -> 3 monotonic quantile MLP matching CirqueEdgeModel runtime."""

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
            nn.Linear(32, 3),
        )
        self.softplus = nn.Softplus()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.net(x)
        q10 = self.softplus(h[:, 0:1])
        q50 = q10 + self.softplus(h[:, 1:2])
        q90 = q50 + self.softplus(h[:, 2:3])
        return torch.cat([q10, q50, q90], dim=1)


def _pinball_loss(preds: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    qs = torch.tensor([0.1, 0.5, 0.9], device=preds.device, dtype=preds.dtype).view(1, 3)
    err = target.unsqueeze(1) - preds
    return torch.mean(torch.maximum(qs * err, (qs - 1.0) * err))


def _export_mlp(model: DistilledQuantileMLP, mean: np.ndarray, std: np.ndarray) -> dict[str, Any]:
    linears = [m for m in model.net if isinstance(m, nn.Linear)]
    norms = [m for m in model.net if isinstance(m, nn.LayerNorm)]
    layers: list[dict[str, Any]] = []
    for i, lin in enumerate(linears):
        entry: dict[str, Any] = {
            "weight": np.round(lin.weight.detach().cpu().numpy(), 6).tolist(),
            "bias": np.round(lin.bias.detach().cpu().numpy(), 6).tolist(),
        }
        if i < len(norms):
            entry["lnWeight"] = np.round(norms[i].weight.detach().cpu().numpy(), 6).tolist()
            entry["lnBias"] = np.round(norms[i].bias.detach().cpu().numpy(), 6).tolist()
        layers.append(entry)
    return {
        "inputMean": np.round(mean, 6).tolist(),
        "inputStd": np.round(std, 6).tolist(),
        "conformalOffsetCm": 0.0,
        "layers": layers,
    }


def _extract_18_conus_features(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            df["hrrr_asnow_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _oof_3family_teacher(
    x_teacher: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    seed: int = 42,
) -> np.ndarray:
    device = "GPU" if torch.cuda.is_available() else "CPU"
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y, groups)):
        print(f"  Teacher fold {fold + 1}/5 (device={device})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=8,
            verbose=0,
        )
        cb.fit(x_teacher[tr_idx], y[tr_idx])
        oof_cb[va_idx] = np.maximum(0.0, cb.predict(x_teacher[va_idx]))

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=600,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                colsample_bytree=0.85,
                n_jobs=8,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_teacher[tr_idx], y[tr_idx])
            oof_lgb[va_idx, q_idx] = np.maximum(0.0, lgbm.predict(x_teacher[va_idx]))

            xgbm = xgb.XGBRegressor(
                objective="reg:quantileerror",
                quantile_alpha=alpha,
                n_estimators=550,
                learning_rate=0.04,
                max_depth=6,
                subsample=0.85,
                colsample_bytree=0.85,
                tree_method="hist",
                device=xgb_device,
                random_state=seed + fold * 10 + q_idx,
            )
            xgbm.fit(x_teacher[tr_idx], y[tr_idx])
            oof_xgb[va_idx, q_idx] = np.maximum(0.0, xgbm.predict(x_teacher[va_idx]))

    oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    oof.sort(axis=1)
    return oof


def _train_distilled_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    seed: int,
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
    mlp = DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=65)
    huber = nn.SmoothL1Loss(beta=1.5)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(65):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.55 * _pinball_loss(preds, yb) + 0.45 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(_pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 12:
                break

    mlp_cpu = DistilledQuantileMLP(14)
    if best_state is not None:
        mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()

    mlp_dict = _export_mlp(mlp_cpu, mean_x, std_x)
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
    v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    ev_conus = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet").reset_index(drop=True)
    tr_conus = v3[v3["season"] <= 2024].reset_index(drop=True)
    cal_conus = v3[v3["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_conus)
    x_tr_18 = _extract_18_conus_features(tr_conus)
    y_tr = np.maximum(0.0, tr_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_conus["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_conus)
    y_cal = np.maximum(0.0, cal_conus["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev = se.extract_14_feature_matrix(ev_conus)
    y_ev = np.maximum(0.0, ev_conus["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 3-family 18f teacher (train={len(tr_conus)}, cal={len(cal_conus)})...",
        flush=True,
    )
    oof = _oof_3family_teacher(x_tr_18, y_tr, g_tr, seed=42)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = _train_distilled_gpu(x_tr_14, y_tr, oof, x_cal, y_cal, seed=seed)
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    assert best_mlp is not None
    base_c24 = json.loads(Path("cirque-2.4-conus.json").read_text(encoding="utf-8"))
    model_c30 = copy.deepcopy(base_c24)
    model_c30["version"] = "cirque-3.0-conus"
    model_c30["mlp"] = best_mlp
    Path("cirque-3.0-conus.json").write_text(json.dumps(model_c30), encoding="utf-8")

    q_c24 = se.evaluate_exported_mlp(x_ev, base_c24["mlp"], apply_conformal=True)
    q_c30 = se.evaluate_exported_mlp(x_ev, model_c30["mlp"], apply_conformal=True)
    dates = ev_conus["date"].astype(str).to_numpy()

    ref_crps = se.per_sample_crps_quantiles(y_ev, q_c30[:, 0], q_c30[:, 1], q_c30[:, 2])
    c24_crps = se.per_sample_crps_quantiles(y_ev, q_c24[:, 0], q_c24[:, 1], q_c24[:, 2])
    s24 = se.compute_skill_summary(y_ev, q_c24)
    s30 = se.compute_skill_summary(y_ev, q_c30)
    heavy30 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c30[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c30[y_ev >= 30.0, 2])
        )
    )
    heavy24 = float(
        np.mean(
            (y_ev[y_ev >= 30.0] >= q_c24[y_ev >= 30.0, 0])
            & (y_ev[y_ev >= 30.0] <= q_c24[y_ev >= 30.0, 2])
        )
    )
    dm = se.diebold_mariano_clustered(ref_crps, c24_crps, dates)

    promote = (
        s30["crps_cm"] < s24["crps_cm"]
        and 0.78 <= s30["coverage_80pct"] <= 0.83
        and heavy30 >= 0.40
    )
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.0-conus.json").stat().st_size / 1024.0, 2),
        "promote": promote,
        "cirque_2_4_conus": {**s24, "heavy_ge30cm_cov": round(heavy24, 4), "dm_vs_c30": dm},
        "cirque_3_0_conus": {**s30, "heavy_ge30cm_cov": round(heavy30, 4)},
    }
    Path("scientific_benchmark_conus_c30.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    md = [
        "# Cirque-3.0-Edge-CONUS vs Cirque-2.4-Edge-CONUS (2025-26 Unseen Holdout)",
        "",
        f"- **Generated:** {report['generated_at']}",
        f"- **Best Seed:** `{best_seed}` | **Promote Gate:** `{'PASS' if promote else 'HOLD'}`",
        "",
        "| Model | CRPS (cm) | MAE (cm) | 80% Cov | >=30cm Cov |",
        "| --- | ---: | ---: | ---: | ---: |",
        (
            f"| Cirque-2.4-Edge-CONUS | {s24['crps_cm']:.2f} | {s24['mae_cm']:.2f} | "
            f"{s24['coverage_80pct'] * 100:.1f}% | {heavy24 * 100:.1f}% |"
        ),
        (
            f"| Cirque-3.0-Edge-CONUS | {s30['crps_cm']:.2f} | {s30['mae_cm']:.2f} | "
            f"{s30['coverage_80pct'] * 100:.1f}% | {heavy30 * 100:.1f}% |"
        ),
        "",
    ]
    Path("scientific_benchmark_conus_c30.md").write_text("\n".join(md), encoding="utf-8")
    print(
        f"DONE CONUS c30: CRPS={s30['crps_cm']:.2f} MAE={s30['mae_cm']:.2f} "
        f"Cov={s30['coverage_80pct'] * 100:.1f}% Heavy={heavy30 * 100:.1f}% promote={promote}",
        flush=True,
    )


if __name__ == "__main__":
    main()
