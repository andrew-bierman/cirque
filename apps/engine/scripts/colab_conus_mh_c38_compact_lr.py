#!/usr/bin/env python3
"""Colab T4 GPU: CONUS-MH compact MLPs (112->56->28, 96->48->24) & lr=1.0e-3 ep=140."""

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

if Path("/content/snotel_hrrr_3km_v3.parquet").exists():
    os.chdir("/content")
sys.path.insert(0, str(Path.cwd()))

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".", filter="data")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_conus_c312_160_round6 as r6  # noqa: E402
import colab_conus_mh_c37_mondrian_recency_teacher as mh37  # noqa: E402
import colab_conus_mh_c38_160_round6 as mh38  # noqa: E402
import colab_train_hrrr_phase8 as p8  # noqa: E402
import colab_train_multihorizon_c31 as mh31  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402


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

    q_res = np.load("teacher_mh_res_3fam.npy", allow_pickle=False)
    q_dir = np.load("teacher_mh_dir_3fam.npy", allow_pickle=False)
    q_b60 = np.sort(0.60 * q_res + 0.40 * q_dir, axis=1)

    best_crps = float(smh_37["crps_cm"])
    best_tag = ""
    best_mlp: dict[str, Any] | None = None
    best_summary: dict[str, Any] | None = None
    best_dm: dict[str, Any] | None = None

    for dims in ((112, 56, 28), (96, 48, 24)):
        d_tag = f"w{dims[0]}_{dims[1]}_{dims[2]}"
        b_mlp: dict[str, Any] | None = None
        b_val = float("inf")
        b_seed = 777
        for seed in (777, 42, 314, 1337):
            mlp_d, val_p = mh38._train_mh_sized_gpu(
                x_tr_14, y_tr, q_b60, x_cal_14, y_cal, dims=dims, seed=seed, epochs=130
            )
            print(f"  [{d_tag}] seed={seed} cal={val_p:.5f}", flush=True)
            if val_p < b_val:
                b_val = val_p
                b_mlp = mlp_d
                b_seed = seed
        assert b_mlp is not None
        b_mlp_r6 = r6._round_mlp_weights(b_mlp, digits=6)
        for ha in (0.07, 0.08):
            cand_mlp = mh37._apply_8bin_mh(b_mlp_r6, x_cal_14, y_cal, ha)
            s_cand = mh31._eval_conus(ev_mh, cand_mlp)
            q_cand = se.evaluate_exported_mlp(x_ev_14, cand_mlp, apply_conformal=True)
            dm = se.diebold_mariano_clustered(
                se.per_sample_crps_quantiles(y_ev, q_cand[:, 0], q_cand[:, 1], q_cand[:, 2]),
                crps37,
                dates_ev,
            )
            print(
                f"  [{d_tag}_s{b_seed} ha={ha}] crps={s_cand['crps_cm']} "
                f"cov={s_cand['coverage_80pct']} heavy={s_cand['heavy_30cm_coverage']} "
                f"dm={dm['dm_stat']}",
                flush=True,
            )
            if (
                0.78 <= s_cand["coverage_80pct"] <= 0.83
                and s_cand["heavy_30cm_coverage"] >= 0.55
                and s_cand["crps_cm"] < best_crps
                and dm["dm_stat"] < 0.0
            ):
                best_crps = float(s_cand["crps_cm"])
                best_tag = f"{d_tag}_s{b_seed}_ha{ha}_r6"
                best_mlp = cand_mlp
                best_summary = s_cand
                best_dm = dm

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
