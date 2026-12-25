#!/usr/bin/env python3
"""Phase 3b: Teacher-distilled PyTorch Quantile MLP (CUDA) + CatBoost/LightGBM ensemble."""

from __future__ import annotations

import argparse
import copy
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.model_selection import GroupKFold

from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    apply_conformal_quantile_calibration,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    extract_swe_feature_vector,
    fit_conformal_quantile_offset,
    predict_joint_quantile_snow,
)
from cirque_engine.ml.tracking import (
    DatasetManifest,
    ExperimentRun,
    save_dataset_manifest,
    save_experiment_run,
    sha256_file,
)

TARGET_STATES: tuple[str, ...] = ("UT", "CO", "WY", "MT", "ID", "CA", "WA", "OR")
PHYSICS_EXTRA_COLS: tuple[str, ...] = (
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "ivt_proxy",
    "lapse_rate_c_per_km",
)


def _df_to_features(df: pd.DataFrame) -> list[JointQuantileFeatures]:
    cols = [
        "nwp_p10_swe_mm",
        "nwp_p50_swe_mm",
        "nwp_p90_swe_mm",
        "nwp_model_spread_mm",
        "temp_c",
        "temp_700mb_c",
        "dgz_fraction",
        "ridge_wind_kph",
        "windward_alignment",
        "elevation_anomaly_m",
        "slope_deg",
        "aspect_deg",
        "lake_effect_signal",
    ]
    return [JointQuantileFeatures(*row) for row in df[cols].itertuples(index=False, name=None)]


def _extract_14_features(feats: list[JointQuantileFeatures]) -> np.ndarray:
    return np.vstack([extract_swe_feature_vector(f) for f in feats])


def _extract_18_features(df: pd.DataFrame, feats_14: list[JointQuantileFeatures]) -> np.ndarray:
    x14 = _extract_14_features(feats_14)
    extra = df[list(PHYSICS_EXTRA_COLS)].to_numpy(dtype=np.float64)
    return np.hstack([x14, extra])


def _baseline_records(df: pd.DataFrame, col: str, spread: float = 0.25) -> list[dict[str, float]]:
    obs = df["obs_snow_cm"].to_numpy()
    vals = df[col].to_numpy()
    return [
        {
            "observed_snow_cm": float(obs[i]),
            "snow_p10_cm": float(max(0.0, vals[i] * (1.0 - spread))),
            "snow_p50_cm": float(max(0.0, vals[i])),
            "snow_p90_cm": float(max(0.0, vals[i] * (1.0 + spread))),
        }
        for i in range(len(df))
    ]


def _make_records(
    obs: np.ndarray, q_preds: np.ndarray, conformal_q: float = 0.0
) -> list[dict[str, float]]:
    records: list[dict[str, float]] = []
    for i in range(len(obs)):
        p10, p50, p90 = apply_conformal_quantile_calibration(
            float(q_preds[i, 0]), float(q_preds[i, 1]), float(q_preds[i, 2]), conformal_q
        )
        records.append(
            {
                "observed_snow_cm": float(obs[i]),
                "snow_p10_cm": p10,
                "snow_p50_cm": p50,
                "snow_p90_cm": p90,
            }
        )
    return records


def _sort_nonneg_quantiles(arr: np.ndarray) -> np.ndarray:
    return np.sort(np.maximum(0.0, arr), axis=1)


def _fit_teacher_ensemble(
    x_tr_18: np.ndarray,
    y_tr: np.ndarray,
    groups_tr: np.ndarray,
    x_va_18: np.ndarray,
    y_va: np.ndarray,
    x_te_18: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Fit 18-feature CatBoost + LightGBM quantile teacher ensemble with OOF train targets."""
    import lightgbm as lgb
    from catboost import CatBoostRegressor

    n_tr = len(y_tr)
    oof_cb = np.zeros((n_tr, 3), dtype=np.float64)
    oof_lgb = np.zeros((n_tr, 3), dtype=np.float64)

    gkf = GroupKFold(n_splits=3)
    for tr_idx, va_idx in gkf.split(x_tr_18, y_tr, groups=groups_tr):
        cb_fold = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            depth=6,
            learning_rate=0.04,
            l2_leaf_reg=5.0,
            task_type="CPU",
            thread_count=-1,
            verbose=0,
            random_seed=42,
        )
        cb_fold.fit(
            x_tr_18[tr_idx],
            y_tr[tr_idx],
            eval_set=(x_tr_18[va_idx], y_tr[va_idx]),
            early_stopping_rounds=60,
            verbose=False,
        )
        oof_cb[va_idx] = _sort_nonneg_quantiles(cb_fold.predict(x_tr_18[va_idx]))

        for q_i, alpha in enumerate((0.1, 0.5, 0.9)):
            lgb_fold = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=700,
                learning_rate=0.03,
                num_leaves=31,
                min_child_samples=25,
                subsample=0.8,
                subsample_freq=1,
                colsample_bytree=0.8,
                reg_alpha=1.0,
                reg_lambda=2.0,
                random_state=42 + q_i,
                n_jobs=-1,
                verbose=-1,
            )
            lgb_fold.fit(
                x_tr_18[tr_idx],
                y_tr[tr_idx],
                eval_set=[(x_tr_18[va_idx], y_tr[va_idx])],
                callbacks=[lgb.early_stopping(50, verbose=False)],
            )
            oof_lgb[va_idx, q_i] = np.maximum(0.0, lgb_fold.predict(x_tr_18[va_idx]))
        oof_lgb[va_idx] = _sort_nonneg_quantiles(oof_lgb[va_idx])

    # Full teacher models for val and holdout
    cb_full = CatBoostRegressor(
        loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
        iterations=1200,
        depth=6,
        learning_rate=0.04,
        l2_leaf_reg=5.0,
        task_type="CPU",
        thread_count=-1,
        verbose=0,
        random_seed=42,
    )
    cb_full.fit(
        x_tr_18,
        y_tr,
        eval_set=(x_va_18, y_va),
        early_stopping_rounds=80,
        verbose=False,
    )
    cb_va = _sort_nonneg_quantiles(cb_full.predict(x_va_18))
    cb_te = _sort_nonneg_quantiles(cb_full.predict(x_te_18))

    lgb_va = np.zeros((len(x_va_18), 3), dtype=np.float64)
    lgb_te = np.zeros((len(x_te_18), 3), dtype=np.float64)
    for q_i, alpha in enumerate((0.1, 0.5, 0.9)):
        lgb_full = lgb.LGBMRegressor(
            objective="quantile",
            alpha=alpha,
            n_estimators=800,
            learning_rate=0.03,
            num_leaves=31,
            min_child_samples=25,
            subsample=0.8,
            subsample_freq=1,
            colsample_bytree=0.8,
            reg_alpha=1.0,
            reg_lambda=2.0,
            random_state=42 + q_i,
            n_jobs=-1,
            verbose=-1,
        )
        lgb_full.fit(
            x_tr_18,
            y_tr,
            eval_set=[(x_va_18, y_va)],
            callbacks=[lgb.early_stopping(60, verbose=False)],
        )
        lgb_va[:, q_i] = np.maximum(0.0, lgb_full.predict(x_va_18))
        lgb_te[:, q_i] = np.maximum(0.0, lgb_full.predict(x_te_18))
    lgb_va = _sort_nonneg_quantiles(lgb_va)
    lgb_te = _sort_nonneg_quantiles(lgb_te)

    teacher_tr = _sort_nonneg_quantiles(0.5 * oof_cb + 0.5 * oof_lgb)
    teacher_va = _sort_nonneg_quantiles(0.5 * cb_va + 0.5 * lgb_va)
    teacher_te = _sort_nonneg_quantiles(0.5 * cb_te + 0.5 * lgb_te)
    return teacher_tr, teacher_va, teacher_te, cb_te, lgb_te


def _train_distilled_quantile_mlp(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_tr: np.ndarray,
    x_va: np.ndarray,
    y_va: np.ndarray,
    teacher_va: np.ndarray,
    x_te: np.ndarray,
    device: Any,
    seeds: tuple[int, ...] = (42, 137, 2025),
    epochs: int = 220,
    batch_size: int = 512,
    residual: bool = False,
) -> tuple[Any, np.ndarray, np.ndarray, float, np.ndarray, np.ndarray, int]:
    """Train multi-seed distilled PyTorch Quantile MLP with Pinball + CRPS + distillation."""
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from torch.utils.data import DataLoader, TensorDataset

    mean_x = x_tr.mean(axis=0, keepdims=True)
    std_x = np.maximum(x_tr.std(axis=0, keepdims=True), 1e-6)

    x_tr_t = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=device)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=device)
    t_tr_t = torch.tensor(teacher_tr, dtype=torch.float32, device=device)

    x_va_t = torch.tensor((x_va - mean_x) / std_x, dtype=torch.float32, device=device)
    x_te_t = torch.tensor((x_te - mean_x) / std_x, dtype=torch.float32, device=device)

    alphas = torch.tensor([0.1, 0.5, 0.9], dtype=torch.float32, device=device)

    def _build_model() -> nn.Module:
        if residual:

            class _ResQuantileMLP(nn.Module):
                def __init__(self, in_dim: int) -> None:
                    super().__init__()
                    self.in_proj = nn.Sequential(
                        nn.Linear(in_dim, 128), nn.LayerNorm(128), nn.GELU()
                    )
                    self.res1 = nn.Sequential(
                        nn.Linear(128, 128), nn.LayerNorm(128), nn.GELU()
                    )
                    self.res2 = nn.Sequential(
                        nn.Linear(64, 64), nn.LayerNorm(64), nn.GELU()
                    )
                    self.mid = nn.Sequential(
                        nn.Linear(128, 64), nn.LayerNorm(64), nn.GELU()
                    )
                    self.head = nn.Sequential(
                        nn.Linear(64, 32), nn.LayerNorm(32), nn.GELU(), nn.Linear(32, 3)
                    )

                def forward(self, x: torch.Tensor) -> torch.Tensor:
                    h = self.in_proj(x)
                    h = h + self.res1(h)
                    h = self.mid(h)
                    h = h + self.res2(h)
                    return self.head(h)

            return _ResQuantileMLP(x_tr.shape[1]).to(device)

        return nn.Sequential(
            nn.Linear(x_tr.shape[1], 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 64),
            nn.LayerNorm(64),
            nn.GELU(),
            nn.Linear(64, 32),
            nn.LayerNorm(32),
            nn.GELU(),
            nn.Linear(32, 3),
        ).to(device)

    def _forward_quantiles(mod: nn.Module, xb: torch.Tensor) -> torch.Tensor:
        r = mod(xb)
        q10 = F.softplus(r[:, 0])
        q50 = q10 + F.softplus(r[:, 1])
        q90 = q50 + F.softplus(r[:, 2])
        return torch.stack([q10, q50, q90], dim=1)

    best_overall_crps = float("inf")
    best_overall_state: dict[str, Any] | None = None
    best_overall_seed = seeds[0]
    best_model = _build_model()

    for seed in seeds:
        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)

        model = _build_model()
        loader = DataLoader(
            TensorDataset(x_tr_t, y_tr_t, t_tr_t),
            batch_size=batch_size,
            shuffle=True,
            generator=torch.Generator(device="cpu").manual_seed(seed),
        )
        opt = torch.optim.AdamW(model.parameters(), lr=2.5e-3, weight_decay=2e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

        best_seed_crps = float("inf")
        best_seed_state = copy.deepcopy(model.state_dict())

        for epoch in range(epochs):
            model.train()
            # Decay distillation weight gently so late epochs sharpen on ground-truth CRPS
            distill_w = 0.40 * (1.0 - 0.5 * (epoch / max(1, epochs - 1)))
            for xb, yb, tb in loader:
                opt.zero_grad()
                preds = _forward_quantiles(model, xb)
                err = yb.unsqueeze(1) - preds
                pinball = torch.maximum(alphas * err, (alphas - 1.0) * err).mean()
                crps_term = 2.0 * pinball
                mae_term = F.smooth_l1_loss(preds[:, 1], yb, beta=1.5)
                distill_term = F.smooth_l1_loss(preds, tb, beta=1.5)
                loss = crps_term + 0.15 * mae_term + distill_w * distill_term
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
                opt.step()
            sched.step()

            if (epoch + 1) % 2 == 0 or epoch == epochs - 1:
                model.eval()
                with torch.no_grad():
                    va_np = _forward_quantiles(model, x_va_t).cpu().numpy()
                va_skill = evaluate_probabilistic_skill(_make_records(y_va, va_np, 0.0))
                if va_skill["crps_cm"] < best_seed_crps:
                    best_seed_crps = va_skill["crps_cm"]
                    best_seed_state = copy.deepcopy(model.state_dict())

        if best_seed_crps < best_overall_crps:
            best_overall_crps = best_seed_crps
            best_overall_state = best_seed_state
            best_overall_seed = seed
            best_model = model

        print(
            f"  [Seed {seed}, residual={residual}] best 2024 val CRPS = {best_seed_crps:.4f} cm",
            flush=True,
        )

    if best_overall_state is None:
        raise RuntimeError(
            f"Distilled MLP (residual={residual}) never reached a finite validation CRPS for "
            f"seeds {seeds}; training diverged, refusing to export initial weights."
        )
    best_model.load_state_dict(best_overall_state)
    best_model.eval()
    with torch.no_grad():
        va_np = _forward_quantiles(best_model, x_va_t).cpu().numpy()
        te_np = _forward_quantiles(best_model, x_te_t).cpu().numpy()

    q_off = fit_conformal_quantile_offset(y_va, va_np[:, 0], va_np[:, 2], target_coverage=0.80)
    return best_model, mean_x, std_x, q_off, va_np, te_np, best_overall_seed


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Phase 3b: Teacher-distilled PyTorch Quantile MLP + CatBoost/LightGBM ensemble."
    )
    parser.add_argument("--parquet", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, default=Path("artifacts"))
    parser.add_argument("--epochs", type=int, default=220)
    parser.add_argument("--git-sha", type=str, default="")
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    df = pd.read_parquet(args.parquet)
    if df.empty:
        raise RuntimeError(f"Empty parquet dataset: {args.parquet}")

    dataset_id = "snotel_hrrr_3km_v2"
    ds_sha = sha256_file(args.parquet)
    manifest = DatasetManifest(
        dataset_id=dataset_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source="usda-nrcs-snotel+noaa-hrrr-3km-00z-fcst-zarr",
        seasons=sorted(int(s) for s in df["season"].unique()),
        states=sorted(str(s) for s in df["state"].unique()),
        station_count=int(df["station_id"].nunique()),
        row_count=int(len(df)),
        r2_key=f"datasets/{dataset_id}.parquet",
        size_bytes=int(args.parquet.stat().st_size),
        sha256=ds_sha,
        columns=list(df.columns),
    )
    save_dataset_manifest(manifest, args.out_dir)

    import torch

    train_df = df[df["season"] <= 2023].copy()
    val_df = df[df["season"] == 2024].copy()
    holdout_df = df[df["season"] == 2025].copy()
    if train_df.empty or val_df.empty or holdout_df.empty:
        raise RuntimeError(
            f"Incomplete split: train={len(train_df)}, val={len(val_df)}, holdout={len(holdout_df)}"
        )

    train_feats = _df_to_features(train_df)
    val_feats = _df_to_features(val_df)
    holdout_feats = _df_to_features(holdout_df)

    y_tr = train_df["obs_snow_cm"].to_numpy()
    y_va = val_df["obs_snow_cm"].to_numpy()
    obs_holdout = holdout_df["obs_snow_cm"].to_numpy()

    X_tr_14 = _extract_14_features(train_feats)
    X_va_14 = _extract_14_features(val_feats)
    X_te_14 = _extract_14_features(holdout_feats)

    X_tr_18 = _extract_18_features(train_df, train_feats)
    X_va_18 = _extract_18_features(val_df, val_feats)
    X_te_18 = _extract_18_features(holdout_df, holdout_feats)

    # 1. Fit 18-feature CatBoost + LightGBM Teacher Ensemble
    print("Training 18-feature CatBoost + LightGBM Teacher Ensemble...", flush=True)
    teacher_tr, teacher_va, teacher_te, cb_te, lgb_te = _fit_teacher_ensemble(
        X_tr_18,
        y_tr,
        train_df["station_id"].to_numpy(),
        X_va_18,
        y_va,
        X_te_18,
    )
    teacher_q = fit_conformal_quantile_offset(y_va, teacher_va[:, 0], teacher_va[:, 2], 0.80)
    teacher_records = _make_records(obs_holdout, teacher_te, teacher_q)
    cb_records = _make_records(obs_holdout, cb_te, 0.0)
    lgb_records = _make_records(obs_holdout, lgb_te, 0.0)

    # 2. Student: 14-feature Distilled PyTorch Quantile MLP (EdgeModelV3WeightsSchema compatible)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    print(f"Training 14-feature Distilled Quantile MLP on {gpu_name}...", flush=True)
    mlp, mean_x, std_x, mlp_q, _, mlp_te, best_seed = _train_distilled_quantile_mlp(
        X_tr_14,
        y_tr,
        teacher_tr,
        X_va_14,
        y_va,
        teacher_va,
        X_te_14,
        device=device,
        seeds=(42, 137, 2025),
        epochs=args.epochs,
        residual=False,
    )
    mlp_records = _make_records(obs_holdout, mlp_te, mlp_q)

    # 3. Ablation: 18-feature Distilled Physics Residual Quantile MLP (CUDA)
    print(f"Training 18-feature Distilled Residual Quantile MLP on {gpu_name}...", flush=True)
    _, _, _, phys_q, _, phys_te, best_res_seed = _train_distilled_quantile_mlp(
        X_tr_18,
        y_tr,
        teacher_tr,
        X_va_18,
        y_va,
        teacher_va,
        X_te_18,
        device=device,
        seeds=(42, 137, 2025),
        epochs=args.epochs,
        residual=True,
    )
    phys_records = _make_records(obs_holdout, phys_te, phys_q)

    # 4. Baseline EdgeModelV3 (LGBM+Conformal)
    edge_v3 = EdgeModelV3().fit(
        train_feats,
        train_df["obs_swe_mm"].to_numpy(),
        train_df["obs_slr"].to_numpy(),
        n_estimators=28,
        max_depth=3,
        num_leaves=6,
    )
    edge_v3.version = "edge-ml-v3b"
    val_preds = [predict_joint_quantile_snow(f, weights=edge_v3) for f in val_feats]
    conformal_q = fit_conformal_quantile_offset(
        y_va,
        [p["snow_p10_cm"] for p in val_preds],
        [p["snow_p90_cm"] for p in val_preds],
        target_coverage=0.80,
    )
    edge_records = []
    for i, f in enumerate(holdout_feats):
        p = predict_joint_quantile_snow(f, weights=edge_v3)
        p10, p50, p90 = apply_conformal_quantile_calibration(
            p["snow_p10_cm"], p["snow_p50_cm"], p["snow_p90_cm"], conformal_q
        )
        edge_records.append(
            {
                "observed_snow_cm": float(obs_holdout[i]),
                "snow_p10_cm": p10,
                "snow_p50_cm": p50,
                "snow_p90_cm": p90,
            }
        )

    # Export distilled sequential MLP into EdgeModelV3WeightsSchema
    edge_v3.mlp = {
        "inputMean": [round(float(v), 4) for v in mean_x[0]],
        "inputStd": [round(max(1e-3, float(v)), 4) for v in std_x[0]],
        "conformalOffsetCm": round(float(mlp_q), 4),
        "layers": [
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[0].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[0].bias.detach().cpu().numpy()],
                "lnWeight": [round(float(w), 4) for w in mlp[1].weight.detach().cpu().numpy()],
                "lnBias": [round(float(b), 4) for b in mlp[1].bias.detach().cpu().numpy()],
            },
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[3].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[3].bias.detach().cpu().numpy()],
                "lnWeight": [round(float(w), 4) for w in mlp[4].weight.detach().cpu().numpy()],
                "lnBias": [round(float(b), 4) for b in mlp[4].bias.detach().cpu().numpy()],
            },
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[6].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[6].bias.detach().cpu().numpy()],
                "lnWeight": [round(float(w), 4) for w in mlp[7].weight.detach().cpu().numpy()],
                "lnBias": [round(float(b), 4) for b in mlp[7].bias.detach().cpu().numpy()],
            },
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[9].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[9].bias.detach().cpu().numpy()],
            },
        ],
    }

    dev_label = device.type.upper()
    distilled_key = f"Cirque Distilled Quantile MLP ({dev_label})"
    models_bench = {
        distilled_key: evaluate_probabilistic_skill(mlp_records),
        f"Cirque Physics-18 Distilled Residual MLP ({dev_label})": evaluate_probabilistic_skill(
            phys_records
        ),
        "Cirque Teacher Ensemble (CatBoost+LGBM 18-feat)": evaluate_probabilistic_skill(
            teacher_records
        ),
        "Cirque CatBoost MultiQuantile (18-feature)": evaluate_probabilistic_skill(cb_records),
        "Cirque LightGBM Quantile (18-feature)": evaluate_probabilistic_skill(lgb_records),
        "Cirque EdgeModelV3 (LGBM+Conformal)": evaluate_probabilistic_skill(edge_records),
        "NOAA HRRR 3km + Kuchera (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_kuchera_cm")
        ),
        "NOAA HRRR 3km 10:1 (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_10to1_cm")
        ),
        "NOAA HRRR 3km ASNOW (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_asnow_cm")
        ),
    }

    # 8-state Leave-Region-Out with Distilled Quantile MLP
    print("Running 8-state Leave-Region-Out (Distilled Quantile MLP)...", flush=True)
    lro_metrics: dict[str, dict[str, float]] = {}
    for state in TARGET_STATES:
        tr_all = df[df["state"] != state]
        te_sub = df[df["state"] == state]
        if len(tr_all) < 100 or len(te_sub) < 40:
            continue
        tr_sub = tr_all[tr_all["season"] <= 2024]
        va_sub = tr_all[tr_all["season"] == 2025]
        if va_sub.empty:
            va_sub = tr_all.iloc[-max(200, len(tr_all) // 5) :]
            tr_sub = tr_all.iloc[: -len(va_sub)]

        tr_f = _df_to_features(tr_sub)
        va_f = _df_to_features(va_sub)
        te_f = _df_to_features(te_sub)
        t_tr_s, t_va_s, _, _, _ = _fit_teacher_ensemble(
            _extract_18_features(tr_sub, tr_f),
            tr_sub["obs_snow_cm"].to_numpy(),
            tr_sub["station_id"].to_numpy(),
            _extract_18_features(va_sub, va_f),
            va_sub["obs_snow_cm"].to_numpy(),
            _extract_18_features(te_sub, te_f),
        )
        _, _, _, q_s, _, te_s, _ = _train_distilled_quantile_mlp(
            _extract_14_features(tr_f),
            tr_sub["obs_snow_cm"].to_numpy(),
            t_tr_s,
            _extract_14_features(va_f),
            va_sub["obs_snow_cm"].to_numpy(),
            t_va_s,
            _extract_14_features(te_f),
            device=device,
            seeds=(42,),
            epochs=min(160, args.epochs),
            residual=False,
        )
        lro_metrics[state] = evaluate_probabilistic_skill(
            _make_records(te_sub["obs_snow_cm"].to_numpy(), te_s, q_s)
        )

    edge_v3.metadata.update(
        {
            "trainingDataSource": manifest.source,
            "datasetId": manifest.dataset_id,
            "datasetSha256": ds_sha,
            "hardware": gpu_name,
            "states": manifest.states,
            "stationCount": manifest.station_count,
            "rowCount": manifest.row_count,
            "conformalOffsetCm": round(float(mlp_q), 4),
            "bestSeed": best_seed,
            "holdoutBenchmark": models_bench[distilled_key],
        }
    )

    weights_path = export_edge_model_v3(args.out_dir / "edge_model_v3.json", edge_v3)
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-hrrr3km-p3b"
    git_sha = args.git_sha.strip()
    if not git_sha:
        try:
            git_sha = subprocess.check_output(
                ["git", "rev-parse", "--short", "HEAD"], text=True
            ).strip()
        except Exception:
            git_sha = "unknown"

    run = ExperimentRun(
        run_id=run_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        git_sha=git_sha,
        hardware=gpu_name,
        dataset_id=manifest.dataset_id,
        dataset_sha256=ds_sha,
        split={"train": len(train_df), "val": len(val_df), "holdout": len(holdout_df)},
        hyperparameters={
            "teacher": "CatBoost MultiQuantile + LightGBM Quantile (18-feat, 3-fold OOF)",
            "student_arch": "14->128->64->32->3 LayerNorm+GELU",
            "seeds": [42, 137, 2025],
            "best_seed": best_seed,
            "best_res_seed": best_res_seed,
            "mlp_epochs": args.epochs,
            "batch_size": 512,
            "loss": "pinball+crps+mae+teacher_distill",
            "physics_features": list(PHYSICS_EXTRA_COLS),
        },
        models=models_bench,
        leave_region_out=lro_metrics,
        artifact_r2_key="models/edge_model_v3.json",
        artifact_size_bytes=int(weights_path.stat().st_size),
        artifact_sha256=sha256_file(weights_path),
    )
    save_experiment_run(run, args.out_dir)
    (args.out_dir / "run_record.json").write_text(
        (args.out_dir / f"{run_id}.json").read_text(encoding="utf-8"), encoding="utf-8"
    )

    print(
        f"\n=== Phase 3b: 2024-25 3km NOAA HRRR Operational Holdout "
        f"({manifest.station_count} stations, {manifest.states}, "
        f"{manifest.row_count} storms, {len(holdout_df)} holdout) ==="
    )
    for name, m in sorted(models_bench.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(
            f"  {name:55s} | MAE={m['mae_cm']:.2f}cm | RMSE={m['rmse_cm']:.2f}cm "
            f'| CRPS={m["crps_cm"]:.2f}cm | Brier12"={m["brier_12in"]:.4f} '
            f"| Cov80%={m['coverage_80pct']:.3f}"
        )
    print("\n8-State Leave-Region-Out (Distilled Quantile MLP):")
    for st, lm in lro_metrics.items():
        print(
            f"  {st}: MAE={lm['mae_cm']:.2f}cm | CRPS={lm['crps_cm']:.2f}cm | "
            f"Bias={lm['bias_cm']:+.2f}cm | Cov80%={lm['coverage_80pct']:.3f}"
        )
    print(
        f"\nExported {weights_path} ({weights_path.stat().st_size / 1024:.2f} KB) | Run: {run_id}"
    )


if __name__ == "__main__":
    main()
