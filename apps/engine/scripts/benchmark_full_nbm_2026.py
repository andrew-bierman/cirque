#!/usr/bin/env python3
"""Full-season 2025-26 operational NOAA NBM 2.5km benchmark & extreme-storm tail study."""

from __future__ import annotations

import asyncio
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backfill_winter_2026_and_nbm import (  # noqa: E402
    BACKFILL_PARQUET,
    CONUS_V3_PARQUET,
    EDGE_V4_PATH,
    EDGE_V5_PATH,
    _fetch_nbm_asnow_quantiles,
    _fetch_station_coords,
)
from calibrate_cirque2_mondrian import _storm_breakdown  # noqa: E402
from run_scientific_benchmark import _col_to_quantiles  # noqa: E402

from cirque_engine.eval.records import (  # noqa: E402
    ensure_writable,
    overwrite_requested,
    require_inputs,
    write_record,
)
from cirque_engine.ingest._coords import stations_with_coords  # noqa: E402
from cirque_engine.ml.scientific_eval import (  # noqa: E402
    apply_mondrian_conformal,
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)

CACHE_DIR = Path.home() / ".cache/cirque/cirque2"
NBM_CACHE = CACHE_DIR / "nbm_2026_cache.parquet"
REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_v2.json"
OUT_MD = REPO_ROOT / "apps/engine/experiments/scientific_benchmark_v2.md"


def _fetch_one_day(
    d_str: str,
    sids: list[str],
    coords: np.ndarray,
) -> pd.DataFrame | None:
    nbm_q = _fetch_nbm_asnow_quantiles(d_str.replace("-", ""), coords)
    if nbm_q is None:
        return None
    return pd.DataFrame(
        {
            "date": d_str,
            "station_id": sids,
            "nbm_p10_cm": np.round(nbm_q[:, 0], 3),
            "nbm_p50_cm": np.round(nbm_q[:, 1], 3),
            "nbm_p90_cm": np.round(nbm_q[:, 2], 3),
        }
    )


def _write_parquet_atomic(df: pd.DataFrame, path: Path) -> None:
    """Checkpoint the NBM cache without ever leaving a truncated parquet behind."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        df.to_parquet(tmp, index=False)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def main() -> None:
    overwrite = overwrite_requested()
    ensure_writable([OUT_JSON, OUT_MD], overwrite=overwrite)
    require_inputs([BACKFILL_PARQUET, CONUS_V3_PARQUET, EDGE_V4_PATH, EDGE_V5_PATH])
    df_2026 = pd.read_parquet(BACKFILL_PARQUET)
    station_latlon_map = asyncio.run(_fetch_station_coords(max_stations=520))

    cached_df = pd.read_parquet(NBM_CACHE) if NBM_CACHE.exists() else pd.DataFrame()
    done_dates = set(cached_df["date"].astype(str).unique()) if not cached_df.empty else set()
    all_dates = sorted(df_2026["date"].astype(str).unique())
    missing_dates = [d for d in all_dates if d not in done_dates]
    print(f"Full 2025-26 NBM: {len(done_dates)} cached, {len(missing_dates)} remaining", flush=True)

    parts: list[pd.DataFrame] = [cached_df] if not cached_df.empty else []
    if missing_dates:
        all_sids = set(df_2026["station_id"].astype(str))
        no_coords = sorted(s for s in all_sids if s not in station_latlon_map)
        if no_coords:
            print(
                f"  Excluding {len(no_coords)}/{len(all_sids)} stations without coordinates "
                f"from the NBM match (e.g. {no_coords[:5]})",
                flush=True,
            )
        with ThreadPoolExecutor(max_workers=3) as pool:
            futs = {}
            for d_str in missing_dates:
                sub = df_2026[df_2026["date"].astype(str) == d_str]
                sids, coords = stations_with_coords(
                    sub["station_id"].astype(str).tolist(), station_latlon_map
                )
                if not sids:
                    continue
                futs[pool.submit(_fetch_one_day, d_str, sids, coords)] = d_str

            for cnt, fut in enumerate(as_completed(futs), start=1):
                res = fut.result()
                if res is not None:
                    parts.append(res)
                if cnt % 25 == 0 or cnt == len(futs):
                    if parts:
                        _write_parquet_atomic(pd.concat(parts, ignore_index=True), NBM_CACHE)
                    print(f"  NBM progress: {cnt}/{len(futs)} days", flush=True)

    nbm_df = pd.read_parquet(NBM_CACHE) if NBM_CACHE.exists() else pd.DataFrame()
    if nbm_df.empty:
        raise RuntimeError(
            f"No NBM quantiles available (cache {NBM_CACHE} is empty and every fetch failed)"
        )
    df_2026 = df_2026.assign(
        date=df_2026["date"].astype(str), station_id=df_2026["station_id"].astype(str)
    )
    nbm_df = nbm_df.assign(
        date=nbm_df["date"].astype(str), station_id=nbm_df["station_id"].astype(str)
    ).drop_duplicates(subset=["date", "station_id"], keep="last")
    merged = df_2026.merge(nbm_df, on=["date", "station_id"], how="inner")
    nbm_cols = ["nbm_p10_cm", "nbm_p50_cm", "nbm_p90_cm"]
    finite_nbm = np.isfinite(merged[nbm_cols].to_numpy(dtype=np.float64)).all(axis=1)
    if not finite_nbm.all():
        print(f"  Dropping {int((~finite_nbm).sum())} rows with non-finite NBM quantiles")
        merged = merged[finite_nbm].reset_index(drop=True)
    if merged.empty:
        raise RuntimeError("NBM cache has no (date, station_id) rows matching the 2025-26 backfill")
    print(
        f"Matched NBM rows: {len(merged)}/{len(df_2026)} across {merged['date'].nunique()} days",
        flush=True,
    )

    df_hist = pd.read_parquet(CONUS_V3_PARQUET)
    df_train = df_hist[df_hist["season"] <= 2023].reset_index(drop=True)
    df_cal = df_hist[df_hist["season"] == 2024].reset_index(drop=True)
    df_2025 = df_hist[df_hist["season"] == 2025].reset_index(drop=True)

    v4_model = json.loads(EDGE_V4_PATH.read_text(encoding="utf-8"))
    v5_model = json.loads(EDGE_V5_PATH.read_text(encoding="utf-8"))

    # Evaluate tail-boosted Mondrian variant (alpha=0.10 on top regime) on 2024-25 & 2025-26
    x_cal = extract_14_feature_matrix(df_cal)
    y_cal = np.maximum(0.0, df_cal["obs_snow_cm"].to_numpy(dtype=np.float64))
    q_cal_raw = evaluate_exported_mlp(x_cal, v4_model["mlp"], apply_conformal=False)
    tail_mondrian = fit_mondrian_conformal(
        q_cal_raw,
        y_cal,
        x_cal[:, 2],
        bin_edges=[8.0, 20.0, 40.0, 65.0],
        feature_index=2,
        alpha=0.10,
    )

    x_2025 = extract_14_feature_matrix(df_2025)
    y_2025 = np.maximum(0.0, df_2025["obs_snow_cm"].to_numpy(dtype=np.float64))
    q25_v5 = evaluate_exported_mlp(x_2025, v5_model["mlp"], apply_conformal=True)
    q25_tail = apply_mondrian_conformal(
        evaluate_exported_mlp(x_2025, v4_model["mlp"], apply_conformal=False),
        x_2025[:, 2],
        tail_mondrian,
    )

    x_train = extract_14_feature_matrix(pd.concat([df_train, df_cal], ignore_index=True))
    y_train = np.maximum(
        0.0,
        pd.concat([df_train, df_cal], ignore_index=True)["obs_snow_cm"].to_numpy(dtype=np.float64),
    )
    x_m = extract_14_feature_matrix(merged)
    obs_m = np.maximum(0.0, merged["obs_snow_cm"].to_numpy(dtype=np.float64))
    dates_m = merged["date"].astype(str).to_numpy()

    preds = {
        "noaa_nbm_2_5km": merged[["nbm_p10_cm", "nbm_p50_cm", "nbm_p90_cm"]].to_numpy(
            dtype=np.float64
        ),
        "raw_hrrr_10to1": _col_to_quantiles(merged, "hrrr_10to1_cm", spread=0.25),
        "hrrr_kuchera": _col_to_quantiles(merged, "hrrr_kuchera_cm", spread=0.25),
        "hrrr_asnow": _col_to_quantiles(merged, "hrrr_asnow_cm", spread=0.25),
        "emos_censored_normal": fit_predict_emos(
            pd.concat([df_train, df_cal], ignore_index=True), merged
        ),
        "linear_quantile_reg": fit_predict_lqr(x_train, y_train, x_m),
        "cirque_1_4_edge_v4": evaluate_exported_mlp(x_m, v4_model["mlp"], apply_conformal=True),
        "cirque_2_0_edge_v5": evaluate_exported_mlp(x_m, v5_model["mlp"], apply_conformal=True),
        "cirque_2_0_tail_alpha10": apply_mondrian_conformal(
            evaluate_exported_mlp(x_m, v4_model["mlp"], apply_conformal=False),
            x_m[:, 2],
            tail_mondrian,
        ),
    }
    ref_q = preds["cirque_2_0_edge_v5"]
    ref_crps = per_sample_crps_quantiles(obs_m, ref_q[:, 0], ref_q[:, 1], ref_q[:, 2])

    models_out: dict[str, Any] = {}
    for name, q_arr in preds.items():
        q_crps = per_sample_crps_quantiles(obs_m, q_arr[:, 0], q_arr[:, 1], q_arr[:, 2])
        models_out[name] = {
            "summary": compute_skill_summary(obs_m, q_arr),
            "ci95": block_bootstrap_ci(obs_m, q_arr, dates_m, n_boot=400, seed=42),
            "by_storm_size": _storm_breakdown(obs_m, q_arr),
            "dm_vs_cirque_2_0": None
            if name == "cirque_2_0_edge_v5"
            else diebold_mariano_clustered(ref_crps, q_crps, dates_m),
        }

    tail_study = {
        "season_2025_v5": {
            "summary": compute_skill_summary(y_2025, q25_v5),
            "heavy_ge30cm": _storm_breakdown(y_2025, q25_v5).get("heavy_ge30cm", {}),
        },
        "season_2025_tail_alpha10": {
            "summary": compute_skill_summary(y_2025, q25_tail),
            "heavy_ge30cm": _storm_breakdown(y_2025, q25_tail).get("heavy_ge30cm", {}),
        },
    }

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "full_season_2025_2026_matched_nbm": {
            "n_storms": int(len(merged)),
            "n_stations": int(merged["station_id"].nunique()),
            "n_days": int(merged["date"].nunique()),
            "models": models_out,
        },
        "extreme_tail_alpha10_pareto": tail_study,
    }
    write_record(OUT_JSON, report, overwrite=overwrite)

    md_lines = [
        "# Cirque Scientific Benchmark v2 (Full-Season 2025-26 & Operational NOAA NBM 2.5km)",
        "",
        f"Generated: `{report['generated_at']}`",
        "",
        f"## 1. Full-Season Unseen Winter 2025-26 ({len(merged)} storms, "
        f"{merged['station_id'].nunique()} SNOTEL stations, {merged['date'].nunique()} days)",
        "",
        "| Model | CRPS (cm) [95% CI] | MAE (cm) | 80% Cov | >=30cm Cov | DM vs Cirque-2.0 |",
        "|---|---|---|---|---|---|",
    ]
    for name, info in models_out.items():
        s = info["summary"]
        ci = info["ci95"]["crps_cm"]
        heavy_cov = info["by_storm_size"].get("heavy_ge30cm", {}).get("coverage_80pct")
        heavy_str = "—" if heavy_cov is None else f"{heavy_cov * 100:.1f}%"
        dm = info["dm_vs_cirque_2_0"]
        dm_str = "—" if dm is None else f"`DM={dm['dm_stat']}, p={dm['p_value']:.2e}`"
        md_lines.append(
            f"| `{name}` | {s['crps_cm']:.2f} [{ci['ci_low']:.2f}, {ci['ci_high']:.2f}] | "
            f"{s['mae_cm']:.2f} | {s['coverage_80pct'] * 100:.1f}% | "
            f"{heavy_str} | {dm_str} |"
        )

    s25_v5 = tail_study["season_2025_v5"]
    s25_t10 = tail_study["season_2025_tail_alpha10"]
    def _heavy_pct(entry: dict[str, Any]) -> str:
        cov = entry["heavy_ge30cm"].get("coverage_80pct")
        return "n/a (no >=30 cm storms)" if cov is None else f"{cov * 100:.1f}%"

    v5_heavy = _heavy_pct(s25_v5)
    t10_heavy = _heavy_pct(s25_t10)
    md_lines += [
        "",
        "## 2. Extreme-Storm Tail Tradeoff (alpha=0.20 vs alpha=0.10 on Season 2025)",
        "",
        f"- `Cirque-2.0 (alpha=0.20)`: CRPS `{s25_v5['summary']['crps_cm']:.3f} cm`, "
        f"80% Cov `{s25_v5['summary']['coverage_80pct'] * 100:.1f}%`, "
        f"`>=30 cm` Cov `{v5_heavy}`",
        f"- `Tail Alpha=0.10`: CRPS `{s25_t10['summary']['crps_cm']:.3f} cm`, "
        f"Overall Cov `{s25_t10['summary']['coverage_80pct'] * 100:.1f}%`, "
        f"`>=30 cm` Cov `{t10_heavy}`",
    ]
    write_record(OUT_MD, "\n".join(md_lines) + "\n", overwrite=overwrite)
    print("\n".join(md_lines), flush=True)


if __name__ == "__main__":
    main()
