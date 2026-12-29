#!/usr/bin/env python3
"""Backfill Japan & Southern Hemisphere GHCN+ARCO-ERA5 stations -> global_mountain_arco_era5_v7."""

from __future__ import annotations

import math
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import xarray as xr

SCRIPT_DIR = Path(__file__).resolve().parent
ENGINE_SRC = SCRIPT_DIR.parent / "src"
sys.path.insert(0, str(SCRIPT_DIR))
sys.path.insert(0, str(ENGINE_SRC))

import build_global_arco_era5 as bg  # noqa: E402
import colab_train_global_phase7 as phase7  # noqa: E402

JP_SH_RULES: dict[str, tuple[str, str, float, int]] = {
    "JA": ("Japan", "JP", 50.0, 60),
    "CI": ("S. Hemisphere", "CL", 300.0, 20),
    "AR": ("S. Hemisphere", "AR", 300.0, 50),
    "NZ": ("S. Hemisphere", "NZ", 300.0, 20),
    "AS": ("S. Hemisphere", "AU", 300.0, 20),
}


def main() -> None:
    base_dir = Path.home() / ".cache/cirque/cirque32res"
    out_dir = Path.home() / ".cache/cirque-ml/global_v7"
    out_dir.mkdir(parents=True, exist_ok=True)
    ghcn_cache = out_dir / "ghcn"
    v6_path = base_dir / "global_mountain_arco_era5_v6_10yr.parquet"
    v7_path = out_dir / "global_mountain_arco_era5_v7.parquet"

    phase7.GLOBAL_REGION_RULES = JP_SH_RULES
    stations_df = phase7._discover_global_stations(ghcn_cache)
    station_rows = stations_df.to_dict(orient="records")
    print(f"Discovered {len(station_rows)} Japan/SH stations", flush=True)

    min_date = "20180501"
    all_events: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for evs in pool.map(
            lambda st: phase7._fetch_station_storms(st, min_date=min_date), station_rows
        ):
            for ev in evs:
                if 2019 <= int(ev["season"]) <= 2025:
                    all_events.append(ev)

    ev_df = pd.DataFrame(all_events)
    print(
        f"Collected {len(ev_df)} JP/SH events across {ev_df['station_id'].nunique()} stations",
        flush=True,
    )
    print("By macro_region x season:")
    print(ev_df.groupby(["macro_region", "season"]).size().unstack(fill_value=0), flush=True)

    unique_dates: set[str] = set()
    for d_str, h_hrs in zip(ev_df["date"].tolist(), ev_df["horizon_hours"].tolist(), strict=True):
        base_dt = datetime.strptime(d_str, "%Y-%m-%d")
        n_days = max(1, int(h_hrs) // 24)
        for k in range(n_days):
            unique_dates.add((base_dt - timedelta(days=k)).strftime("%Y-%m-%d"))
    sorted_dates = sorted(unique_dates)
    print(f"Unique ARCO-ERA5 dates for JP/SH: {len(sorted_dates)}", flush=True)

    ds = xr.open_zarr(bg.ARCO_ERA5_URL, consolidated=True, storage_options={"token": "anon"})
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
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {
            pool.submit(
                phase7._retry_call,
                bg._fetch_era5_day_grid,
                ds,
                d_str,
                lat_idx,
                lon_idx,
                label=f"ARCO-ERA5 {d_str}",
            ): d_str
            for d_str in sorted_dates
        }
        for done_cnt, fut in enumerate(as_completed(futs), start=1):
            d_str = futs[fut]
            daily_records[d_str] = fut.result()
            if done_cnt % 50 == 0 or done_cnt == len(sorted_dates):
                print(f"  ARCO-ERA5 JP/SH: {done_cnt}/{len(sorted_dates)} dates", flush=True)

    out_rows: list[dict[str, Any]] = []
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
            continue
        elev_anom = st_elev - era5_elev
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

    v6_df = pd.read_parquet(v6_path)
    add_df = pd.DataFrame(out_rows)
    v7_df = pd.concat([v6_df, add_df], ignore_index=True)
    v7_df = v7_df.drop_duplicates(
        subset=["station_id", "date", "horizon_hours"], keep="first"
    ).reset_index(drop=True)
    tmp_p = v7_path.with_name(v7_path.name + ".tmp")
    v7_df.to_parquet(tmp_p, index=False)
    os.replace(tmp_p, v7_path)
    print(
        f"Saved v7 ({len(v7_df):,} rows, {v7_df['station_id'].nunique()} stations) -> {v7_path}",
        flush=True,
    )
    print(v7_df.groupby(["macro_region", "season"]).size().unstack(fill_value=0), flush=True)


if __name__ == "__main__":
    main()
