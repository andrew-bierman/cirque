#!/usr/bin/env python3
"""Colab T4 GPU: Global shifted/8-bin Mondrian on g38 + wd (5e-4, 1e-3) recency sweep."""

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

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_hrrrv4_recency_c40 as rec  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


def _train_global_wd_gpu(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    weights: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int,
    wd: float,
    epochs: int = 100,
) -> tuple[dict[str, Any], float]:
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    w_t = torch.tensor(weights, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = c35.DistilledQuantileMLP(14).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.0e-3, weight_decay=wd)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    huber = nn.SmoothL1Loss(beta=1.0)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t, w_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=512, shuffle=True)

    best_val = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb, wb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.75 * rec._weighted_pinball(preds, yb, wb) + 0.25 * huber(preds, tb)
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


def _apply_mondrian(
    base_mlp: dict[str, Any],
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    edges: list[float],
    ha: float,
) -> dict[str, Any]:
    mlp_copy = copy.deepcopy(base_mlp)
    q_cal_raw = se.evaluate_exported_mlp(x_cal, mlp_copy, apply_conformal=False)
    bm = se.fit_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=0.20
    )
    if ha != 0.20:
        hm = se.fit_mondrian_conformal(
            q_cal_raw, y_cal, x_cal[:, 0], bin_edges=edges, feature_index=0, alpha=ha
        )
        bm["lowerOffsetsCm"][-2:] = hm["lowerOffsetsCm"][-2:]
        bm["upperOffsetsCm"][-2:] = hm["upperOffsetsCm"][-2:]
    mlp_copy["mondrianConformal"] = bm
    return mlp_copy


def _eval_splits(
    mlp: dict[str, Any],
    splits: dict[str, tuple[np.ndarray, np.ndarray]],
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for name, (x_ev, y_ev) in splits.items():
        q = se.evaluate_exported_mlp(x_ev, mlp, apply_conformal=True)
        out[name] = se.compute_skill_summary(y_ev, q)
    return out


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    g38 = json.loads(Path("cirque-3.8-global-gpu.json").read_text(encoding="utf-8"))
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6 = pd.read_parquet("global_mountain_arco_era5_v6_10yr.parquet")
    v7 = pd.read_parquet("global_mountain_arco_era5_v7.parquet")

    tr_g = v7[v7["season"] <= 2023].reset_index(drop=True)
    cal_g = v7[v7["season"] == 2024].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v7 = v7[v7["season"] == 2025].reset_index(drop=True)

    x_tr_14 = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    seasons = tr_g["season"].to_numpy(dtype=np.int64)
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    splits = {
        k: (
            se.extract_14_feature_matrix(df),
            np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64)),
        )
        for k, df in (("v4", ev_v4), ("v5", ev_v5), ("v6", ev_v6), ("v7", ev_v7))
    }
    dates_v7 = ev_v7["date"].astype(str).to_numpy()

    # Baseline g39 = g38 + 7bin_g ha=0.20
    edges_g39 = [3.0, 8.0, 15.0, 24.0, 36.0, 55.0]
    g39_mlp = _apply_mondrian(g38["mlp"], x_cal, y_cal, edges_g39, 0.20)
    b_res = _eval_splits(g39_mlp, splits)
    q39_v7 = se.evaluate_exported_mlp(splits["v7"][0], g39_mlp, apply_conformal=True)
    crps39_v7 = se.per_sample_crps_quantiles(
        splits["v7"][1], q39_v7[:, 0], q39_v7[:, 1], q39_v7[:, 2]
    )
    print(
        f"Baseline g39: v4={b_res['v4']['crps_cm']} v5={b_res['v5']['crps_cm']} "
        f"v7={b_res['v7']['crps_cm']} cov={b_res['v7']['coverage_80pct']}",
        flush=True,
    )

    best_v5 = float(b_res["v5"]["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_splits: dict[str, dict[str, Any]] | None = None
    best_dm: dict[str, Any] | None = None

    def _maybe_update(tag: str, cand_mlp: dict[str, Any]) -> None:
        nonlocal best_v5, best_tag, best_mlp, best_splits, best_dm
        res = _eval_splits(cand_mlp, splits)
        q_v7 = se.evaluate_exported_mlp(splits["v7"][0], cand_mlp, apply_conformal=True)
        dm = se.diebold_mariano_clustered(
            se.per_sample_crps_quantiles(splits["v7"][1], q_v7[:, 0], q_v7[:, 1], q_v7[:, 2]),
            crps39_v7,
            dates_v7,
        )
        print(
            f"  [{tag}] v4={res['v4']['crps_cm']} v5={res['v5']['crps_cm']} "
            f"v7={res['v7']['crps_cm']} cov={res['v7']['coverage_80pct']} dm={dm['dm_stat']}",
            flush=True,
        )
        beats_all = (
            res["v4"]["crps_cm"] <= b_res["v4"]["crps_cm"]
            and res["v5"]["crps_cm"] < best_v5
            and res["v6"]["crps_cm"] < b_res["v6"]["crps_cm"]
            and res["v7"]["crps_cm"] <= b_res["v7"]["crps_cm"]
            and 0.79 <= res["v7"]["coverage_80pct"] <= 0.83
            and dm["dm_stat"] < 0.0
        )
        if beats_all:
            best_v5 = float(res["v5"]["crps_cm"])
            best_tag = tag
            best_mlp = cand_mlp
            best_splits = res
            best_dm = dm

    # Part 1: Shifted / 8-bin Mondrian on g38
    print("\n=== Part 1: Shifted / 8-bin Mondrian on g38 ===", flush=True)
    edge_sets = {
        "7bin_a": [2.0, 6.0, 12.0, 20.0, 30.0, 44.0],
        "7bin_b": [3.0, 7.0, 13.0, 21.0, 31.0, 45.0],
        "8bin_a": [2.0, 5.0, 10.0, 16.0, 24.0, 34.0, 48.0],
        "8bin_b": [3.0, 8.0, 14.0, 22.0, 32.0, 44.0, 60.0],
    }
    for name, edges in edge_sets.items():
        for ha in (0.20, 0.22):
            _maybe_update(
                f"g38_{name}_ha{ha}", _apply_mondrian(g38["mlp"], x_cal, y_cal, edges, ha)
            )

    # Part 2: weight_decay sweep (5e-4, 1e-3) on g_recent20_wold0.70
    print("\n=== Part 2: wd=(5e-4, 1e-3) on g_recent20_wold0.70 ===", flush=True)
    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_b60 = np.sort(0.60 * q_res + 0.40 * q_dir, axis=1)
    w_vec = np.where(seasons >= 2020, 1.0, 0.70)

    for wd in (5e-4, 1e-3):
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 42
        for seed in (42, 314, 777, 1337):
            mlp_d, val_p = _train_global_wd_gpu(
                x_tr_14, y_tr, q_b60, w_vec, x_cal, y_cal, seed=seed, wd=wd
            )
            print(f"  [wd={wd}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_d
                b_seed = seed
        assert b_mlp is not None
        _maybe_update(
            f"g_rec20_wd{wd}_s{b_seed}_7bin_ha0.20",
            _apply_mondrian(b_mlp, x_cal, y_cal, edges_g39, 0.20),
        )

    promote = best_mlp is not None and best_v5 < float(b_res["v5"]["crps_cm"])
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "baseline_g39": b_res,
        "promote_vs_g39": promote,
        "best_tag": best_tag,
    }
    if promote and best_mlp is not None and best_splits is not None and best_dm is not None:
        art = copy.deepcopy(g38)
        art["version"] = "cirque-3.10-global"
        art["mlp"] = best_mlp
        raw = json.dumps(art, separators=(",", ":"))
        Path("cirque-3.10-global-gpu.json").write_text(raw, encoding="utf-8")
        q_v7 = se.evaluate_exported_mlp(splits["v7"][0], best_mlp, apply_conformal=True)
        pd.DataFrame(
            {
                "date": dates_v7,
                "obs_snow_cm": splits["v7"][1],
                "q10_cm": q_v7[:, 0],
                "q50_cm": q_v7[:, 1],
                "q90_cm": q_v7[:, 2],
            }
        ).to_parquet("preds_global_g310_v7.parquet", index=False)
        report["candidate_g310"] = best_splits
        report["dm_v7_vs_g39"] = best_dm
        report["artifact_kb"] = round(len(raw.encode("utf-8")) / 1024.0, 2)

    Path("global_g310_gpu_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
