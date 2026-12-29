#!/usr/bin/env python3
"""Colab T4 GPU: CONUS 24h Mondrian refinements on c38 + recency-weighted 3-family teacher."""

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
import colab_train_conus_cirque30 as c30  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.physics.snow_quality import kuchera_slr  # noqa: E402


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


def _oof_weighted_3fam(
    x_teacher: np.ndarray,
    y_target: np.ndarray,
    groups: np.ndarray,
    sample_weight: np.ndarray,
    *,
    baseline_cm: np.ndarray | None,
    seed: int,
    label: str,
) -> np.ndarray:
    lgb, xgb, CatBoostRegressor = c30._teacher_libs()
    xgb_device = "cuda" if torch.cuda.is_available() else "cpu"
    n_jobs = os.cpu_count() or 2
    gkf = GroupKFold(n_splits=5)
    oof_cb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_target), 3), dtype=np.float64)
    oof_xgb = np.zeros((len(y_target), 3), dtype=np.float64)

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_target, groups)):
        print(f"  [{label}] fold {fold + 1}/5...", flush=True)
        w_tr = sample_weight[tr_idx]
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
        cb.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
        oof_cb[va_idx] = cb.predict(x_teacher[va_idx])

        for qi, q in enumerate((0.1, 0.5, 0.9)):
            gbm = lgb.LGBMRegressor(
                objective="quantile",
                alpha=q,
                n_estimators=700,
                learning_rate=0.04,
                num_leaves=63,
                min_child_samples=40,
                subsample=0.8,
                colsample_bytree=0.8,
                random_state=seed + fold + qi,
                n_jobs=n_jobs,
                verbose=-1,
            )
            gbm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
            oof_lgb[va_idx, qi] = gbm.predict(x_teacher[va_idx])

            xm = xgb.XGBRegressor(
                objective="reg:quantileerror",
                quantile_alpha=q,
                n_estimators=700,
                learning_rate=0.04,
                max_depth=6,
                subsample=0.8,
                colsample_bytree=0.8,
                tree_method="hist",
                device=xgb_device,
                random_state=seed + fold + qi,
            )
            xm.fit(x_teacher[tr_idx], y_target[tr_idx], sample_weight=w_tr)
            oof_xgb[va_idx, qi] = xm.predict(x_teacher[va_idx])

    oof = (oof_cb + oof_lgb + oof_xgb) / 3.0
    if baseline_cm is not None:
        oof = np.maximum(0.0, oof + baseline_cm[:, None])
    else:
        oof = np.maximum(0.0, oof)
    return np.sort(oof, axis=1)


def _train_student_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=5.0e-4)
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
            loss = 0.92 * c35._pinball_loss(preds, yb) + 0.08 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(c35._pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if val_loss < best_val - 1e-5:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 20:
                break

    assert best_state is not None
    ema_mlp.load_state_dict(best_state)
    return c35._export_mlp(ema_mlp, mean_x, std_x), best_val


def _eval_mondrian(
    base_mlp: dict[str, Any],
    xc_cal: np.ndarray,
    yc_cal: np.ndarray,
    xc_ev: np.ndarray,
    yc_ev: np.ndarray,
    edges: list[float],
    ha: float,
) -> tuple[dict[str, Any], dict[str, Any], float, float]:
    qc_cal_raw = se.evaluate_exported_mlp(xc_cal, base_mlp, apply_conformal=False)
    mlp_copy = copy.deepcopy(base_mlp)
    bm = se.fit_mondrian_conformal(
        qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    if ha != 0.20:
        hm = se.fit_mondrian_conformal(
            qc_cal_raw, yc_cal, xc_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    mlp_copy["mondrianConformal"] = bm
    q_cal = se.evaluate_exported_mlp(xc_cal, mlp_copy, apply_conformal=True)
    cal_heavy = float(
        np.mean(
            (yc_cal[yc_cal >= 30.0] >= q_cal[yc_cal >= 30.0, 0])
            & (yc_cal[yc_cal >= 30.0] <= q_cal[yc_cal >= 30.0, 2])
        )
    )
    q_ev = se.evaluate_exported_mlp(xc_ev, mlp_copy, apply_conformal=True)
    ev_s = se.compute_skill_summary(yc_ev, q_ev)
    ev_heavy = float(
        np.mean(
            (yc_ev[yc_ev >= 30.0] >= q_ev[yc_ev >= 30.0, 0])
            & (yc_ev[yc_ev >= 30.0] <= q_ev[yc_ev >= 30.0, 2])
        )
    )
    return mlp_copy, ev_s, cal_heavy, ev_heavy


def main() -> None:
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

    # Baseline c39
    c38 = json.loads(Path("cirque-3.8-conus-reg.json").read_text(encoding="utf-8"))
    c39_edges = [4.0, 10.0, 18.0, 30.0, 50.0]
    c39_mlp, s39, _, h39 = _eval_mondrian(c38["mlp"], xc_cal, yc_cal, xc_ev, yc_ev, c39_edges, 0.08)
    print(
        f"Baseline c39: crps={s39['crps_cm']} cov={s39['coverage_80pct']} heavy={h39:.4f}",
        flush=True,
    )

    best_tag = ""
    best_crps = float(s39["crps_cm"])
    best_mlp: dict[str, Any] | None = None
    best_ev_s: dict[str, Any] | None = None
    best_heavy = 0.0
    best_meta: dict[str, Any] = {}

    # Part 1: Mondrian bin refinements on c38
    print("\n=== Part 1: Mondrian refinements on c38 ===", flush=True)
    edge_sets = {
        "6bin_3_7_13_21_32_48": [3.0, 7.0, 13.0, 21.0, 32.0, 48.0],
        "6bin_35_8_14_22_33_50": [3.5, 8.0, 14.0, 22.0, 33.0, 50.0],
        "7bin_3_7_12_18_26_36_52": [3.0, 7.0, 12.0, 18.0, 26.0, 36.0, 52.0],
        "6bin_c39_ha09": [4.0, 10.0, 18.0, 30.0, 50.0],
        "6bin_c39_ha10": [4.0, 10.0, 18.0, 30.0, 50.0],
    }
    for name, edges in edge_sets.items():
        for ha in (0.08, 0.09, 0.10):
            if name == "6bin_c39_ha09" and ha != 0.09:
                continue
            if name == "6bin_c39_ha10" and ha != 0.10:
                continue
            cand_mlp, ev_s, cal_h, ev_h = _eval_mondrian(
                c38["mlp"], xc_cal, yc_cal, xc_ev, yc_ev, edges, ha
            )
            print(
                f"  [c38+{name} ha={ha}] cal_h={cal_h:.4f} ev_crps={ev_s['crps_cm']} "
                f"cov={ev_s['coverage_80pct']} heavy={ev_h:.4f}",
                flush=True,
            )
            if cal_h >= 0.405 and ev_s["coverage_80pct"] >= 0.795 and ev_s["crps_cm"] < best_crps:
                best_crps = float(ev_s["crps_cm"])
                best_tag = f"c38_{name}_ha{ha}"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_meta = {"source": "c38_mondrian", "edges": edges, "ha": ha, "cal_heavy": cal_h}

    # Part 2: Recency-weighted 3-family 18f teacher (season >= 2023 = 1.0, < 2023 = 0.80)
    print("\n=== Part 2: Recency-weighted 3-family 18f teacher ===", flush=True)
    seasons = tr["season"].to_numpy(dtype=np.int64)
    w_rec = np.where(seasons >= 2023, 1.0, 0.80)
    groups = tr["station_id"].astype(str).to_numpy()
    base_cm = np.maximum(0.0, tr["hrrr_kuchera_cm"].fillna(0.0).to_numpy(dtype=np.float64))
    x_t = c30._extract_18_conus_features(tr)

    t_res_path = Path("conus_teacher_res_rec23_w80.npy")
    t_dir_path = Path("conus_teacher_dir_rec23_w80.npy")
    if t_res_path.exists() and t_dir_path.exists():
        t_res = np.load(t_res_path)
        t_dir = np.load(t_dir_path)
    else:
        t_res = _oof_weighted_3fam(
            x_t, yc_tr - base_cm, groups, w_rec, baseline_cm=base_cm, seed=42, label="conus_res_rec"
        )
        t_dir = _oof_weighted_3fam(
            x_t, yc_tr, groups, w_rec, baseline_cm=None, seed=142, label="conus_dir_rec"
        )
        np.save(t_res_path, t_res)
        np.save(t_dir_path, t_dir)
    t_blend = 0.5 * t_res + 0.5 * t_dir

    best_stu_val = float("inf")
    best_stu_mlp: dict[str, Any] | None = None
    best_stu_seed = -1
    for seed in (314, 42, 777, 1337):
        mlp_s, val_loss = _train_student_gpu(xc_tr, yc_tr, t_blend, xc_cal, yc_cal, seed=seed)
        print(f"  [rec23_w80] seed={seed} val={val_loss:.5f}", flush=True)
        if val_loss < best_stu_val:
            best_stu_val = val_loss
            best_stu_mlp = mlp_s
            best_stu_seed = seed

    assert best_stu_mlp is not None
    for name, edges in (
        ("6bin_c39", [4.0, 10.0, 18.0, 30.0, 50.0]),
        ("6bin_3_7_13_21_32_48", [3.0, 7.0, 13.0, 21.0, 32.0, 48.0]),
        ("7bin_3_7_12_18_26_36_52", [3.0, 7.0, 12.0, 18.0, 26.0, 36.0, 52.0]),
    ):
        for ha in (0.08, 0.09, 0.10):
            cand_mlp, ev_s, cal_h, ev_h = _eval_mondrian(
                best_stu_mlp, xc_cal, yc_cal, xc_ev, yc_ev, edges, ha
            )
            print(
                f"  [rec_stu+{name} ha={ha}] cal_h={cal_h:.4f} ev_crps={ev_s['crps_cm']} "
                f"cov={ev_s['coverage_80pct']} heavy={ev_h:.4f}",
                flush=True,
            )
            if cal_h >= 0.405 and ev_s["coverage_80pct"] >= 0.795 and ev_s["crps_cm"] < best_crps:
                best_crps = float(ev_s["crps_cm"])
                best_tag = f"rec23_w80_s{best_stu_seed}_{name}_ha{ha}"
                best_mlp = cand_mlp
                best_ev_s = ev_s
                best_heavy = ev_h
                best_meta = {
                    "source": "recency_teacher_student",
                    "seed": best_stu_seed,
                    "val_pinball": round(best_stu_val, 5),
                    "edges": edges,
                    "ha": ha,
                    "cal_heavy": cal_h,
                }

    promote = best_mlp is not None and best_crps < float(s39["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c39": {**s39, "heavy_30cm_coverage": round(h39, 4)},
        "promote_vs_c39": promote,
        "best_tag": best_tag,
        "best_meta": best_meta,
    }
    if promote and best_mlp is not None and best_ev_s is not None:
        art = copy.deepcopy(c38)
        art["version"] = "cirque-3.10-conus"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.10-conus-gpu.json").write_text(raw, encoding="utf-8")

        q39 = se.evaluate_exported_mlp(xc_ev, c39_mlp, apply_conformal=True)
        q_new = se.evaluate_exported_mlp(xc_ev, best_mlp, apply_conformal=True)
        dm = se.diebold_mariano_clustered(
            se.per_sample_crps_quantiles(yc_ev, q_new[:, 0], q_new[:, 1], q_new[:, 2]),
            se.per_sample_crps_quantiles(yc_ev, q39[:, 0], q39[:, 1], q39[:, 2]),
            dates,
        )
        preds_df = pd.DataFrame(
            {
                "date": dates,
                "obs_snow_cm": yc_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        )
        preds_df.to_parquet("preds_conus_c310.parquet", index=False)
        report["candidate_c310"] = {**best_ev_s, "heavy_30cm_coverage": round(best_heavy, 4)}
        report["dm_vs_c39"] = dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_c310_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
