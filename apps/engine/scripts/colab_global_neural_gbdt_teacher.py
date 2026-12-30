#!/usr/bin/env python3
"""Colab T4 GPU: 5-fold 23f Deep Quantile ResNet + 3-family GBDT teacher blend -> Global v7."""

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

if Path("/content/global_mountain_arco_era5_v7.parquet").exists():
    os.chdir("/content")

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_auxq95_sweep as c35  # noqa: E402
import colab_conus_neural_gbdt_teacher as nng  # noqa: E402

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


def _extract_23(df: pd.DataFrame) -> np.ndarray:
    base14 = se.extract_14_feature_matrix(df)
    kuch = _kuchera_baseline_cm(df)
    extra = np.column_stack(
        [
            kuch,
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


def _eval_split(df: pd.DataFrame, mlp_dict: dict[str, Any]) -> dict[str, float]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, mlp_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    print(f"Device: {'cuda' if torch.cuda.is_available() else 'cpu'}", flush=True)
    champ = json.loads(Path("cirque-3.5-global-gpu.json").read_text(encoding="utf-8"))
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
    x_tr_23 = _extract_23(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    q_res = np.load("teacher_res_3fam_v7.npy", allow_pickle=False)
    q_dir = np.load("teacher_dir_3fam_v7.npy", allow_pickle=False)
    q_gbdt = 0.60 * q_res + 0.40 * q_dir
    q_gbdt.sort(axis=1)

    # Pad 23 -> 24 with zero column or reuse DeepQuantileResNet24(23)
    x_tr_24 = np.hstack([x_tr_23, np.zeros((len(x_tr_23), 1), dtype=np.float64)])
    q_nn23 = nng._oof_nn24_teacher(x_tr_24, y_tr, g_tr, seed=808)

    gbdt_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_gbdt[:, 0], q_gbdt[:, 1], q_gbdt[:, 2]))
    )
    nn23_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_nn23[:, 0], q_nn23[:, 1], q_nn23[:, 2]))
    )
    q_mix15 = 0.85 * q_gbdt + 0.15 * q_nn23
    q_mix15.sort(axis=1)
    q_mix25 = 0.75 * q_gbdt + 0.25 * q_nn23
    q_mix25.sort(axis=1)
    m15_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_mix15[:, 0], q_mix15[:, 1], q_mix15[:, 2]))
    )
    m25_crps = float(
        np.mean(se.per_sample_crps_quantiles(y_tr, q_mix25[:, 0], q_mix25[:, 1], q_mix25[:, 2]))
    )
    print(
        f"Global OOF CRPS: gbdt={gbdt_crps:.4f}, nn23={nn23_crps:.4f}, "
        f"mix15={m15_crps:.4f}, mix25={m25_crps:.4f}",
        flush=True,
    )

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_tag = ""
    best_seed = 42

    for tag, tq in (("mix15_tw0.25", q_mix15), ("mix25_tw0.25", q_mix25)):
        for seed in (42, 314, 777, 1337):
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
    best_mlp["mondrianConformal"] = base_m

    model_c36 = copy.deepcopy(champ)
    model_c36["version"] = "cirque-3.6-global"
    model_c36["mlp"] = best_mlp
    Path("cirque-3.6-global-nngbdt.json").write_text(
        json.dumps(model_c36, separators=(",", ":")), encoding="utf-8"
    )

    s4_35, s4_36 = _eval_split(ev_v4, champ["mlp"]), _eval_split(ev_v4, model_c36["mlp"])
    s5_35, s5_36 = _eval_split(ev_v5, champ["mlp"]), _eval_split(ev_v5, model_c36["mlp"])
    s6_35, s6_36 = _eval_split(ev_v6, champ["mlp"]), _eval_split(ev_v6, model_c36["mlp"])
    s7_35, s7_36 = _eval_split(ev_v7, champ["mlp"]), _eval_split(ev_v7, model_c36["mlp"])

    gate_passed = (
        s4_36["crps_cm"] < s4_35["crps_cm"]
        and s5_36["crps_cm"] < s5_35["crps_cm"]
        and s6_36["crps_cm"] < s6_35["crps_cm"]
        and s7_36["crps_cm"] < s7_35["crps_cm"]
        and 0.78 <= s4_36["coverage_80pct"] <= 0.83
        and 0.78 <= s5_36["coverage_80pct"] <= 0.83
        and 0.78 <= s6_36["coverage_80pct"] <= 0.83
        and 0.78 <= s7_36["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_config": best_tag,
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "oof_crps": {
            "gbdt": round(gbdt_crps, 4),
            "nn23": round(nn23_crps, 4),
            "mix15": round(m15_crps, 4),
            "mix25": round(m25_crps, 4),
        },
        "artifact_kb": round(Path("cirque-3.6-global-nngbdt.json").stat().st_size / 1024.0, 2),
        "gate_passed": gate_passed,
        "v4": {"cirque_3_5_global": s4_35, "cirque_3_6_global": s4_36},
        "v5": {"cirque_3_5_global": s5_35, "cirque_3_6_global": s5_36},
        "v6": {"cirque_3_5_global": s6_35, "cirque_3_6_global": s6_36},
        "v7": {"cirque_3_5_global": s7_35, "cirque_3_6_global": s7_36},
    }
    Path("scientific_benchmark_global_nngbdt_c36.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
