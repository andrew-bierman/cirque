#!/usr/bin/env python3
"""Run peer-review statistical baselines, DM tests, ablations, and QC audit for Cirque."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd

from cirque_engine.eval.records import ensure_writable, require_inputs, write_record
from cirque_engine.ml.scientific_eval import (
    SNOTEL_QC_BOUNDS,
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    evaluate_swe_and_qc,
    extract_14_feature_matrix,
    fit_predict_ablation_lgbm,
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)

DEFAULT_CONUS_PARQUET = Path.home() / ".cache/cirque/phase6/artifacts/snotel_hrrr_3km_v3.parquet"
DEFAULT_CONUS_MODEL = Path.home() / ".cache/cirque/phase6/edge_model_v4.json"
DEFAULT_GLOBAL_PARQUET = Path.home() / ".cache/cirque/phase7/global_mountain_era5_v3.parquet"
DEFAULT_GLOBAL_MODEL = Path.home() / ".cache/cirque/phase7/edge_model_global_v6.json"
LIVE_SUMMARY_URL = "https://api.cirque.ski/v1/accuracy/live-summary"

ABLATION_GROUPS: list[tuple[str, str, list[str]]] = [
    (
        "A1_swe_surface",
        "SWE + Surface T/RH",
        [
            "nwp_p10_swe_mm",
            "nwp_p50_swe_mm",
            "nwp_p90_swe_mm",
            "nwp_model_spread_mm",
            "temp_c",
            "rh_pct",
        ],
    ),
    (
        "A2_upper_air_dgz",
        "+ Upper-Air DGZ & Instability",
        [
            "nwp_p10_swe_mm",
            "nwp_p50_swe_mm",
            "nwp_p90_swe_mm",
            "nwp_model_spread_mm",
            "temp_c",
            "rh_pct",
            "temp_700mb_c",
            "temp_500mb_c",
            "dgz_fraction",
            "lapse_rate_c_per_km",
            "ivt_proxy",
        ],
    ),
    (
        "A3_orographic_physics",
        "+ Orographic Terrain & Wind Physics (Full 18f)",
        [
            "nwp_p10_swe_mm",
            "nwp_p50_swe_mm",
            "nwp_p90_swe_mm",
            "nwp_model_spread_mm",
            "temp_c",
            "rh_pct",
            "temp_700mb_c",
            "temp_500mb_c",
            "dgz_fraction",
            "lapse_rate_c_per_km",
            "ivt_proxy",
            "elevation_anomaly_m",
            "slope_deg",
            "aspect_deg",
            "ridge_wind_kph",
            "windward_alignment",
            "upwind_lift_15km_m",
            "barrier_shadow_45km_m",
            "lake_effect_signal",
        ],
    ),
]


def _col_to_quantiles(df: pd.DataFrame, col: str, spread: float = 0.25) -> np.ndarray:
    v = np.maximum(0.0, df[col].to_numpy(dtype=np.float64))
    return np.column_stack([v * (1.0 - spread), v, v * (1.0 + spread)])


def _fetch_live_summary() -> dict[str, Any]:
    try:
        resp = httpx.get(LIVE_SUMMARY_URL, timeout=10.0)
        resp.raise_for_status()
        payload = resp.json()
        return {"status": "ok", "fetched_at": datetime.now(UTC).isoformat(), "payload": payload}
    except Exception as exc:
        return {"status": "unavailable", "error": str(exc)}


def _storm_size_breakdown(
    obs: np.ndarray,
    models: dict[str, np.ndarray],
) -> list[dict[str, Any]]:
    buckets = [
        ("trace_light_lt_5cm", 0.0, 5.0),
        ("moderate_5_to_15cm", 5.0, 15.0),
        ("heavy_15_to_30cm", 15.0, 30.0),
        ("major_ge_30cm", 30.0, 1e6),
    ]
    rows: list[dict[str, Any]] = []
    for name, lo, hi in buckets:
        mask = (obs >= lo) & (obs < hi)
        if not np.any(mask):
            continue
        entry: dict[str, Any] = {"bucket": name, "n": int(np.sum(mask))}
        for m_name, preds in models.items():
            summary = compute_skill_summary(obs[mask], preds[mask])
            entry[m_name] = {
                "crps_cm": summary["crps_cm"],
                "mae_cm": summary["mae_cm"],
                "bias_cm": summary["bias_cm"],
                "coverage_80pct": summary["coverage_80pct"],
            }
        rows.append(entry)
    return rows


def run_conus_benchmark(
    parquet_path: Path,
    model_path: Path,
    n_boot: int,
) -> dict[str, Any]:
    df = pd.read_parquet(parquet_path)
    train_df = df[df["season"] <= 2023].reset_index(drop=True)
    val_df = df[df["season"] == 2024].reset_index(drop=True)
    test_df = df[df["season"] == 2025].reset_index(drop=True)
    trainval_df = df[df["season"] <= 2024].reset_index(drop=True)

    y_tr = train_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_va = val_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_te = test_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_tv = trainval_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    dates_te = test_df["date"].astype(str).to_numpy()

    with model_path.open("r", encoding="utf-8") as fh:
        model_json = json.load(fh)
    mlp_dict = model_json["mlp"]

    x_tv_14 = extract_14_feature_matrix(trainval_df)
    x_te_14 = extract_14_feature_matrix(test_df)

    # Climatology quantiles from train+val
    clim_q = np.percentile(y_tv, [10, 50, 90])
    clim_preds = np.tile(clim_q, (len(test_df), 1))

    emos_preds = fit_predict_emos(trainval_df, test_df)
    lqr_preds = fit_predict_lqr(x_tv_14, y_tv, x_te_14)

    models_preds: dict[str, np.ndarray] = {
        "raw_hrrr_10to1": _col_to_quantiles(test_df, "hrrr_10to1_cm", 0.25),
        "hrrr_kuchera": _col_to_quantiles(test_df, "hrrr_kuchera_cm", 0.25),
        "hrrr_asnow": _col_to_quantiles(test_df, "hrrr_asnow_cm", 0.25),
        "climatology": clim_preds,
        "emos_censored_normal": emos_preds,
        "linear_quantile_reg": lqr_preds,
        "edge_v4_uncalibrated": evaluate_exported_mlp(x_te_14, mlp_dict, apply_conformal=False),
        "edge_v4_conformal": evaluate_exported_mlp(x_te_14, mlp_dict, apply_conformal=True),
    }

    leaderboard: dict[str, Any] = {}
    crps_losses: dict[str, np.ndarray] = {}
    for name, preds in models_preds.items():
        summary = compute_skill_summary(y_te, preds)
        cis = block_bootstrap_ci(y_te, preds, dates_te, n_boot=n_boot, seed=42)
        leaderboard[name] = {"metrics": summary, "bootstrap_95ci": cis}
        crps_losses[name] = per_sample_crps_quantiles(y_te, preds[:, 0], preds[:, 1], preds[:, 2])

    edge_loss = crps_losses["edge_v4_conformal"]
    dm_tests = {
        f"edge_v4_vs_{baseline}": diebold_mariano_clustered(
            edge_loss, crps_losses[baseline], dates_te
        )
        for baseline in (
            "raw_hrrr_10to1",
            "hrrr_kuchera",
            "hrrr_asnow",
            "climatology",
            "emos_censored_normal",
            "linear_quantile_reg",
            "edge_v4_uncalibrated",
        )
    }

    # Feature-group ablation ladder
    ablations: list[dict[str, Any]] = [
        {
            "id": "A0_raw_hrrr",
            "label": "Raw 3km HRRR 10:1",
            "n_features": 1,
            "uncalibrated": leaderboard["raw_hrrr_10to1"]["metrics"],
            "conformal": leaderboard["raw_hrrr_10to1"]["metrics"],
            "conformal_offset_cm": 0.0,
        }
    ]
    for ab_id, label, cols in ABLATION_GROUPS:
        x_tr_ab = train_df[cols].to_numpy(dtype=np.float64)
        x_va_ab = val_df[cols].to_numpy(dtype=np.float64)
        x_te_ab = test_df[cols].to_numpy(dtype=np.float64)
        uncal, cal, q_hat = fit_predict_ablation_lgbm(x_tr_ab, y_tr, x_va_ab, y_va, x_te_ab)
        ablations.append(
            {
                "id": ab_id,
                "label": label,
                "n_features": len(cols),
                "uncalibrated": compute_skill_summary(y_te, uncal),
                "conformal": compute_skill_summary(y_te, cal),
                "conformal_offset_cm": round(q_hat, 4),
            }
        )
    ablations.append(
        {
            "id": "A4_edge_v4_distilled_mlp",
            "label": "Distilled 14f Quantile MLP (Edge v4, 171 KB)",
            "n_features": 14,
            "uncalibrated": leaderboard["edge_v4_uncalibrated"]["metrics"],
            "conformal": leaderboard["edge_v4_conformal"]["metrics"],
            "conformal_offset_cm": float(mlp_dict.get("conformalOffsetCm", 0.0)),
        }
    )

    # Spatial 10-state generalization breakdown
    state_rows: list[dict[str, Any]] = []
    for state, grp in test_df.groupby("state"):
        idx = grp.index.to_numpy()
        y_st = y_te[idx]
        d_st = dates_te[idx]
        edge_st = models_preds["edge_v4_conformal"][idx]
        emos_st = emos_preds[idx]
        hrrr_st = models_preds["raw_hrrr_10to1"][idx]
        state_rows.append(
            {
                "state": str(state),
                "n_stations": int(grp["station_id"].nunique()),
                "n_storms": int(len(grp)),
                "raw_hrrr_crps_cm": compute_skill_summary(y_st, hrrr_st)["crps_cm"],
                "emos_crps_cm": compute_skill_summary(y_st, emos_st)["crps_cm"],
                "edge_v4": compute_skill_summary(y_st, edge_st),
                "edge_v4_ci": block_bootstrap_ci(y_st, edge_st, d_st, n_boot=400, seed=42)[
                    "crps_cm"
                ],
            }
        )
    state_rows.sort(key=lambda r: r["state"])

    swe_qc = evaluate_swe_and_qc(
        obs_swe_mm=test_df["obs_swe_mm"].to_numpy(dtype=np.float64),
        nwp_p10_swe_mm=test_df["nwp_p10_swe_mm"].to_numpy(dtype=np.float64),
        nwp_p50_swe_mm=test_df["nwp_p50_swe_mm"].to_numpy(dtype=np.float64),
        nwp_p90_swe_mm=test_df["nwp_p90_swe_mm"].to_numpy(dtype=np.float64),
        obs_snow_cm=y_te,
        obs_slr=test_df["obs_slr"].to_numpy(dtype=np.float64),
        pred_snow_p50_cm=models_preds["edge_v4_conformal"][:, 1],
    )

    storm_buckets = _storm_size_breakdown(
        y_te,
        {
            "raw_hrrr_10to1": models_preds["raw_hrrr_10to1"],
            "emos_censored_normal": emos_preds,
            "edge_v4_conformal": models_preds["edge_v4_conformal"],
        },
    )

    return {
        "dataset": {
            "id": "snotel_hrrr_3km_v3",
            "total_rows": int(len(df)),
            "total_stations": int(df["station_id"].nunique()),
            "train_rows": int(len(train_df)),
            "val_rows": int(len(val_df)),
            "holdout_rows": int(len(test_df)),
            "holdout_stations": int(test_df["station_id"].nunique()),
            "holdout_days": int(test_df["date"].nunique()),
            "qc_bounds": SNOTEL_QC_BOUNDS,
        },
        "leaderboard": leaderboard,
        "diebold_mariano_vs_edge_v4": dm_tests,
        "ablations": ablations,
        "state_breakdown": state_rows,
        "storm_size_breakdown": storm_buckets,
        "swe_vs_depth_qc": swe_qc,
    }


def run_global_benchmark(
    parquet_path: Path,
    model_path: Path,
    n_boot: int,
) -> dict[str, Any]:
    df = pd.read_parquet(parquet_path)
    trainval_df = df[df["season"] <= 2024].reset_index(drop=True)
    test_df = df[df["season"] == 2025].reset_index(drop=True)

    y_tv = trainval_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_te = test_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    dates_te = test_df["date"].astype(str).to_numpy()

    with model_path.open("r", encoding="utf-8") as fh:
        model_json = json.load(fh)
    mlp_dict = model_json["mlp"]

    x_tv_14 = extract_14_feature_matrix(trainval_df)
    x_te_14 = extract_14_feature_matrix(test_df)

    models_preds = {
        "raw_era5": _col_to_quantiles(test_df, "era5_snow_cm", 0.25),
        "era5_kuchera": _col_to_quantiles(test_df, "era5_kuchera_cm", 0.25),
        "emos_censored_normal": fit_predict_emos(trainval_df, test_df),
        "linear_quantile_reg": fit_predict_lqr(x_tv_14, y_tv, x_te_14),
        "global_v6_conformal": evaluate_exported_mlp(x_te_14, mlp_dict, apply_conformal=True),
    }

    leaderboard: dict[str, Any] = {}
    crps_losses: dict[str, np.ndarray] = {}
    for name, preds in models_preds.items():
        leaderboard[name] = {
            "metrics": compute_skill_summary(y_te, preds),
            "bootstrap_95ci": block_bootstrap_ci(y_te, preds, dates_te, n_boot=n_boot, seed=42),
        }
        crps_losses[name] = per_sample_crps_quantiles(y_te, preds[:, 0], preds[:, 1], preds[:, 2])

    dm_tests = {
        f"global_v6_vs_{b}": diebold_mariano_clustered(
            crps_losses["global_v6_conformal"], crps_losses[b], dates_te
        )
        for b in ("raw_era5", "era5_kuchera", "emos_censored_normal", "linear_quantile_reg")
    }

    by_horizon: list[dict[str, Any]] = []
    for horizon, grp in test_df.groupby("horizon_hours"):
        idx = grp.index.to_numpy()
        by_horizon.append(
            {
                "horizon_hours": int(horizon),
                "n_rows": int(len(grp)),
                "raw_era5_crps_cm": compute_skill_summary(y_te[idx], models_preds["raw_era5"][idx])[
                    "crps_cm"
                ],
                "emos_crps_cm": compute_skill_summary(
                    y_te[idx], models_preds["emos_censored_normal"][idx]
                )["crps_cm"],
                "global_v6": compute_skill_summary(
                    y_te[idx], models_preds["global_v6_conformal"][idx]
                ),
            }
        )

    by_region: list[dict[str, Any]] = []
    for region, grp in test_df.groupby("macro_region"):
        idx = grp.index.to_numpy()
        by_region.append(
            {
                "macro_region": str(region),
                "n_stations": int(grp["station_id"].nunique()),
                "n_rows": int(len(grp)),
                "raw_era5_crps_cm": compute_skill_summary(y_te[idx], models_preds["raw_era5"][idx])[
                    "crps_cm"
                ],
                "emos_crps_cm": compute_skill_summary(
                    y_te[idx], models_preds["emos_censored_normal"][idx]
                )["crps_cm"],
                "global_v6": compute_skill_summary(
                    y_te[idx], models_preds["global_v6_conformal"][idx]
                ),
            }
        )

    return {
        "dataset": {
            "id": "global_mountain_era5_v3",
            "total_rows": int(len(df)),
            "total_stations": int(df["station_id"].nunique()),
            "holdout_rows": int(len(test_df)),
            "holdout_stations": int(test_df["station_id"].nunique()),
            "holdout_days": int(test_df["date"].nunique()),
        },
        "leaderboard": leaderboard,
        "diebold_mariano_vs_global_v6": dm_tests,
        "by_horizon": sorted(by_horizon, key=lambda r: r["horizon_hours"]),
        "by_region": sorted(by_region, key=lambda r: r["macro_region"]),
    }


def _render_markdown(report: dict[str, Any]) -> str:
    conus = report["conus"]
    glob = report["global"]
    lines: list[str] = [
        "# Cirque Scientific Benchmark v1",
        "",
        f"Generated: `{report['generated_at']}`",
        "",
        "## 1. CONUS Chronological Holdout (Season 2025, "
        f"{conus['dataset']['holdout_stations']} SNOTEL Stations)",
        "",
        '| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | Brier 12" | DM vs Edge v4 (p-value) |',
        "|---|---|---|---|---|---|",
    ]
    dm_map = conus["diebold_mariano_vs_edge_v4"]
    for name, entry in conus["leaderboard"].items():
        m = entry["metrics"]
        ci = entry["bootstrap_95ci"]["crps_cm"]
        dm_key = f"edge_v4_vs_{name}"
        dm_str = (
            f"`DM={dm_map[dm_key]['dm_stat']:.2f}, p={dm_map[dm_key]['p_value']:.2e}`"
            if dm_key in dm_map
            else "—"
        )
        lines.append(
            f"| `{name}` | {m['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{m['mae_cm']:.2f} | {m['coverage_80pct'] * 100:.1f}% | "
            f"{m['brier_12in']:.4f} | {dm_str} |"
        )

    lines.extend(
        [
            "",
            "## 2. Feature-Group Ablation Ladder",
            "",
            "| Stage | Features | Uncal CRPS | Conformal CRPS | 80% Cov |",
            "|---|---|---|---|---|",
        ]
    )
    for ab in conus["ablations"]:
        lines.append(
            f"| `{ab['id']}` ({ab['label']}) | {ab['n_features']} | "
            f"{ab['uncalibrated']['crps_cm']:.2f} | "
            f"{ab['conformal']['crps_cm']:.2f} | {ab['conformal']['coverage_80pct'] * 100:.1f}% |"
        )

    lines.extend(
        [
            "",
            "## 3. Global Multi-Horizon Holdout (Season 2025, "
            f"{glob['dataset'].get('holdout_stations', glob['dataset']['total_stations'])} "
            "Stations)",
            "",
            "| Model | CRPS (cm) | MAE (cm) | 80% Cov | DM vs Global v6 |",
            "|---|---|---|---|---|",
        ]
    )
    g_dm = glob["diebold_mariano_vs_global_v6"]
    for name, entry in glob["leaderboard"].items():
        m = entry["metrics"]
        dm_key = f"global_v6_vs_{name}"
        dm_str = (
            f"`DM={g_dm[dm_key]['dm_stat']:.2f}, p={g_dm[dm_key]['p_value']:.2e}`"
            if dm_key in g_dm
            else "—"
        )
        lines.append(
            f"| `{name}` | {m['crps_cm']:.2f} | {m['mae_cm']:.2f} | "
            f"{m['coverage_80pct'] * 100:.1f}% | {dm_str} |"
        )

    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Cirque peer-review scientific benchmark.")
    parser.add_argument("--conus-parquet", type=Path, default=DEFAULT_CONUS_PARQUET)
    parser.add_argument("--conus-model", type=Path, default=DEFAULT_CONUS_MODEL)
    parser.add_argument("--global-parquet", type=Path, default=DEFAULT_GLOBAL_PARQUET)
    parser.add_argument("--global-model", type=Path, default=DEFAULT_GLOBAL_MODEL)
    parser.add_argument("--n-boot", type=int, default=1000)
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "experiments",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Replace existing scientific_benchmark_v1.{json,md} in --out-dir.",
    )
    parser.add_argument(
        "--skip-live",
        action="store_true",
        help="Do not fetch the live operational ledger (keeps the run offline/reproducible).",
    )
    args = parser.parse_args()
    if args.n_boot < 1:
        parser.error("--n-boot must be >= 1")

    json_path = args.out_dir / "scientific_benchmark_v1.json"
    md_path = args.out_dir / "scientific_benchmark_v1.md"
    ensure_writable([json_path, md_path], overwrite=args.overwrite)
    require_inputs([args.conus_parquet, args.conus_model, args.global_parquet, args.global_model])

    conus = run_conus_benchmark(args.conus_parquet, args.conus_model, args.n_boot)
    glob = run_global_benchmark(args.global_parquet, args.global_model, args.n_boot)
    live = {"status": "skipped"} if args.skip_live else _fetch_live_summary()

    report = {
        "schema_version": 1,
        "generated_at": datetime.now(UTC).isoformat(),
        "conus": conus,
        "global": glob,
        "live_operational_ledger": live,
    }

    write_record(json_path, report, overwrite=args.overwrite)
    write_record(md_path, _render_markdown(report) + "\n", overwrite=args.overwrite)
    print(f"Wrote {json_path} and {md_path}")


if __name__ == "__main__":
    main()
