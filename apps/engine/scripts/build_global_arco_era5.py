#!/usr/bin/env python3
"""Build CirqueBench-Global-v5 from NOAA GHCN-Daily + Google ARCO-ERA5 (0 Open-Meteo calls)."""

from __future__ import annotations

import argparse
import math
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import xarray as xr

sys.path.insert(0, str(Path(__file__).resolve().parent))
import colab_train_global_phase7 as phase7  # noqa: E402

from cirque_engine.ml.tracking import DatasetManifest, save_dataset_manifest, sha256_file  # noqa: E402

ARCO_ERA5_URL = "gs://gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3"
DEFAULT_OUT_DIR = Path.home() / ".cache/cirque/arco_era5"
REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MANIFEST = REPO_ROOT / "apps/engine/experiments/datasets/global_mountain_era5_v5.json"

V5_REGION_RULES: dict[str, tuple[str, str, float, int]] = {
    "AU": ("Europe", "AT", 700.0, 50),
    "SZ": ("Europe", "CH", 700.0, 50),
    "IT": ("Europe", "IT", 700.0, 40),
    "FR": ("Europe", "FR", 700.0, 40),
    "GM": ("Europe", "DE", 700.0, 30),
    "SP": ("Europe", "ES", 700.0, 20),
    "JA": ("Japan", "JP", 150.0, 100),
    "CA": ("North America", "CA", 700.0, 50),
    "US": ("North America", "US", 1800.0, 80),
    "NO": ("Nordics", "NO", 200.0, 60),
    "SW": ("Nordics", "SE", 200.0, 50),
    "FI": ("Nordics", "FI", 200.0, 30),
    "CI": ("S. Hemisphere", "CL", 500.0, 50),
    "AR": ("S. Hemisphere", "AR", 500.0, 50),
    "NZ": ("S. Hemisphere", "NZ", 500.0, 50),
    "AS": ("S. Hemisphere", "AU", 500.0, 50),
}


def _compute_rh_pct(t_c: np.ndarray, td_c: np.ndarray) -> np.ndarray:
    es = 6.112 * np.exp((17.67 * t_c) / (t_c + 243.5))
    e = 6.112 * np.exp((17.67 * td_c) / (td_c + 243.5))
    return np.clip(100.0 * (e / np.maximum(1e-6, es)), 10.0, 100.0)


def _fetch_era5_day_grid(
    ds: xr.Dataset,
    day_str: str,
    lat_idx: np.ndarray,
    lon_idx: np.ndarray,
) -> dict[str, np.ndarray]:
    """Fetch 3-hourly surface + 12z 700/500 hPa ERA5 fields for one UTC date at station indices."""
    t_start = f"{day_str}T00:00:00"
    t_end = f"{day_str}T23:00:00"
    sfc = (
        ds[
            [
                "total_precipitation",
                "2m_temperature",
                "2m_dewpoint_temperature",
                "10m_u_component_of_wind",
                "10m_v_component_of_wind",
            ]
        ]
        .sel(time=slice(t_start, t_end))
        .isel(time=list(range(0, 24, 3)))
        .load()
    )
    ua = (
        ds[["temperature", "u_component_of_wind", "v_component_of_wind"]]
        .sel(time=f"{day_str}T12:00:00", level=[700, 500])
        .load()
    )

    # 3-hourly precip sum * 3 gives 24h accumulation in meters -> * 1000 = mm
    tp_mm = np.maximum(
        0.0,
        np.sum(sfc["total_precipitation"].values[:, lat_idx, lon_idx], axis=0) * 3.0 * 1000.0,
    )
    t2m_c = np.mean(sfc["2m_temperature"].values[:, lat_idx, lon_idx], axis=0) - 273.15
    td2m_c = np.mean(sfc["2m_dewpoint_temperature"].values[:, lat_idx, lon_idx], axis=0) - 273.15
    rh_pct = _compute_rh_pct(t2m_c, td2m_c)

    u10 = np.mean(sfc["10m_u_component_of_wind"].values[:, lat_idx, lon_idx], axis=0)
    v10 = np.mean(sfc["10m_v_component_of_wind"].values[:, lat_idx, lon_idx], axis=0)
    wind10_kph = np.hypot(u10, v10) * 3.6

    t700_c = ua["temperature"].sel(level=700).values[lat_idx, lon_idx] - 273.15
    t500_c = ua["temperature"].sel(level=500).values[lat_idx, lon_idx] - 273.15
    u700 = ua["u_component_of_wind"].sel(level=700).values[lat_idx, lon_idx]
    v700 = ua["v_component_of_wind"].sel(level=700).values[lat_idx, lon_idx]
    wind700_kph = np.hypot(u700, v700) * 3.6
    wind_dir_deg = (np.degrees(np.arctan2(-u700, -v700)) + 360.0) % 360.0

    return {
        "precip_mm": tp_mm,
        "temp_c": t2m_c,
        "rh_pct": rh_pct,
        "wind10_kph": wind10_kph,
        "temp_700mb_c": t700_c,
        "temp_500mb_c": t500_c,
        "wind700_kph": wind700_kph,
        "wind_dir_deg": wind_dir_deg,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Global ARCO-ERA5 + GHCN dataset (v5).")
    parser.add_argument("--start-season", type=int, default=2021)
    parser.add_argument("--end-season", type=int, default=2025)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    args = parser.parse_args()

    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    ghcn_cache = out_dir / "ghcn"
    parquet_path = out_dir / "global_mountain_arco_era5_v5.parquet"
    daily_cache_path = out_dir / "era5_daily_cache.parquet"

    phase7.GLOBAL_REGION_RULES = V5_REGION_RULES
    stations_df = phase7._discover_global_stations(ghcn_cache)
    station_rows = stations_df.to_dict(orient="records")

    print(f"Fetching GHCN-Daily snow observations for {len(station_rows)} stations...", flush=True)
    # phase7 only reads observations >= DEFAULT_MIN_DATE unless told otherwise; widen it when an
    # earlier --start-season is requested so those seasons are not silently empty.
    min_date = min(phase7.DEFAULT_MIN_DATE, f"{args.start_season - 1}0501")
    all_events: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        # pool.map keeps station order, so the output parquet does not depend on thread timing.
        for evs in pool.map(
            lambda st: phase7._fetch_station_storms(st, min_date=min_date), station_rows
        ):
            for ev in evs:
                if args.start_season <= int(ev["season"]) <= args.end_season:
                    all_events.append(ev)
    phase7._check_station_failures(len(station_rows))
    if not all_events:
        raise RuntimeError(
            f"No GHCN storm events found for seasons {args.start_season}-{args.end_season}"
        )

    ev_df = pd.DataFrame(all_events)
    print(
        f"Collected {len(ev_df)} GHCN storm events across "
        f"{ev_df['station_id'].nunique()} stations ({args.start_season}-{args.end_season})",
        flush=True,
    )

    # Identify all unique (station_idx, date) pairs needed across 24h/48h/72h windows
    unique_dates: set[str] = set()
    for d_str, h_hrs in zip(ev_df["date"].tolist(), ev_df["horizon_hours"].tolist(), strict=True):
        base_dt = datetime.strptime(d_str, "%Y-%m-%d")
        n_days = max(1, int(h_hrs) // 24)
        for k in range(n_days):
            unique_dates.add((base_dt - timedelta(days=k)).strftime("%Y-%m-%d"))

    sorted_dates = sorted(unique_dates)
    print(f"Unique storm-window dates to read from ARCO-ERA5: {len(sorted_dates)}", flush=True)

    ds = xr.open_zarr(ARCO_ERA5_URL, consolidated=True, storage_options={"token": "anon"})
    lats_grid = ds.latitude.values
    lons_grid = ds.longitude.values
    sfc_z = ds["geopotential_at_surface"].sel(time="2025-01-15T12:00:00").values / 9.80665

    active_sids = sorted(ev_df["station_id"].unique().tolist())
    st_meta = stations_df.set_index("station_id").loc[active_sids]
    lat_idx, lon_idx = phase7._nearest_grid_indices(
        lats_grid,
        lons_grid,
        st_meta["latitude"].to_numpy(dtype=np.float64),
        st_meta["longitude"].to_numpy(dtype=np.float64),
    )
    era5_elevs = sfc_z[lat_idx, lon_idx]
    sid_to_pos = {sid: idx for idx, sid in enumerate(active_sids)}

    daily_records: dict[str, dict[str, np.ndarray]] = {}
    if daily_cache_path.exists():
        cached_daily = pd.read_parquet(daily_cache_path)
        for d_str, grp in cached_daily.groupby("date"):
            grp_s = grp.set_index("station_id").reindex(active_sids)
            if not grp_s["precip_mm"].isna().any():
                daily_records[str(d_str)] = {
                    col: grp_s[col].to_numpy(dtype=np.float64)
                    for col in (
                        "precip_mm",
                        "temp_c",
                        "rh_pct",
                        "wind10_kph",
                        "temp_700mb_c",
                        "temp_500mb_c",
                        "wind700_kph",
                        "wind_dir_deg",
                    )
                }
        print(f"Loaded {len(daily_records)} cached ERA5 dates", flush=True)

    missing_dates = [d for d in sorted_dates if d not in daily_records]
    if missing_dates:
        print(
            f"Reading {len(missing_dates)} dates from ARCO-ERA5 (workers={args.workers})...",
            flush=True,
        )

        def _flush_cache() -> None:
            cache_rows = [
                pd.DataFrame({"date": d_str, "station_id": active_sids, **arrays})
                for d_str, arrays in daily_records.items()
            ]
            if cache_rows:
                # Write-then-rename so an interrupted checkpoint never corrupts the cache.
                tmp_cache = daily_cache_path.with_name(daily_cache_path.name + ".tmp")
                pd.concat(cache_rows, ignore_index=True).to_parquet(tmp_cache, index=False)
                os.replace(tmp_cache, daily_cache_path)

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {
                pool.submit(
                    phase7._retry_call,
                    _fetch_era5_day_grid,
                    ds,
                    d_str,
                    lat_idx,
                    lon_idx,
                    label=f"ARCO-ERA5 {d_str}",
                ): d_str
                for d_str in missing_dates
            }
            for done_cnt, fut in enumerate(as_completed(futs), start=1):
                d_str = futs[fut]
                daily_records[d_str] = fut.result()
                if done_cnt % 50 == 0 or done_cnt == len(missing_dates):
                    _flush_cache()
                    print(
                        f"  ARCO-ERA5 checkpoint: {done_cnt}/{len(missing_dates)} dates", flush=True
                    )

    # Assemble multi-horizon training rows matching global_mountain_era5_v3 schema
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
        # Lapse-rate elevation adjustment (~6.2 C/km)
        temp_adj = t2m - 6.2 * (elev_anom / 1000.0)
        ridge_wind = max(w10, w700 * 0.75)
        dgz_prox = math.exp(-(((t700 + 14.5) / 4.5) ** 2)) * np.clip((rh - 50.0) / 40.0, 0.2, 1.0)
        lapse = max(2.0, (t700 - t500) / 2.5)
        aspect_deg = (wdir + 15.0) % 360.0
        align = math.cos(math.radians(wdir - aspect_deg))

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
                "dgz_fraction": round(float(dgz_prox), 4),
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
        print(f"Dropped {n_nonfinite} rows with non-finite ERA5 fields", flush=True)
    if not out_rows:
        raise RuntimeError("ARCO-ERA5 pairing produced zero rows; nothing written")
    out_df = pd.DataFrame(out_rows)
    tmp_parquet = parquet_path.with_name(parquet_path.name + ".tmp")
    out_df.to_parquet(tmp_parquet, index=False)
    os.replace(tmp_parquet, parquet_path)
    print(
        f"Saved {len(out_df)} rows across {out_df['station_id'].nunique()} stations "
        f"and {out_df['macro_region'].nunique()} macro-regions -> {parquet_path}",
        flush=True,
    )
    print("By macro_region:", out_df["macro_region"].value_counts().to_dict(), flush=True)
    print("By season:", out_df["season"].value_counts().sort_index().to_dict(), flush=True)

    manifest = DatasetManifest(
        dataset_id="global_mountain_era5_v5",
        created_at_utc=datetime.now(UTC).isoformat(),
        source="noaa-ghcn-daily+gcp-public-data-arco-era5-zarr",
        station_count=int(out_df["station_id"].nunique()),
        states=sorted(out_df["macro_region"].unique().tolist()),
        seasons=sorted(int(s) for s in out_df["season"].unique().tolist()),
        row_count=int(len(out_df)),
        size_bytes=int(parquet_path.stat().st_size),
        sha256=sha256_file(parquet_path),
        r2_key="datasets/global_mountain_era5_v5.parquet",
    )
    save_dataset_manifest(manifest, REPO_ROOT / "apps/engine/experiments")
    manifest_path = REPO_ROOT / "apps/engine/experiments/datasets/global_mountain_era5_v5.json"
    print(f"Saved manifest -> {manifest_path}", flush=True)


if __name__ == "__main__":
    main()
