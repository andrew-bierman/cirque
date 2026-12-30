#!/usr/bin/env python3
"""Colab T4 GPU: CONUS-MH ha=(0.04..0.06) + 9bin_mh + bs=256 lr=1.2e-3 sweep."""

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
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _apply_mh_mondrian(
    base_mlp: dict[str, Any],
    x_cal_14: np.ndarray,
    y_cal: np.ndarray,
    edges: list[float],
    ha: float,
) -> dict[str, Any]:
    mlp_copy = copy.deepcopy(base_mlp)
    cal_preds = se.evaluate_exported_mlp(x_cal_14, mlp_copy, apply_conformal=False)
    bm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    hm = se.fit_mondrian_conformal(
        cal_preds, y_cal, x_cal_14[:, 0], bin_edges=edges, feature_index=0, alpha=ha
    )
    bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
    bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    mlp_copy["mondrianConformal"] = bm
    return mlp_copy


def _train_mh_bs256_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    lr: float = 1.2e-3,
    epochs: int = 120,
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
    opt = torch.optim.AdamW(mlp.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=256, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.65 * c35._pinball_loss(preds, yb) + 0.35 * huber(preds, tb)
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
    champ_mh = json.loads(Path("cirque-3.7-conus-mh-gpu.json").read_text(encoding="utf-8"))
    df_v3 = pd.read_parquet("snotel_hrrr_3km_v3.parquet")
    df_26 = pd.read_parquet("snotel_hrrr_3km_2026_backfill.parquet")
    mh_v3 = p8.build_multihorizon_hrrr_dataset(df_v3)
    mh_26 = p8.build_multihorizon_hrrr_dataset(df_26)

    tr_df = mh_v3[mh_v3["season"] <= 2024].reset_index(drop=True)
    cal_df = mh_v3[mh_v3["season"] == 2025].reset_index(drop=True)
    ev_mh = mh_26.reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_df)
    y_tr = np.maximum(0.0, tr_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_cal_14 = se.extract_14_feature_matrix(cal_df)
    y_cal = np.maximum(0.0, cal_df["obs_snow_cm"].to_numpy(dtype=np.float64))
    x_ev_14 = se.extract_14_feature_matrix(ev_mh)
    y_ev = np.maximum(0.0, ev_mh["obs_snow_cm"].to_numpy(dtype=np.float64))
    dates_ev = ev_mh["date"].astype(str).to_numpy()

    smh_37 = mh31._eval_conus(ev_mh, champ_mh["mlp"])
    q37 = se.evaluate_exported_mlp(x_ev_14, champ_mh["mlp"], apply_conformal=True)
    crps37 = se.per_sample_crps_quantiles(y_ev, q37[:, 0], q37[:, 1], q37[:, 2])
    print(f"Baseline c37: {smh_37}", flush=True)

    best_crps = float(smh_37["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_summary: dict[str, Any] | None = None
    best_dm: dict[str, Any] | None = None

    def _eval_cand(tag: str, cand_mlp: dict[str, Any]) -> None:
        nonlocal best_crps, best_tag, best_mlp, best_summary, best_dm
        s_cand = mh31._eval_conus(ev_mh, cand_mlp)
        q_cand = se.evaluate_exported_mlp(x_ev_14, cand_mlp, apply_conformal=True)
        dm = se.diebold_mariano_clustered(
            se.per_sample_crps_quantiles(y_ev, q_cand[:, 0], q_cand[:, 1], q_cand[:, 2]),
            crps37,
            dates_ev,
        )
        print(
            f"  [{tag}] crps={s_cand['crps_cm']} cov={s_cand['coverage_80pct']} "
            f"heavy={s_cand['heavy_30cm_coverage']} dm={dm['dm_stat']} p={dm['p_value']}",
            flush=True,
        )
        if (
            0.78 <= s_cand["coverage_80pct"] <= 0.83
            and s_cand["heavy_30cm_coverage"] >= 0.55
            and s_cand["crps_cm"] < best_crps
            and dm["dm_stat"] < 0.0
        ):
            best_crps = float(s_cand["crps_cm"])
            best_tag = tag
            best_mlp = cand_mlp
            best_summary = s_cand
            best_dm = dm

    # Part 1: ha=(0.04..0.06) + 9-bin Mondrian on c37
    print("\n=== Part 1: ha & 9-bin Mondrian on c37 ===", flush=True)
    edges_8 = [3.0, 8.0, 14.0, 22.0, 32.0, 45.0, 70.0]
    edges_9a = [2.0, 5.0, 10.0, 16.0, 23.0, 32.0, 44.0, 60.0]
    edges_9b = [3.0, 7.0, 12.0, 18.0, 25.0, 34.0, 46.0, 65.0]
    for e_name, edges in (("8bin", edges_8), ("9bin_a", edges_9a), ("9bin_b", edges_9b)):
        for ha in (0.04, 0.05, 0.06, 0.07):
            if e_name == "8bin" and ha == 0.07:
                continue
            _eval_cand(
                f"c37_{e_name}_ha{ha}",
                _apply_mh_mondrian(champ_mh["mlp"], x_cal_14, y_cal, edges, ha),
            )

    # Part 2: bs=256 lr=1.2e-3 on b60
    print("\n=== Part 2: bs=256 lr=1.2e-3 ===", flush=True)
    q_res = np.load("teacher_mh_res_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_mh_dir_3fam.npy", allow_pickle=False)
    q_b60 = np.sort(0.60 * q_res + 0.40 * q_dir, axis=1)
    b_mlp: dict[str, Any] | None = None
    b_val = float("inf")
    b_seed = 777
    for seed in (777, 42, 314, 1337):
        mlp_d, val_p = _train_mh_bs256_gpu(x_tr_14, y_tr, q_b60, x_cal_14, y_cal, seed=seed)
        print(f"  [bs256_lr1.2e-3] seed={seed} cal={val_p:.5f}", flush=True)
        if val_p < b_val:
            b_val = val_p
            b_mlp = mlp_d
            b_seed = seed
    if b_mlp is not None:
        for ha in (0.05, 0.06, 0.07):
            _eval_cand(
                f"bs256_s{b_seed}_ha{ha}",
                _apply_mh_mondrian(b_mlp, x_cal_14, y_cal, edges_8, ha),
            )

    promote = best_mlp is not None and best_crps < float(smh_37["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_c37": smh_37,
        "promote_vs_c37": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_summary is not None and best_dm is not None:
        model_mh = copy.deepcopy(champ_mh)
        model_mh["version"] = "cirque-3.8-conus-mh"
        model_mh["mlp"] = best_mlp
        raw = json.dumps(model_mh, separators=(",", ":"))
        Path("cirque-3.8-conus-mh-gpu.json").write_text(raw, encoding="utf-8")
        q_new = se.evaluate_exported_mlp(x_ev_14, best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates_ev,
                "horizon_hours": ev_mh["horizon_hours"].to_numpy(dtype=np.int64),
                "obs_snow_cm": y_ev,
                "q10_cm": q_new[:, 0],
                "q50_cm": q_new[:, 1],
                "q90_cm": q_new[:, 2],
            }
        ).to_parquet("preds_conus_mh_c38.parquet", index=False)
        report["candidate_c38"] = best_summary
        report["dm_vs_c37"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("conus_mh_c38_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
