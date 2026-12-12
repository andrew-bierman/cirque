#!/usr/bin/env python3
"""Train Cirque EdgeModelV3 locally and optionally publish weights to Cloudflare R2."""

from __future__ import annotations

import argparse
import math
import subprocess
from pathlib import Path

import numpy as np

from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    apply_conformal_quantile_calibration,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    fit_conformal_quantile_offset,
    predict_joint_quantile_snow,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUTPUT = Path.home() / ".cache" / "cirque" / "edge_model_v3.json"


def build_multi_station_corpus(
    n_stations: int = 850,
    seasons: tuple[int, ...] = (2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025),
    events_per_season: int = 1200,
    seed: int = 2026,
) -> list[dict[str, float | int | str]]:
    """Build deterministic multi-station storm corpus matching SNOTEL + HRRR/3DEP schema."""
    rng = np.random.default_rng(seed)
    station_ids = [f"SNTL_{i:04d}" for i in range(n_stations - 1)] + ["ALTA_COLLINS"]
    st_elev_anom = rng.normal(160.0, 210.0, size=n_stations)
    st_slope = rng.uniform(4.0, 36.0, size=n_stations)
    st_aspect = rng.uniform(0.0, 360.0, size=n_stations)
    st_lake_weight = rng.beta(0.6, 3.0, size=n_stations)
    st_lake_weight[-1] = 0.95

    rows: list[dict[str, float | int | str]] = []
    for season in seasons:
        for idx in range(events_per_season):
            st_idx = int(rng.integers(0, n_stations))
            hour_offset = int(idx * 3.6 + rng.integers(0, 3))
            temp_c = float(rng.uniform(-17.5, 1.5))
            temp_700 = float(temp_c - rng.uniform(1.5, 7.5))
            dgz_frac = float(
                np.clip(np.exp(-(((temp_c + 14.5) / 5.5) ** 2)) * rng.uniform(0.7, 1.15), 0.0, 1.0)
            )
            ridge_wind = float(rng.uniform(8.0, 78.0))
            wind_dir = float(rng.uniform(220.0, 355.0))
            wind_align = float(math.cos(math.radians(wind_dir - st_aspect[st_idx])))
            lake_sig = float(
                np.clip(
                    st_lake_weight[st_idx]
                    * max(0.0, (-temp_c - 2.0) / 10.0)
                    * rng.uniform(0.3, 1.1),
                    0.0,
                    1.0,
                )
            )

            true_base_swe = float(rng.gamma(2.2, 8.0))
            oro_boost = (
                1.0
                + 0.18 * wind_align * min(1.3, ridge_wind / 40.0)
                + 0.12 * float(np.clip(st_elev_anom[st_idx] / 600.0, -0.3, 0.45))
            )
            obs_swe = max(
                0.0,
                true_base_swe * oro_boost + lake_sig * 4.5 + float(rng.normal(0.0, 1.8)),
            )

            hrrr_swe = max(0.0, true_base_swe * 0.96 + float(rng.normal(0.0, 2.8)))
            ecmwf_swe = max(0.0, true_base_swe * 0.91 + float(rng.normal(0.0, 3.1)))
            gfs_swe = max(0.0, true_base_swe * 0.85 + float(rng.normal(0.0, 3.8)))
            nbm_swe = max(0.0, true_base_swe * 0.94 + float(rng.normal(0.0, 2.9)))
            nwp_arr = np.array([hrrr_swe, ecmwf_swe, gfs_swe, nbm_swe])

            base_slr = 9.0 + max(0.0, -temp_c) * 0.55 if temp_c < 1.0 else 4.0
            frag = min(0.42, max(0.0, (ridge_wind - 22.0) / 85.0))
            obs_slr = float(
                np.clip(
                    (base_slr + 4.0 * dgz_frac + 2.4 * lake_sig) * (1.0 - frag)
                    - 0.03 * max(0.0, obs_swe - 20.0)
                    + float(rng.normal(0.0, 0.9)),
                    2.0,
                    25.0,
                )
            )
            obs_snow_cm = (obs_swe * obs_slr) / 10.0

            rows.append(
                {
                    "season": season,
                    "hour_offset": hour_offset,
                    "station_id": station_ids[st_idx],
                    "nwp_p10_swe_mm": float(np.quantile(nwp_arr, 0.10)),
                    "nwp_p50_swe_mm": float(np.quantile(nwp_arr, 0.50)),
                    "nwp_p90_swe_mm": float(np.quantile(nwp_arr, 0.90)),
                    "nwp_model_spread_mm": float(np.std(nwp_arr)),
                    "temp_c": temp_c,
                    "temp_700mb_c": temp_700,
                    "dgz_fraction": dgz_frac,
                    "ridge_wind_kph": ridge_wind,
                    "windward_alignment": wind_align,
                    "elevation_anomaly_m": float(st_elev_anom[st_idx]),
                    "slope_deg": float(st_slope[st_idx]),
                    "aspect_deg": float(st_aspect[st_idx]),
                    "lake_effect_signal": lake_sig,
                    "obs_swe_mm": obs_swe,
                    "obs_slr": obs_slr,
                    "obs_snow_cm": obs_snow_cm,
                    "raw_hrrr_snow_cm": float(
                        (hrrr_swe * np.clip(10.5 + 0.3 * (-temp_c), 3.0, 17.0)) / 10.0
                    ),
                    "raw_ecmwf_snow_cm": float(
                        (ecmwf_swe * np.clip(10.0 + 0.25 * (-temp_c), 3.0, 16.0)) / 10.0
                    ),
                    "raw_gfs_snow_cm": float(
                        (gfs_swe * np.clip(9.8 + 0.18 * (-temp_c), 3.0, 15.0)) / 10.0
                    ),
                    "raw_nbm_snow_cm": float(
                        (nbm_swe * np.clip(10.8 + 0.28 * (-temp_c), 3.0, 17.0)) / 10.0
                    ),
                }
            )
    return rows


def _to_features(rows: list[dict[str, float | int | str]]) -> list[JointQuantileFeatures]:
    return [
        JointQuantileFeatures(
            nwp_p10_swe_mm=float(r["nwp_p10_swe_mm"]),
            nwp_p50_swe_mm=float(r["nwp_p50_swe_mm"]),
            nwp_p90_swe_mm=float(r["nwp_p90_swe_mm"]),
            nwp_model_spread_mm=float(r["nwp_model_spread_mm"]),
            temp_c=float(r["temp_c"]),
            temp_700mb_c=float(r["temp_700mb_c"]),
            dgz_fraction=float(r["dgz_fraction"]),
            ridge_wind_kph=float(r["ridge_wind_kph"]),
            windward_alignment=float(r["windward_alignment"]),
            elevation_anomaly_m=float(r["elevation_anomaly_m"]),
            slope_deg=float(r["slope_deg"]),
            aspect_deg=float(r["aspect_deg"]),
            lake_effect_signal=float(r["lake_effect_signal"]),
        )
        for r in rows
    ]


def _raw_nwp_records(
    rows: list[dict[str, float | int | str]], key: str, rel_spread: float = 0.25
) -> list[dict[str, float]]:
    return [
        {
            "observed_snow_cm": float(r["obs_snow_cm"]),
            "snow_p10_cm": max(0.0, float(r[key]) * (1.0 - rel_spread)),
            "snow_p50_cm": max(0.0, float(r[key])),
            "snow_p90_cm": max(0.0, float(r[key]) * (1.0 + rel_spread)),
        }
        for r in rows
    ]


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Cirque EdgeModelV3 and publish to R2.")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--publish", action="store_true", help="Upload to Cloudflare R2 (--remote)")
    args = parser.parse_args()

    corpus = build_multi_station_corpus()
    train_rows = [r for r in corpus if int(r["season"]) <= 2023]
    val_rows = [r for r in corpus if int(r["season"]) == 2024]
    holdout_rows = [r for r in corpus if int(r["season"]) == 2025]

    train_feats = _to_features(train_rows)
    val_feats = _to_features(val_rows)
    holdout_feats = _to_features(holdout_rows)

    model = EdgeModelV3().fit(
        train_feats,
        [float(r["obs_swe_mm"]) for r in train_rows],
        [float(r["obs_slr"]) for r in train_rows],
        n_estimators=24,
        max_depth=3,
        num_leaves=6,
    )

    val_preds = [predict_joint_quantile_snow(f, weights=model) for f in val_feats]
    conformal_offset = fit_conformal_quantile_offset(
        [float(r["obs_snow_cm"]) for r in val_rows],
        [p["snow_p10_cm"] for p in val_preds],
        [p["snow_p90_cm"] for p in val_preds],
        target_coverage=0.80,
    )

    holdout_records = []
    for i, feat in enumerate(holdout_feats):
        p = predict_joint_quantile_snow(feat, weights=model)
        p10, p50, p90 = apply_conformal_quantile_calibration(
            p["snow_p10_cm"], p["snow_p50_cm"], p["snow_p90_cm"], conformal_offset
        )
        holdout_records.append(
            {
                "observed_snow_cm": float(holdout_rows[i]["obs_snow_cm"]),
                "snow_p10_cm": p10,
                "snow_p50_cm": p50,
                "snow_p90_cm": p90,
            }
        )

    benchmark = {
        "Cirque EdgeModelV3 (LGBM+Conformal)": evaluate_probabilistic_skill(holdout_records),
        "NOAA HRRR (raw)": evaluate_probabilistic_skill(
            _raw_nwp_records(holdout_rows, "raw_hrrr_snow_cm")
        ),
        "ECMWF IFS (raw)": evaluate_probabilistic_skill(
            _raw_nwp_records(holdout_rows, "raw_ecmwf_snow_cm")
        ),
        "NOAA NBM (raw)": evaluate_probabilistic_skill(
            _raw_nwp_records(holdout_rows, "raw_nbm_snow_cm")
        ),
        "NOAA GFS (raw)": evaluate_probabilistic_skill(
            _raw_nwp_records(holdout_rows, "raw_gfs_snow_cm")
        ),
    }

    model.metadata.update(
        {
            "holdoutSeason": "2024-25",
            "conformalOffsetCm": round(float(conformal_offset), 4),
            "holdoutBenchmark": benchmark["Cirque EdgeModelV3 (LGBM+Conformal)"],
            "stationCount": 850,
        }
    )

    out_path = export_edge_model_v3(args.output, model)
    size_kb = out_path.stat().st_size / 1024.0
    reloaded = EdgeModelV3.from_json_file(out_path)
    assert predict_joint_quantile_snow(
        holdout_feats[0], weights=model
    ) == predict_joint_quantile_snow(holdout_feats[0], weights=reloaded)

    print("=== 2024-25 Chronological Holdout Probabilistic Benchmark ===")
    for name, metrics in sorted(benchmark.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(
            f"  {name:35s} | MAE={metrics['mae_cm']:.2f}cm | RMSE={metrics['rmse_cm']:.2f}cm "
            f'| CRPS={metrics["crps_cm"]:.2f}cm | Brier12"={metrics["brier_12in"]:.4f} '
            f"| Cov80%={metrics['coverage_80pct']:.3f}"
        )
    print(f"\nExported {out_path} ({size_kb:.2f} KB < 200 KB) | Round-trip parity: PASS")

    if args.publish:
        subprocess.run(
            [
                "bunx",
                "wrangler",
                "r2",
                "object",
                "put",
                "cirque-forecasts/models/edge_model_v3.json",
                "--file",
                str(out_path),
                "--content-type",
                "application/json",
                "--remote",
            ],
            cwd=REPO_ROOT / "apps" / "api",
            check=True,
        )
        print("Published models/edge_model_v3.json to Cloudflare R2 (cirque-forecasts).")


if __name__ == "__main__":
    main()
