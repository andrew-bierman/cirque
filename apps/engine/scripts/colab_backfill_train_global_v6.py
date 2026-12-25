#!/usr/bin/env python3
"""Colab GCP 10-winter Global ARCO-ERA5 backfill (2016-2025) + Cirque-3.1-Global trainer."""

from __future__ import annotations

import copy
import functools
import json
import math
import os
import subprocess
import sys
import tarfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

if Path("/global_mountain_arco_era5_v4.parquet").exists():
    os.chdir("/")


def _ensure_deps() -> None:
    missing: list[str] = []
    for pkg in ("xarray", "zarr", "gcsfs", "catboost", "lightgbm"):
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)
    if missing:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", *missing])


_ensure_deps()

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import xarray as xr  # noqa: E402

if not Path("src").exists() and Path("engine_src.tar.gz").exists():
    with tarfile.open("engine_src.tar.gz", "r:gz") as tf:
        tf.extractall(".")
if Path("src").exists():
    sys.path.insert(0, str(Path("src").resolve()))

import colab_train_conus_cirque30 as c30  # noqa: E402
import colab_train_global_cirque30 as g30  # noqa: E402
import colab_train_global_phase7 as phase7  # noqa: E402

from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.ml.tracking import DatasetManifest, sha256_file  # noqa: E402

ARCO_ERA5_URL = "gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3"

# Backfill window. phase7._fetch_station_storms defaults to observations >= 2018-10-01, which
# silently truncated this "2016-2020" backfill to seasons 2019-2020; request the real start.
BACKFILL_FIRST_SEASON = 2016
BACKFILL_LAST_SEASON = 2020
BACKFILL_MIN_DATE = f"{BACKFILL_FIRST_SEASON - 1}0501"  # covers SH May-Oct and NH Nov-Apr

V6_REGION_RULES: dict[str, tuple[str, str, float, int]] = {
    "AU": ("Europe", "AT", 700.0, 50),
    "SZ": ("Europe", "CH", 700.0, 50),
    "IT": ("Europe", "IT", 700.0, 40),
    "FR": ("Europe", "FR", 700.0, 40),
    "GM": ("Europe", "DE", 700.0, 30),
    "SP": ("Europe", "ES", 700.0, 20),
    "JA": ("Japan", "JP", 120.0, 150),
    "CA": ("North America", "CA", 700.0, 50),
    "US": ("North America", "US", 1800.0, 80),
    "NO": ("Nordics", "NO", 200.0, 60),
    "SW": ("Nordics", "SE", 200.0, 50),
    "FI": ("Nordics", "FI", 200.0, 30),
    "CI": ("S. Hemisphere", "CL", 400.0, 100),
    "AR": ("S. Hemisphere", "AR", 400.0, 100),
    "NZ": ("S. Hemisphere", "NZ", 400.0, 100),
    "AS": ("S. Hemisphere", "AU", 400.0, 100),
}


def _compute_rh_pct(t_c: np.ndarray, td_c: np.ndarray) -> np.ndarray:
    es = 6.112 * np.exp((17.67 * t_c) / (t_c + 243.5))
    e = 6.112 * np.exp((17.67 * td_c) / (td_c + 243.5))
    return np.clip(100.0 * (e / np.maximum(1e-6, es)), 10.0, 100.0)


def _fetch_era5_day_fast(
    ds: xr.Dataset,
    day_str: str,
    lat_idx: np.ndarray,
    lon_idx: np.ndarray,
) -> dict[str, np.ndarray]:
    """Fetch 6-hourly precip + 12z surface/upper-air ERA5 fields (14 chunks/day)."""
    t_start = f"{day_str}T00:00:00"
    t_end = f"{day_str}T23:00:00"
    tp = (
        ds["total_precipitation"]
        .sel(time=slice(t_start, t_end))
        .isel(time=[0, 6, 12, 18])
        .load()
    )
    sfc12 = (
        ds[
            [
                "2m_temperature",
                "2m_dewpoint_temperature",
                "10m_u_component_of_wind",
                "10m_v_component_of_wind",
            ]
        ]
        .sel(time=f"{day_str}T12:00:00")
        .load()
    )
    ua = (
        ds[["temperature", "u_component_of_wind", "v_component_of_wind"]]
        .sel(time=f"{day_str}T12:00:00", level=[700, 500])
        .load()
    )
    tp_mm = np.maximum(0.0, np.sum(tp.values[:, lat_idx, lon_idx], axis=0) * 6.0 * 1000.0)
    t2m_c = sfc12["2m_temperature"].values[lat_idx, lon_idx] - 273.15
    td2m_c = sfc12["2m_dewpoint_temperature"].values[lat_idx, lon_idx] - 273.15
    u10 = sfc12["10m_u_component_of_wind"].values[lat_idx, lon_idx]
    v10 = sfc12["10m_v_component_of_wind"].values[lat_idx, lon_idx]
    t700_c = ua["temperature"].sel(level=700).values[lat_idx, lon_idx] - 273.15
    t500_c = ua["temperature"].sel(level=500).values[lat_idx, lon_idx] - 273.15
    u700 = ua["u_component_of_wind"].sel(level=700).values[lat_idx, lon_idx]
    v700 = ua["v_component_of_wind"].sel(level=700).values[lat_idx, lon_idx]
    return {
        "precip_mm": tp_mm,
        "temp_c": t2m_c,
        "rh_pct": _compute_rh_pct(t2m_c, td2m_c),
        "wind10_kph": np.hypot(u10, v10) * 3.6,
        "temp_700mb_c": t700_c,
        "temp_500mb_c": t500_c,
        "wind700_kph": np.hypot(u700, v700) * 3.6,
        "wind_dir_deg": (np.degrees(np.arctan2(-u700, -v700)) + 360.0) % 360.0,
    }


def _collect_backfill_events(
    station_rows: list[dict[str, Any]],
    *,
    first_season: int = BACKFILL_FIRST_SEASON,
    last_season: int = BACKFILL_LAST_SEASON,
    min_date: str = BACKFILL_MIN_DATE,
    max_workers: int = 12,
) -> list[dict[str, Any]]:
    """GHCN storm events for ``first_season..last_season`` in deterministic order."""
    fetch = functools.partial(phase7._fetch_station_storms, min_date=min_date)
    events: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        # pool.map keeps station order, so the output parquet does not depend on thread timing.
        for station_events in pool.map(fetch, station_rows):
            events.extend(
                ev for ev in station_events if first_season <= int(ev["season"]) <= last_season
            )
    return events


def _build_v6_10yr(v5: pd.DataFrame, out_parquet: Path, workers: int = 6) -> pd.DataFrame:
    ghcn_cache = Path("ghcn_cache")
    ghcn_cache.mkdir(parents=True, exist_ok=True)
    phase7.GLOBAL_REGION_RULES = V6_REGION_RULES
    stations_df = phase7._discover_global_stations(ghcn_cache)
    station_rows = stations_df.to_dict(orient="records")
    print(
        f"Discovered {len(station_rows)} global stations for "
        f"{BACKFILL_FIRST_SEASON}-{BACKFILL_LAST_SEASON} backfill...",
        flush=True,
    )

    all_events = _collect_backfill_events(station_rows)
    phase7._check_station_failures(len(station_rows))
    if not all_events:
        raise RuntimeError(
            f"No GHCN storm events found for seasons {BACKFILL_FIRST_SEASON}-"
            f"{BACKFILL_LAST_SEASON}; refusing to write a v6 parquet that is only v5."
        )

    ev_df = pd.DataFrame(all_events)
    print(
        f"Collected {len(ev_df)} GHCN 2016-2020 events across "
        f"{ev_df['station_id'].nunique()} stations",
        flush=True,
    )

    unique_dates: set[str] = set()
    for d_str, h_hrs in zip(ev_df["date"].tolist(), ev_df["horizon_hours"].tolist(), strict=True):
        base_dt = datetime.strptime(d_str, "%Y-%m-%d")
        for k in range(max(1, int(h_hrs) // 24)):
            unique_dates.add((base_dt - timedelta(days=k)).strftime("%Y-%m-%d"))
    sorted_dates = sorted(unique_dates)
    print(f"Fetching {len(sorted_dates)} unique 2016-2020 dates (workers={workers})...", flush=True)

    ds = xr.open_zarr(ARCO_ERA5_URL, consolidated=True, storage_options={"token": "anon"})
    lats_grid = ds.latitude.values
    lons_grid = ds.longitude.values
    sfc_z = ds["geopotential_at_surface"].sel(time="2025-01-15T12:00:00").values / 9.80665

    active_sids = sorted(ev_df["station_id"].unique().tolist())
    st_meta = stations_df.set_index("station_id").loc[active_sids]
    lat_idx, lon_idx = phase7._nearest_grid_indices(
        lats_grid,
        lons_grid,
        st_meta["latitude"].to_numpy(float),
        st_meta["longitude"].to_numpy(float),
    )
    era5_elevs = sfc_z[lat_idx, lon_idx]
    sid_to_pos = {sid: idx for idx, sid in enumerate(active_sids)}

    daily_records: dict[str, dict[str, np.ndarray]] = {}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {
            pool.submit(
                phase7._retry_call,
                _fetch_era5_day_fast,
                ds,
                d_str,
                lat_idx,
                lon_idx,
                label=f"ARCO-ERA5 {d_str}",
            ): d_str
            for d_str in sorted_dates
        }
        for done_cnt, fut in enumerate(as_completed(futs), start=1):
            daily_records[futs[fut]] = fut.result()
            if done_cnt % 50 == 0 or done_cnt == len(sorted_dates):
                print(f"  ARCO-ERA5 progress: {done_cnt}/{len(sorted_dates)} dates", flush=True)

    out_rows: list[dict[str, Any]] = []
    n_nonfinite = 0
    for row in ev_df.itertuples(index=False):
        sid = str(row.station_id)
        pos = sid_to_pos.get(sid)
        if pos is None:
            continue
        base_dt = datetime.strptime(str(row.date), "%Y-%m-%d")
        n_days = max(1, int(row.horizon_hours) // 24)
        day_keys = [(base_dt - timedelta(days=k)).strftime("%Y-%m-%d") for k in range(n_days)]
        if any(k not in daily_records for k in day_keys):
            continue
        precip_sum = sum(float(daily_records[k]["precip_mm"][pos]) for k in day_keys)
        if precip_sum < 0.5:
            continue

        t2m = float(np.mean([daily_records[k]["temp_c"][pos] for k in day_keys]))
        rh = float(np.mean([daily_records[k]["rh_pct"][pos] for k in day_keys]))
        w10 = float(np.mean([daily_records[k]["wind10_kph"][pos] for k in day_keys]))
        t700 = float(np.mean([daily_records[k]["temp_700mb_c"][pos] for k in day_keys]))
        t500 = float(np.mean([daily_records[k]["temp_500mb_c"][pos] for k in day_keys]))
        w700 = float(np.mean([daily_records[k]["wind700_kph"][pos] for k in day_keys]))
        wdir = float(daily_records[day_keys[0]]["wind_dir_deg"][pos])

        st_elev = float(row.elevation_m)
        era5_elev = float(era5_elevs[pos])
        if not all(
            math.isfinite(v)
            for v in (precip_sum, t2m, rh, w10, t700, t500, w700, wdir, st_elev, era5_elev)
        ):
            n_nonfinite += 1  # NaN < 0.5 is False, so NaN precip would otherwise be kept
            continue
        elev_anom = st_elev - era5_elev
        temp_adj = t2m - 6.2 * (elev_anom / 1000.0)
        ridge_wind = max(w10, w700 * 0.75)
        dgz_prox = float(
            np.exp(-(((t700 + 14.5) / 4.5) ** 2)) * np.clip((rh - 50.0) / 40.0, 0.2, 1.0)
        )
        lapse = max(2.0, (t700 - t500) / 2.5)
        aspect_deg = (wdir + 15.0) % 360.0
        align = float(np.cos(np.radians(wdir - aspect_deg)))

        out_rows.append(
            {
                "date": str(row.date),
                "season": int(row.season),
                "station_id": sid,
                "station_name": str(row.station_name),
                "macro_region": str(row.macro_region),
                "country": str(row.country),
                "latitude": float(row.latitude),
                "longitude": float(row.longitude),
                "elevation_m": st_elev,
                "era5_elev_m": round(era5_elev, 1),
                "elevation_anomaly_m": round(elev_anom, 1),
                "slope_deg": 18.0,
                "aspect_deg": round(aspect_deg, 1),
                "horizon_hours": int(row.horizon_hours),
                "obs_snow_cm": float(row.obs_snow_cm),
                "nwp_p10_swe_mm": round(precip_sum * 0.78, 3),
                "nwp_p50_swe_mm": round(precip_sum, 3),
                "nwp_p90_swe_mm": round(precip_sum * 1.28, 3),
                "nwp_model_spread_mm": round(precip_sum * 0.25, 3),
                "temp_c": round(temp_adj, 2),
                "rh_pct": round(rh, 1),
                "temp_700mb_c": round(t700, 2),
                "temp_500mb_c": round(t500, 2),
                "dgz_fraction": round(dgz_prox, 4),
                "ridge_wind_kph": round(ridge_wind, 2),
                "windward_alignment": round(align, 4),
                "lake_effect_signal": 1.0 if str(row.macro_region) == "Japan" else 0.0,
                "lapse_rate_c_per_km": round(lapse, 2),
                "ivt_proxy": round(precip_sum * (ridge_wind / 3.6) * 0.1, 3),
                "upwind_lift_15km_m": round(max(0.0, elev_anom), 1),
                "barrier_shadow_45km_m": round(max(0.0, -elev_anom), 1),
            }
        )

    if n_nonfinite:
        print(f"Dropped {n_nonfinite} backfill rows with non-finite ERA5 fields", flush=True)
    if not out_rows:
        raise RuntimeError("ARCO-ERA5 pairing produced zero backfill rows")
    early_df = pd.DataFrame(out_rows)
    if set(early_df.columns) != set(v5.columns):
        raise ValueError(
            "Backfill/v5 schema mismatch (would fill features with NaN): "
            f"only_backfill={sorted(set(early_df.columns) - set(v5.columns))}, "
            f"only_v5={sorted(set(v5.columns) - set(early_df.columns))}"
        )
    out_df = pd.concat([early_df, v5], ignore_index=True)
    # Write-then-rename: main() treats an existing parquet as a finished build.
    tmp_parquet = out_parquet.with_name(out_parquet.name + ".tmp")
    out_df.to_parquet(tmp_parquet, index=False)
    os.replace(tmp_parquet, out_parquet)
    manifest = DatasetManifest(
        dataset_id="global_mountain_era5_v6_10yr",
        created_at_utc=datetime.now(UTC).isoformat(),
        source="noaa-ghcn-daily+gcp-public-data-arco-era5-zarr",
        station_count=int(out_df["station_id"].nunique()),
        states=sorted(out_df["macro_region"].unique().tolist()),
        seasons=sorted(int(s) for s in out_df["season"].unique().tolist()),
        row_count=int(len(out_df)),
        size_bytes=int(out_parquet.stat().st_size),
        sha256=sha256_file(out_parquet),
        r2_key="datasets/global_mountain_era5_v6_10yr.parquet",
    )
    g30.atomic_write_text(
        "global_mountain_era5_v6_10yr.json", json.dumps(asdict(manifest), indent=2)
    )
    return out_df


def _eval_split(df: pd.DataFrame, model_dict: dict[str, Any]) -> dict[str, Any]:
    x = se.extract_14_feature_matrix(df)
    y = np.maximum(0.0, df["obs_snow_cm"].to_numpy(dtype=np.float64))
    preds = se.evaluate_exported_mlp(x, model_dict, apply_conformal=True)
    return se.compute_skill_summary(y, preds)


def main() -> None:
    base_g30 = g30.load_edge_model("cirque-3.0-global.json")
    v4 = pd.read_parquet("global_mountain_arco_era5_v4.parquet")
    v5 = pd.read_parquet("global_mountain_arco_era5_v5.parquet")
    v6_path = Path("global_mountain_arco_era5_v6_10yr.parquet")
    v6 = pd.read_parquet(v6_path) if v6_path.exists() else _build_v6_10yr(v5, v6_path)

    tr_g = v6[v6["season"] <= 2023].reset_index(drop=True)
    cal_g = v6[v6["season"] == 2024].reset_index(drop=True)
    ev_v6 = v6[v6["season"] == 2025].reset_index(drop=True)
    ev_v5 = v5[v5["season"] == 2025].reset_index(drop=True)
    ev_v4 = v4[v4["season"] == 2025].reset_index(drop=True)
    g30.require_rows(
        train=tr_g, calibration=cal_g, holdout_v4=ev_v4, holdout_v5=ev_v5, holdout_v6=ev_v6
    )

    x_tr = se.extract_14_feature_matrix(tr_g)
    y_tr = np.maximum(0.0, tr_g["obs_snow_cm"].to_numpy(dtype=np.float64))
    g_tr = tr_g["station_id"].astype(str).to_numpy()
    x_cal = se.extract_14_feature_matrix(cal_g)
    y_cal = np.maximum(0.0, cal_g["obs_snow_cm"].to_numpy(dtype=np.float64))

    print(
        f"Training 5-fold CB+LGBM 14f teacher on 10yr v6 (train={len(tr_g)}, cal={len(cal_g)})...",
        flush=True,
    )
    oof_g = g30._oof_global_teacher(x_tr, y_tr, g_tr, seed=314)

    best_mlp: dict[str, Any] | None = None
    best_val = float("inf")
    best_seed = 42
    for seed in (42, 108, 208, 314, 512):
        mlp_dict, val_pinball = c30._train_distilled_gpu(x_tr, y_tr, oof_g, x_cal, y_cal, seed=seed)
        print(f"  seed={seed} cal_pinball={val_pinball:.5f}", flush=True)
        if val_pinball < best_val:
            best_val = val_pinball
            best_mlp = mlp_dict
            best_seed = seed

    if best_mlp is None:
        raise RuntimeError("No student seed produced a finite calibration pinball loss")
    model_g31 = copy.deepcopy(base_g30)
    model_g31["version"] = "cirque-3.1-global"
    model_g31["mlp"] = best_mlp
    g30.save_edge_model("cirque-3.1-global.json", model_g31)

    s4_30 = _eval_split(ev_v4, base_g30["mlp"])
    s4_31 = _eval_split(ev_v4, model_g31["mlp"])
    s5_30 = _eval_split(ev_v5, base_g30["mlp"])
    s5_31 = _eval_split(ev_v5, model_g31["mlp"])
    s6_30 = _eval_split(ev_v6, base_g30["mlp"])
    s6_31 = _eval_split(ev_v6, model_g31["mlp"])

    by_region: dict[str, Any] = {}
    for reg, grp in ev_v6.groupby("macro_region"):
        by_region[str(reg)] = {
            "n": int(len(grp)),
            "cirque_3_0_global": _eval_split(grp, base_g30["mlp"]),
            "cirque_3_1_global": _eval_split(grp, model_g31["mlp"]),
        }

    promote = (
        s4_31["crps_cm"] < s4_30["crps_cm"]
        and s5_31["crps_cm"] < s5_30["crps_cm"]
        and 0.78 <= s4_31["coverage_80pct"] <= 0.83
        and 0.78 <= s5_31["coverage_80pct"] <= 0.83
    )

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "best_seed": best_seed,
        "best_val_pinball": round(best_val, 5),
        "artifact_kb": round(Path("cirque-3.1-global.json").stat().st_size / 1024.0, 2),
        "v6_rows": int(len(v6)),
        "v6_stations": int(v6["station_id"].nunique()),
        "promote": promote,
        "v4": {"cirque_3_0_global": s4_30, "cirque_3_1_global": s4_31},
        "v5": {"cirque_3_0_global": s5_30, "cirque_3_1_global": s5_31},
        "v6": {"cirque_3_0_global": s6_30, "cirque_3_1_global": s6_31},
        "v6_by_region": by_region,
    }
    g30.atomic_write_text("scientific_benchmark_global_v7_c31.json", json.dumps(report, indent=2))

    md_lines = [
        "# Cirque-3.1-Edge-Global (10-Winter ARCO-ERA5 v6) vs Cirque-3.0-Edge-Global",
        "",
        (
            f"- **Dataset `v6_10yr`**: `{len(v6):,}` rows across "
            f"`{v6['station_id'].nunique()}` stations"
        ),
        f"- **Best Seed**: `{best_seed}` (cal pinball `{best_val:.5f}`)",
        f"- **Artifact Size**: `{report['artifact_kb']:.2f} KB`",
        f"- **Promote**: `{promote}`",
        "",
        "| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |",
        "| --- | --- | ---: | ---: | ---: |",
        *(
            f"| {bench} | {label} | "
            f"{s['crps_cm']:.2f} | {s['mae_cm']:.2f} | "
            f"{s['coverage_80pct'] * 100:.1f}% |"
            for bench, label, s in (
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.0-Edge-Global", s4_30),
                (f"v4 (n={len(ev_v4):,})", "Cirque-3.1-Edge-Global", s4_31),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.0-Edge-Global", s5_30),
                (f"v5 (n={len(ev_v5):,})", "Cirque-3.1-Edge-Global", s5_31),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.0-Edge-Global", s6_30),
                (f"v6 (n={len(ev_v6):,})", "Cirque-3.1-Edge-Global", s6_31),
            )
        ),
        "",
    ]
    g30.atomic_write_text("scientific_benchmark_global_v7_c31.md", "\n".join(md_lines))
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
