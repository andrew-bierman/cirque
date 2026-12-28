#!/usr/bin/env python3
"""Global v6_10yr 3-family Residual+Direct Teacher -> Distillation Sweep (Cirque-3.3-Global).

Strict zero-leakage protocol:
- Train: ``season <= 2023`` from ``global_mountain_arco_era5_v6_10yr.parquet``
- Calibrate & select: ``season == 2024`` (pinball loss for student distillation)
- Holdout: ``season == 2025`` across ``v4``, ``v5``, ``v6`` vs ``cirque-3.2-global-residual.json``
"""

from __future__ import annotations

import argparse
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
from sklearn.model_selection import GroupKFold

SCRIPT_DIR = Path(__file__).resolve().parent
ENGINE_SRC = SCRIPT_DIR.parent / "src"
sys.path.insert(0, str(SCRIPT_DIR))
sys.path.insert(0, str(ENGINE_SRC))

import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_global_cirque30 as g30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.physics.snow_quality import kuchera_slr  # noqa: E402

CACHE = Path.home() / ".cache/cirque/cirque32res"
DEFAULT_OUT = Path.home() / ".cache/cirque-ml/global_c33"


def _kuchera_baseline_cm(df: pd.DataFrame) -> np.ndarray:
    swe_mm = np.maximum(0.0, df["nwp_p50_swe_mm"].fillna(0.0).to_numpy(dtype=np.float64))
    temp_c = df["temp_c"].fillna(0.0).to_numpy(dtype=np.float64)
    rh_pct = df["rh_pct"].fillna(85.0).to_numpy(dtype=np.float64)
    wind_kph = df["ridge_wind_kph"].fillna(15.0).to_numpy(dtype=np.float64)
    t500_c = df["temp_500mb_c"].fillna(-20.0).to_numpy(dtype=np.float64)
    slr = np.array(
        [
            kuchera_slr(float(t), float(r), float(w), float(t5))
            for t, r, w, t5 in zip(temp_c, rh_pct, wind_kph, t500_c, strict=True)
        ],
        dtype=np.float64,
    )
    return np.maximum(0.0, swe_mm * slr / 10.0)


def _extract_teacher_features(df: pd.DataFrame, baseline_cm: np.ndarray) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    extra = np.column_stack(
        [
            baseline_cm,
            df["rh_pct"].fillna(85.0).to_numpy(dtype=np.float64),
            df["temp_500mb_c"].fillna(-20.0).to_numpy(dtype=np.float64),
            df["ivt_proxy"].fillna(0.0).to_numpy(dtype=np.float64),
            df["lapse_rate_c_per_km"].fillna(0.0).to_numpy(dtype=np.float64),
            df["upwind_lift_15km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["barrier_shadow_45km_m"].fillna(0.0).to_numpy(dtype=np.float64),
            df["horizon_hours"].fillna(24.0).to_numpy(dtype=np.float64),
            df["elevation_m"].fillna(2000.0).to_numpy(dtype=np.float64),
        ]
    )
    return np.hstack([base14, extra])


def _oof_3family_teacher(
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    n_jobs: int,
    label: str,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/5 (n_jobs={n_jobs})...", flush=True)
        cb = CatBoostRegressor(
            loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
            iterations=900,
            learning_rate=0.045,
            depth=7,
            random_seed=seed + fold,
            task_type="CPU",
            thread_count=n_jobs,
            verbose=0,
        )
        cb.fit(x_teacher[tr_idx], y_target[tr_idx])
        oof_cb[va_idx] = cb.predict(x_teacher[va_idx])

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            lgbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=600,
                learning_rate=0.04,
                num_leaves=47,
                min_child_samples=40,
                subsample=0.85,
                subsample_freq=1,
                colsample_bytree=0.85,
                n_jobs=n_jobs,
                random_state=seed + fold * 10 + q_idx,
                verbose=-1,
            )
            lgbm.fit(x_teacher[tr_idx], y_target[tr_idx])
            oof_lgb[va_idx, q_idx] = lgbm.predict(x_teacher[va_idx])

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
                nthread=n_jobs,
                random_state=seed + fold * 10 + q_idx,
            )
            xgbm.fit(x_teacher[tr_idx], y_target[tr_idx])
            oof_xgb[va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    raw_oof = 0.40 * oof_cb + 0.35 * oof_lgb + 0.25 * oof_xgb
    if baseline_cm is not None:
        q_oof = np.maximum(0.0, baseline_cm[:, None] + raw_oof)
    else:
        q_oof = np.maximum(0.0, raw_oof)
    q_oof.sort(axis=1)
    return q_oof


def _load_or_train(
    cache_path: Path,
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    n_jobs: int,
    label: str,
) -> np.ndarray:
    if cache_path.is_file():
        arr = np.load(cache_path, allow_pickle=False)
        if arr.shape == (len(y_target), 3) and np.all(np.isfinite(arr)):
            print(f"Loaded cached {label} teacher from {cache_path}", flush=True)
            return arr
    oof = _oof_3family_teacher(
        x_teacher, y_target, groups, baseline_cm=baseline_cm, seed=seed, n_jobs=n_jobs, label=label
    )
    tmp = cache_path.with_name(cache_path.name + ".tmp.npy")
    np.save(tmp, oof)
    tmp.replace(cache_path)
    return oof


def _train_distilled_student(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    teacher_weight: float,
    epochs: int = 85,
    lr: float = 2.0e-3,
    huber_beta: float = 1.25,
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


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Global c33 Residual+Direct blend")
    parser.add_argument("--data-dir", type=Path, default=CACHE)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--n-jobs", type=int, default=8)
    args = parser.parse_args()

    torch.set_num_threads(max(1, args.n_jobs))
    args.out_dir.mkdir(parents=True, exist_ok=True)

    champ_path = args.data_dir / "cirque-3.2-global-residual.json"
    base_champ = json.loads(champ_path.read_text(encoding="utf-8"))
    c30._validate_edge_model(base_champ)

    v4 = pd.read_parquet(args.data_dir / "global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet(args.data_dir / "global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet(args.data_dir / "global_mountain_arco_era5_v6_10yr.parquet")

    tr_g = v6[v6["season"] <= 2023].reset_index(drop=True)
    cal_g = v6[v6["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    g30.require_rows(
        train=tr_g, calibration=cal_g, holdout_v4=ev_v4, holdout_v5=ev_v5, holdout_v6=ev_v6
    )

    base_tr = _kuchera_baseline_cm(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    y_res_tr = y_tr - base_tr
    x_tr_teacher = _extract_teacher_features(tr_g, base_tr)
    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal_14 = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = _load_or_train(
        args.out_dir / "teacher_res_3fam.npy",
        x_tr_teacher,
        y_res_tr,
        g_tr,
        baseline_cm=base_tr,
        seed=323,
        n_jobs=args.n_jobs,
        label="res",
    )
    q_dir = _load_or_train(
        args.out_dir / "teacher_dir_3fam.npy",
        x_tr_teacher,
        y_tr,
        g_tr,
        baseline_cm=None,
        seed=333,
        n_jobs=args.n_jobs,
        label="dir",
    )
    res_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_res[:, 0], q_res[:, 1], q_res[:, 2]))
    )
    dir_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_dir[:, 0], q_dir[:, 1], q_dir[:, 2]))
    )
    q_blend70 = 0.70 * q_res + 0.30 * q_dir
    q_blend70.sort(axis=1)
    blend70_crps = float(
        np.mean(
            se.per_sample_crps_quantiles(
                y_tr, q_blend70[:, 0], q_blend70[:, 1], q_blend70[:, 2]
            )
        )
    )
    print(
        f"Teacher OOF CRPS: res={res_crps:.4f}, dir={dir_crps:.4f}, blend70={blend70_crps:.4f}",
        flush=True,
    )

    configs = [
        ("res_tw0.45", q_res, 0.45),
        ("res_tw0.60", q_res, 0.60),
        ("blend70_tw0.45", q_blend70, 0.45),
        ("blend70_tw0.60", q_blend70, 0.60),
    ]
    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, teacher_q, tw in configs:
        for seed in (42, 108, 208, 314, 512, 777):
            mlp_dict, val_pinball = _train_distilled_student(
                x_tr_14,
                y_tr,
                teacher_q,
                x_cal_14,
                y_cal,
                seed=seed,
                teacher_weight=tw,
            )
            print(f"  [{tag}] seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_tag = tag
                best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")

    model_c33 = copy.deepcopy(base_champ)
    model_c33["version"] = "cirque-3.3-global"
    model_c33["mlp"] = best_mlp
    out_model = args.out_dir / "cirque-3.3-global.json"
    c30._save_edge_model(out_model, model_c33)

    s4_champ = _eval_split(ev_v4, base_champ["mlp"])
    s4_c33 = _eval_split(ev_v4, model_c33["mlp"])
    s5_champ = _eval_split(ev_v5, base_champ["mlp"])
    s5_c33 = _eval_split(ev_v5, model_c33["mlp"])
    s6_champ = _eval_split(ev_v6, base_champ["mlp"])
    s6_c33 = _eval_split(ev_v6, model_c33["mlp"])

    gate_passed = (
        s4_c33["crps_cm"] < s4_champ["crps_cm"]
        and s5_c33["crps_cm"] < s5_champ["crps_cm"]
        and s6_c33["crps_cm"] < s6_champ["crps_cm"]
        and 0.78 <= s4_c33["coverage_80pct"] <= 0.83
        and 0.78 <= s5_c33["coverage_80pct"] <= 0.83
        and 0.78 <= s6_c33["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "teacher_oof_crps": {
            "res": round(res_crps, 4),
            "dir": round(dir_crps, 4),
            "blend70": round(blend70_crps, 4),
        },
        "artifact_kb": round(out_model.stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_2_global_residual": s4_champ, "cirque_3_3_global": s4_c33},
        "v5": {"cirque_3_2_global_residual": s5_champ, "cirque_3_3_global": s5_c33},
        "v6": {"cirque_3_2_global_residual": s6_champ, "cirque_3_3_global": s6_c33},
    }
    c30._write_json_atomic(
        args.out_dir / "scientific_benchmark_global_c33.json",
        report,
        indent=2,
        nan_to_null=True,
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
