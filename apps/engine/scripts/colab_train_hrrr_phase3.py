#!/usr/bin/env python3
"""Phase 3a: 200-station 5-winter (2021-2025) 3km HRRR Zarr + terrain/IVT physics trainer."""

from __future__ import annotations

import argparse
import asyncio
import copy
import math
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd
import s3fs
import zarr
from pyproj import CRS, Transformer

from cirque_engine.ingest.historical import (
    MAX_SLR,
    MIN_DELTA_SNOW_CM,
    MIN_DELTA_SWE_MM,
    MIN_SLR,
    WASATCH_STATIONS,
    HistoricalDataClient,
    HistoricalStation,
    _parse_snotel_daily_series,
    cool_season_for_date,
)
from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    apply_conformal_quantile_calibration,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    extract_slr_feature_vector,
    extract_swe_feature_vector,
    fit_conformal_quantile_offset,
    predict_joint_quantile_snow,
)
from cirque_engine.ml.tracking import (
    DatasetManifest,
    ExperimentRun,
    save_dataset_manifest,
    save_experiment_run,
    sha256_file,
)
from cirque_engine.physics.snow_quality import kuchera_slr
from cirque_engine.resorts import load_resorts

AWDB_STATIONS_URL = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations"
TARGET_STATES: tuple[str, ...] = ("UT", "CO", "WY", "MT", "ID", "CA", "WA", "OR")
HRRR_CRS = CRS.from_proj4(
    "+proj=lcc +lat_1=38.5 +lat_2=38.5 +lat_0=38.5 +lon_0=-97.5 +R=6371229 +units=m +no_defs"
)
PHYSICS_EXTRA_COLS: tuple[str, ...] = (
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "ivt_proxy",
    "lapse_rate_c_per_km",
)


def _nonneg_or_nan(value: float) -> float:
    """Clamp at zero but keep NaN/inf visible.

    ``max(0.0, nan)`` is ``0.0`` in Python, which used to turn a missing HRRR precipitation
    cell into a confident "0 mm" forecast that then passed the ``math.isfinite`` row filter.
    """
    v = float(value)
    return max(0.0, v) if math.isfinite(v) else math.nan


def _sorted_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Canonical (date, station_id) order.

    ``as_completed`` yields storm days in network-arrival order, so the row order (and with it
    the parquet sha256 and every seeded mini-batch shuffle downstream) differed between two
    otherwise identical fetches.
    """
    return sorted(rows, key=lambda r: (str(r["date"]), str(r["station_id"])))


def _select_stations(awdb_rows: list[dict[str, Any]], max_stations: int) -> list[HistoricalStation]:
    """Select up to 25 active :SNTL stations per state across elevation & sub-regions."""
    per_state_cap = max(1, math.ceil(max_stations / len(TARGET_STATES)))
    selected: dict[str, HistoricalStation] = {}
    state_counts: dict[str, int] = {st: 0 for st in TARGET_STATES}

    def _try_add(station: HistoricalStation, state: str) -> bool:
        if state not in state_counts or station.station_id in selected:
            return False
        if state_counts[state] >= per_state_cap or len(selected) >= max_stations:
            return False
        selected[station.station_id] = station
        state_counts[state] += 1
        return True

    for st in WASATCH_STATIONS:
        st_code = st.station_id.split(":")[1] if ":" in st.station_id else "UT"
        _try_add(st, st_code)

    for resort in load_resorts():
        for s in resort.stations:
            if s.network != "SNOTEL" or not s.station_id.endswith(":SNTL"):
                continue
            st_code = s.station_id.split(":")[1] if ":" in s.station_id else ""
            _try_add(
                HistoricalStation(
                    station_id=s.station_id,
                    name=s.name,
                    resort_slug=resort.slug,
                    latitude=s.latitude,
                    longitude=s.longitude,
                    elevation_m=s.elevation_m,
                    aspect_deg=340.0,
                    slope_deg=24.0,
                ),
                st_code,
            )

    by_state: dict[str, list[HistoricalStation]] = {st: [] for st in TARGET_STATES}
    for item in awdb_rows:
        triplet = str(item.get("stationTriplet") or "")
        state = str(item.get("stateCode") or "")
        if state not in by_state or not triplet.endswith(":SNTL") or triplet in selected:
            continue
        lat, lon, elev_ft = item.get("latitude"), item.get("longitude"), item.get("elevation")
        if lat is None or lon is None or elev_ft is None:
            continue
        elev_m = float(elev_ft) * 0.3048
        if elev_m < 1200.0:
            continue
        by_state[state].append(
            HistoricalStation(
                station_id=triplet,
                name=str(item.get("name") or triplet),
                resort_slug=f"{state.lower()}-{triplet.split(':')[0]}",
                latitude=float(lat),
                longitude=float(lon),
                elevation_m=round(elev_m, 1),
                aspect_deg=330.0,
                slope_deg=22.0,
            )
        )

    # Distribute remaining slots per state across elevation quantiles and lat/lon sub-regions.
    ordered_by_state: dict[str, list[HistoricalStation]] = {}
    for state, lst in by_state.items():
        lst.sort(key=lambda s: s.elevation_m)
        need = max(0, per_state_cap - state_counts[state])
        if not lst or need == 0:
            ordered_by_state[state] = []
            continue
        if len(lst) <= need:
            ordered_by_state[state] = lst
            continue
        buckets = np.array_split(np.arange(len(lst)), need)
        sampled: list[HistoricalStation] = []
        for b_idx, bucket in enumerate(buckets):
            cands = sorted(
                (lst[int(i)] for i in bucket),
                key=lambda s: (s.latitude, s.longitude),
            )
            pick = cands[(b_idx * 3) % len(cands)]
            sampled.append(pick)
        ordered_by_state[state] = sampled

    idx = 0
    while len(selected) < max_stations:
        added = False
        for state in TARGET_STATES:
            if state_counts[state] >= per_state_cap:
                continue
            if idx < len(ordered_by_state[state]) and _try_add(
                ordered_by_state[state][idx], state
            ):
                added = True
                if len(selected) >= max_stations:
                    break
        if not added:
            break
        idx += 1

    return list(selected.values())[:max_stations]


async def _fetch_snotel(
    start_season: int, end_season: int, max_stations: int
) -> tuple[list[HistoricalStation], list[dict[str, Any]]]:
    snotel_begin = date(start_season - 1, 10, 31)
    end_dt = date(end_season, 4, 30)
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.get(
            AWDB_STATIONS_URL, params={"networkCds": "SNTL", "activeOnly": "true"}
        )
        resp.raise_for_status()
        stations = _select_stations(resp.json(), max_stations=max_stations)
        state_summary: dict[str, int] = {}
        for st in stations:
            sc = st.station_id.split(":")[1] if ":" in st.station_id else "??"
            state_summary[sc] = state_summary.get(sc, 0) + 1
        print(
            f"Selected {len(stations)} :SNTL stations across {TARGET_STATES}: {state_summary}",
            flush=True,
        )
        fetcher = HistoricalDataClient(client=client, timeout_s=60.0)
        payload: list[dict[str, Any]] = []
        for i in range(0, len(stations), 15):
            payload.extend(
                await fetcher.fetch_snotel_daily(stations[i : i + 15], snotel_begin, end_dt)
            )
        print(f"Fetched USDA SNOTEL records for {len(payload)} stations", flush=True)
    return stations, payload


def _upwind_terrain_features(
    iy: int,
    ix: int,
    station_elev_m: float,
    u700: float,
    v700: float,
    hgt_grid: np.ndarray,
) -> tuple[float, float]:
    """Compute upwind_lift_15km_m and barrier_shadow_45km_m from the cached 3km HRRR DEM grid."""
    speed_ms = math.hypot(u700, v700)
    if speed_ms <= 0.5:
        return 0.0, 0.0
    ny, nx = hgt_grid.shape
    ux = -u700 / speed_ms
    uy = -v700 / speed_ms

    # 3 km grid spacing -> 15 km is 5 grid cells upwind
    iy15 = min(ny - 1, max(0, int(round(iy + uy * 5.0))))
    ix15 = min(nx - 1, max(0, int(round(ix + ux * 5.0))))
    dem_15km = float(hgt_grid[iy15, ix15])
    upwind_lift_15km_m = station_elev_m - dem_15km

    # Sample 15 km to 45 km upwind (5..15 grid cells) for barrier rain-shadowing
    max_upwind_dem = dem_15km
    for step in range(5, 16):
        iy_k = min(ny - 1, max(0, int(round(iy + uy * step))))
        ix_k = min(nx - 1, max(0, int(round(ix + ux * step))))
        val = float(hgt_grid[iy_k, ix_k])
        if val > max_upwind_dem:
            max_upwind_dem = val
    barrier_shadow_45km_m = max(0.0, max_upwind_dem - station_elev_m)
    return upwind_lift_15km_m, barrier_shadow_45km_m


def _read_hrrr_day(
    day: date,
    events: list[tuple[int, float, float, float, float | None]],
    stations: list[HistoricalStation],
    iy_list: list[int],
    ix_list: list[int],
    hrrr_elevs: list[float],
    hgt_grid: np.ndarray,
) -> list[dict[str, Any]]:
    """Fetch 3km operational HRRR 00z 24h forecast fields for one storm day."""
    fs = s3fs.S3FileSystem(anon=True)
    ymd = day.strftime("%Y%m%d")
    base = f"hrrrzarr/sfc/{ymd}/{ymd}_00z_fcst.zarr"
    if not fs.exists(f"{base}/surface/APCP_acc_fcst/surface/APCP_acc_fcst"):
        return []

    def _arr(subpath: str) -> Any:
        leaf = subpath.split("/")[1]
        return zarr.open(s3fs.S3Map(f"{base}/{subpath}", s3=fs, check=False), mode="r")[leaf]

    try:
        apcp_a = _arr("surface/APCP_acc_fcst/surface")
        asnow_a = _arr("surface/ASNOW_acc_fcst/surface")
        t2m_a = _arr("2m_above_ground/TMP/2m_above_ground")
        rh_a = _arr("2m_above_ground/RH/2m_above_ground")
        t700_a = _arr("700mb/TMP/700mb")
        u700_a = _arr("700mb/UGRD/700mb")
        v700_a = _arr("700mb/VGRD/700mb")
        t500_a = _arr("500mb/TMP/500mb")
    except Exception as exc:
        print(f"  HRRR {ymd}: day skipped ({type(exc).__name__}: {exc})", flush=True)
        return []

    rows: list[dict[str, Any]] = []
    season = cool_season_for_date(day)
    if season is None:
        return []

    for s_idx, delta_swe_mm, delta_snow_cm, obs_slr, tobs_c in events:
        iy, ix = iy_list[s_idx], ix_list[s_idx]
        st = stations[s_idx]
        try:
            apcp_24 = _nonneg_or_nan(float(apcp_a[23, iy, ix]))
            apcp_12 = _nonneg_or_nan(float(apcp_a[11, iy, ix]))
            asnow_24_cm = _nonneg_or_nan(float(asnow_a[23, iy, ix]) * 100.0)
            t2m_c = float(t2m_a[12, iy, ix]) - 273.15
            rh_pct = float(np.clip(float(rh_a[12, iy, ix]), 15.0, 100.0))
            temp_700 = float(t700_a[12, iy, ix]) - 273.15
            temp_500 = float(t500_a[12, iy, ix]) - 273.15
            u700 = float(u700_a[12, iy, ix])
            v700 = float(v700_a[12, iy, ix])
        except Exception:
            continue
        if not all(
            math.isfinite(v)
            for v in (
                apcp_24,
                apcp_12,
                asnow_24_cm,
                t2m_c,
                rh_pct,
                temp_700,
                temp_500,
                u700,
                v700,
            )
        ):
            # A missing ASNOW cell used to be clamped to a confident "0 cm" raw-HRRR baseline
            # (and an 18-feature teacher input); drop the row like any other missing field.
            continue

        temp_c = (
            0.5 * float(tobs_c) + 0.5 * t2m_c
            if (tobs_c is not None and -45.0 <= float(tobs_c) <= 20.0)
            else t2m_c
        )
        ridge_wind_kph = math.hypot(u700, v700) * 3.6
        wind_dir_deg = (math.degrees(math.atan2(-u700, -v700)) + 360.0) % 360.0
        wind_align = math.cos(math.radians(wind_dir_deg - st.aspect_deg))
        elev_anom = float(st.elevation_m - hrrr_elevs[s_idx])
        moisture = float(np.clip((rh_pct - 55.0) / 35.0, 0.2, 1.0))
        dgz_frac = float(np.clip(math.exp(-(((temp_700 + 14.5) / 4.5) ** 2)) * moisture, 0.0, 1.0))
        state = st.station_id.split(":")[1] if ":" in st.station_id else "UT"
        nw_flow = max(0.0, math.cos(math.radians(wind_dir_deg - 315.0)))
        lake_sig = (
            float(np.clip((-temp_700 - 8.0) / 10.0, 0.0, 1.0) * nw_flow) if state == "UT" else 0.0
        )

        # Zero-extra-S3-read physics features
        upwind_lift_15km_m, barrier_shadow_45km_m = _upwind_terrain_features(
            iy, ix, st.elevation_m, u700, v700, hgt_grid
        )
        es_hpa = 6.112 * math.exp((17.67 * t2m_c) / (t2m_c + 243.5))
        ivt_proxy = es_hpa * (rh_pct / 100.0) * ridge_wind_kph
        lapse_rate_c_per_km = (t2m_c - temp_700) / max(0.3, (3010.0 - hrrr_elevs[s_idx]) / 1000.0)

        p_second_half = max(0.0, apcp_24 - apcp_12)
        spread_mm = max(1.0, abs(apcp_12 - p_second_half) * 0.5 + 0.15 * apcp_24)
        kuchera = kuchera_slr(t2m_c, rh_pct, ridge_wind_kph, temp_500)

        rows.append(
            {
                "date": day.isoformat(),
                "season": season,
                "state": state,
                "station_id": st.station_id,
                "station_name": st.name,
                "elevation_m": st.elevation_m,
                "hrrr_elev_m": round(hrrr_elevs[s_idx], 1),
                "elevation_anomaly_m": round(elev_anom, 1),
                "slope_deg": st.slope_deg,
                "aspect_deg": st.aspect_deg,
                "nwp_p10_swe_mm": round(max(0.0, apcp_24 - 0.8 * spread_mm), 3),
                "nwp_p50_swe_mm": round(apcp_24, 3),
                "nwp_p90_swe_mm": round(apcp_24 + 0.9 * spread_mm, 3),
                "nwp_model_spread_mm": round(spread_mm, 3),
                "temp_c": round(temp_c, 2),
                "rh_pct": round(rh_pct, 1),
                "temp_700mb_c": round(temp_700, 2),
                "temp_500mb_c": round(temp_500, 2),
                "dgz_fraction": round(dgz_frac, 4),
                "ridge_wind_kph": round(ridge_wind_kph, 2),
                "wind_dir_deg": round(wind_dir_deg, 1),
                "windward_alignment": round(wind_align, 4),
                "lake_effect_signal": round(lake_sig, 4),
                "upwind_lift_15km_m": round(upwind_lift_15km_m, 1),
                "barrier_shadow_45km_m": round(barrier_shadow_45km_m, 1),
                "ivt_proxy": round(ivt_proxy, 3),
                "lapse_rate_c_per_km": round(lapse_rate_c_per_km, 3),
                "obs_swe_mm": round(delta_swe_mm, 2),
                "obs_slr": round(obs_slr, 2),
                "obs_snow_cm": round(delta_snow_cm, 2),
                "hrrr_asnow_cm": round(asnow_24_cm, 2),
                "hrrr_kuchera_cm": round((apcp_24 * kuchera) / 10.0, 2),
                "hrrr_10to1_cm": round(apcp_24, 2),
            }
        )
    return rows


def _save_checkpoint(
    rows: list[dict[str, Any]], existing_df: pd.DataFrame | None, path: Path
) -> None:
    new_df = pd.DataFrame(rows) if rows else pd.DataFrame()
    if existing_df is not None and not existing_df.empty and not new_df.empty:
        combined = pd.concat([existing_df, new_df], ignore_index=True)
    elif existing_df is not None and not existing_df.empty:
        combined = existing_df
    else:
        combined = new_df
    if combined.empty:
        return
    tmp_path = path.with_suffix(".parquet.tmp")
    combined.to_parquet(tmp_path, index=False)
    tmp_path.replace(path)


def _build_hrrr_dataset(
    stations: list[HistoricalStation],
    snotel_payload: list[dict[str, Any]],
    start_season: int,
    end_season: int,
    out_dir: Path,
    workers: int = 8,
) -> pd.DataFrame:
    checkpoint_path = out_dir / "checkpoint.parquet"
    existing_df: pd.DataFrame | None = None
    done_dates: set[str] = set()
    if checkpoint_path.exists():
        existing_df = pd.read_parquet(checkpoint_path)
        if not existing_df.empty and "date" in existing_df.columns:
            done_dates = set(existing_df["date"].astype(str).unique())
        print(
            f"Resuming from checkpoint {checkpoint_path}: {len(existing_df)} rows, "
            f"{len(done_dates)} dates already fetched",
            flush=True,
        )

    fs = s3fs.S3FileSystem(anon=True)
    grid = zarr.open(
        s3fs.S3Map("hrrrzarr/grid/HRRR_chunk_index.zarr", s3=fs, check=False), mode="r"
    )
    gx, gy = grid["x"][:], grid["y"][:]
    tf = Transformer.from_crs("EPSG:4326", HRRR_CRS, always_xy=True)

    iy_list: list[int] = []
    ix_list: list[int] = []
    for st in stations:
        px, py = tf.transform(st.longitude, st.latitude)
        ix_list.append(int(np.argmin(np.abs(gx - px))))
        iy_list.append(int(np.argmin(np.abs(gy - py))))

    hgt_arr = zarr.open(
        s3fs.S3Map(
            "hrrrzarr/sfc/20250115/20250115_00z_fcst.zarr/surface/HGT/surface",
            s3=fs,
            check=False,
        ),
        mode="r",
    )["HGT"]
    hgt_grid = np.asarray(hgt_arr[0, :, :], dtype=np.float32)
    hrrr_elevs = [float(hgt_grid[iy_list[i], ix_list[i]]) for i in range(len(stations))]

    snotel_by_id = {str(item.get("stationTriplet")): item for item in snotel_payload}
    events_by_day: dict[date, list[tuple[int, float, float, float, float | None]]] = {}
    for s_idx, st in enumerate(stations):
        raw = snotel_by_id.get(st.station_id)
        if not raw:
            continue
        parsed = _parse_snotel_daily_series(raw)
        wteq, snwd, tobs = parsed["WTEQ"], parsed["SNWD"], parsed["TOBS"]
        for d in sorted(wteq.keys()):
            season = cool_season_for_date(d)
            if season is None or not (start_season <= season <= end_season):
                continue
            if d.isoformat() in done_dates:
                continue
            prev_d = d - timedelta(days=1)
            if prev_d not in wteq or prev_d not in snwd or d not in snwd:
                continue
            dswe = float(wteq[d] - wteq[prev_d])
            dsnw = float(snwd[d] - snwd[prev_d])
            if dswe < MIN_DELTA_SWE_MM or dsnw < MIN_DELTA_SNOW_CM:
                continue
            slr = (dsnw * 10.0) / dswe
            if not (MIN_SLR <= slr <= MAX_SLR):
                continue
            events_by_day.setdefault(d, []).append((s_idx, dswe, dsnw, slr, tobs.get(d)))

    days = sorted(events_by_day.keys())
    if not days and existing_df is not None:
        return existing_df.sort_values(["date", "station_id"], kind="mergesort").reset_index(
            drop=True
        )

    print(f"Fetching 3km HRRR 00z forecasts for {len(days)} remaining storm days...", flush=True)
    all_rows: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {
            pool.submit(
                _read_hrrr_day,
                d,
                events_by_day[d],
                stations,
                iy_list,
                ix_list,
                hrrr_elevs,
                hgt_grid,
            ): d
            for d in days
        }
        for i, fut in enumerate(as_completed(futs), start=1):
            all_rows.extend(fut.result())
            if i % 100 == 0:
                _save_checkpoint(all_rows, existing_df, checkpoint_path)
                total_rows = len(all_rows) + (len(existing_df) if existing_df is not None else 0)
                print(
                    f"  HRRR Zarr checkpoint: {i}/{len(days)} days -> {total_rows} rows",
                    flush=True,
                )
            elif i % 50 == 0 or i == len(days):
                total_rows = len(all_rows) + (len(existing_df) if existing_df is not None else 0)
                print(
                    f"  HRRR Zarr progress: {i}/{len(days)} days -> {total_rows} rows",
                    flush=True,
                )

    _save_checkpoint(_sorted_rows(all_rows), existing_df, checkpoint_path)
    if checkpoint_path.exists():
        # Checkpoints append in arrival order; re-sort so resumed and one-shot fetches agree.
        return (
            pd.read_parquet(checkpoint_path)
            .sort_values(["date", "station_id"], kind="mergesort")
            .reset_index(drop=True)
        )
    return pd.DataFrame(_sorted_rows(all_rows))


def _df_to_features(df: pd.DataFrame) -> list[JointQuantileFeatures]:
    cols = [
        "nwp_p10_swe_mm",
        "nwp_p50_swe_mm",
        "nwp_p90_swe_mm",
        "nwp_model_spread_mm",
        "temp_c",
        "temp_700mb_c",
        "dgz_fraction",
        "ridge_wind_kph",
        "windward_alignment",
        "elevation_anomaly_m",
        "slope_deg",
        "aspect_deg",
        "lake_effect_signal",
    ]
    return [JointQuantileFeatures(*row) for row in df[cols].itertuples(index=False, name=None)]


def _extract_18_features(df: pd.DataFrame, feats_14: list[JointQuantileFeatures]) -> np.ndarray:
    x14 = np.vstack([extract_swe_feature_vector(f) for f in feats_14])
    extra = df[list(PHYSICS_EXTRA_COLS)].to_numpy(dtype=np.float64)
    return np.hstack([x14, extra])


def _extract_18_slr_features(
    df: pd.DataFrame, feats_14: list[JointQuantileFeatures], swe_preds: np.ndarray
) -> np.ndarray:
    x_slr = np.vstack(
        [
            extract_slr_feature_vector(f, float(max(0.0, swe_preds[i])))
            for i, f in enumerate(feats_14)
        ]
    )
    extra = df[list(PHYSICS_EXTRA_COLS)].to_numpy(dtype=np.float64)
    return np.hstack([x_slr, extra])


def _baseline_records(df: pd.DataFrame, col: str, spread: float = 0.25) -> list[dict[str, float]]:
    obs = df["obs_snow_cm"].to_numpy()
    vals = df[col].to_numpy()
    return [
        {
            "observed_snow_cm": float(obs[i]),
            "snow_p10_cm": float(max(0.0, vals[i] * (1.0 - spread))),
            "snow_p50_cm": float(max(0.0, vals[i])),
            "snow_p90_cm": float(max(0.0, vals[i] * (1.0 + spread))),
        }
        for i in range(len(df))
    ]


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Phase 3a: 200-station 5-winter 3km HRRR Zarr + terrain/IVT physics trainer."
    )
    parser.add_argument("--start-season", type=int, default=2021)
    parser.add_argument("--end-season", type=int, default=2025)
    parser.add_argument("--max-stations", type=int, default=200)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--parquet", type=Path, default=None)
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--out-dir", type=Path, default=Path("artifacts"))
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    if args.parquet is not None:
        df = pd.read_parquet(args.parquet)
    else:
        stations, snotel_payload = asyncio.run(
            _fetch_snotel(args.start_season, args.end_season, args.max_stations)
        )
        df = _build_hrrr_dataset(
            stations,
            snotel_payload,
            args.start_season,
            args.end_season,
            out_dir=args.out_dir,
            workers=args.workers,
        )
    if df.empty:
        raise RuntimeError("No joined SNOTEL + HRRR 3km rows produced")

    dataset_id = "snotel_hrrr_3km_v2"
    parquet_path = args.out_dir / f"{dataset_id}.parquet"
    df.to_parquet(parquet_path, index=False)
    ds_sha = sha256_file(parquet_path)

    manifest = DatasetManifest(
        dataset_id=dataset_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source="usda-nrcs-snotel+noaa-hrrr-3km-00z-fcst-zarr",
        seasons=sorted(int(s) for s in df["season"].unique()),
        states=sorted(str(s) for s in df["state"].unique()),
        station_count=int(df["station_id"].nunique()),
        row_count=int(len(df)),
        r2_key=f"datasets/{dataset_id}.parquet",
        size_bytes=int(parquet_path.stat().st_size),
        sha256=ds_sha,
        columns=list(df.columns),
    )
    save_dataset_manifest(manifest, args.out_dir)
    if args.fetch_only:
        print(
            f"Saved {parquet_path} ({len(df)} rows, {manifest.station_count} stations, "
            f"seasons={manifest.seasons})",
            flush=True,
        )
        return

    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from catboost import CatBoostRegressor

    train_df = df[df["season"] <= 2023].copy()
    val_df = df[df["season"] == 2024].copy()
    holdout_df = df[df["season"] == 2025].copy()
    if train_df.empty or val_df.empty or holdout_df.empty:
        raise RuntimeError(
            f"Incomplete split: train={len(train_df)}, val={len(val_df)}, holdout={len(holdout_df)}"
        )

    train_feats = _df_to_features(train_df)
    val_feats = _df_to_features(val_df)
    holdout_feats = _df_to_features(holdout_df)

    # 1. EdgeModelV3 (LGBM + Conformal)
    edge_v3 = EdgeModelV3().fit(
        train_feats,
        train_df["obs_swe_mm"].to_numpy(),
        train_df["obs_slr"].to_numpy(),
        n_estimators=28,
        max_depth=3,
        num_leaves=6,
    )
    val_preds = [predict_joint_quantile_snow(f, weights=edge_v3) for f in val_feats]
    conformal_q = fit_conformal_quantile_offset(
        val_df["obs_snow_cm"].to_numpy(),
        [p["snow_p10_cm"] for p in val_preds],
        [p["snow_p90_cm"] for p in val_preds],
        target_coverage=0.80,
    )
    obs_holdout = holdout_df["obs_snow_cm"].to_numpy()
    edge_records = []
    for i, f in enumerate(holdout_feats):
        p = predict_joint_quantile_snow(f, weights=edge_v3)
        p10, p50, p90 = apply_conformal_quantile_calibration(
            p["snow_p10_cm"], p["snow_p50_cm"], p["snow_p90_cm"], conformal_q
        )
        edge_records.append(
            {
                "observed_snow_cm": float(obs_holdout[i]),
                "snow_p10_cm": p10,
                "snow_p50_cm": p50,
                "snow_p90_cm": p90,
            }
        )

    # 2. Production 14-feature PyTorch Quantile MLP (CUDA) -> exported to edge_model_v3.json
    X_tr = np.vstack([extract_swe_feature_vector(f) for f in train_feats])
    X_va = np.vstack([extract_swe_feature_vector(f) for f in val_feats])
    X_te = np.vstack([extract_swe_feature_vector(f) for f in holdout_feats])

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"

    def _train_quantile_mlp(
        x_tr: np.ndarray,
        y_tr: np.ndarray,
        x_va: np.ndarray,
        y_va: np.ndarray,
        x_te: np.ndarray,
        residual: bool = False,
        epochs: int = 450,
    ) -> tuple[nn.Module, np.ndarray, np.ndarray, float, np.ndarray, np.ndarray]:
        torch.manual_seed(42)
        mean_x = x_tr.mean(axis=0, keepdims=True)
        std_x = np.maximum(x_tr.std(axis=0, keepdims=True), 1e-6)
        x_tr_t = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=device)
        y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=device)
        x_va_t = torch.tensor((x_va - mean_x) / std_x, dtype=torch.float32, device=device)
        y_va_t = torch.tensor(y_va, dtype=torch.float32, device=device)
        x_te_t = torch.tensor((x_te - mean_x) / std_x, dtype=torch.float32, device=device)

        if residual:

            class _ResQuantileMLP(nn.Module):
                def __init__(self, in_dim: int) -> None:
                    super().__init__()
                    self.in_proj = nn.Sequential(
                        nn.Linear(in_dim, 96), nn.LayerNorm(96), nn.GELU()
                    )
                    self.res = nn.Sequential(
                        nn.Linear(96, 96), nn.LayerNorm(96), nn.GELU()
                    )
                    self.head = nn.Sequential(
                        nn.Linear(96, 48), nn.LayerNorm(48), nn.GELU(), nn.Linear(48, 3)
                    )

                def forward(self, x: torch.Tensor) -> torch.Tensor:
                    h = self.in_proj(x)
                    h = h + self.res(h)
                    return self.head(h)

            model: nn.Module = _ResQuantileMLP(x_tr.shape[1]).to(device)
        else:
            model = nn.Sequential(
                nn.Linear(x_tr.shape[1], 64),
                nn.LayerNorm(64),
                nn.GELU(),
                nn.Linear(64, 32),
                nn.LayerNorm(32),
                nn.GELU(),
                nn.Linear(32, 3),
            ).to(device)

        opt = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
        alphas = torch.tensor([0.1, 0.5, 0.9], dtype=torch.float32, device=device)
        best_val, best_state = float("inf"), copy.deepcopy(model.state_dict())

        for _ in range(epochs):
            model.train()
            opt.zero_grad()
            r = model(x_tr_t)
            q10 = F.softplus(r[:, 0])
            q50 = q10 + F.softplus(r[:, 1])
            q90 = q50 + F.softplus(r[:, 2])
            err = y_tr_t.unsqueeze(1) - torch.stack([q10, q50, q90], dim=1)
            loss = torch.maximum(alphas * err, (alphas - 1.0) * err).mean()
            loss.backward()
            opt.step()
            sched.step()

            model.eval()
            with torch.no_grad():
                rv = model(x_va_t)
                vq10 = F.softplus(rv[:, 0])
                vq50 = vq10 + F.softplus(rv[:, 1])
                vq90 = vq50 + F.softplus(rv[:, 2])
                verr = y_va_t.unsqueeze(1) - torch.stack([vq10, vq50, vq90], dim=1)
                vl = float(torch.maximum(alphas * verr, (alphas - 1.0) * verr).mean().item())
                if vl < best_val:
                    best_val, best_state = vl, copy.deepcopy(model.state_dict())

        model.load_state_dict(best_state)
        model.eval()
        with torch.no_grad():
            rv = model(x_va_t)
            vq10 = F.softplus(rv[:, 0])
            vq50 = vq10 + F.softplus(rv[:, 1])
            vq90 = vq50 + F.softplus(rv[:, 2])
            va_np = torch.stack([vq10, vq50, vq90], dim=1).cpu().numpy()

            rt = model(x_te_t)
            mq10 = F.softplus(rt[:, 0])
            mq50 = mq10 + F.softplus(rt[:, 1])
            mq90 = mq50 + F.softplus(rt[:, 2])
            te_np = torch.stack([mq10, mq50, mq90], dim=1).cpu().numpy()

        q_off = fit_conformal_quantile_offset(y_va, va_np[:, 0], va_np[:, 2], target_coverage=0.80)
        return model, mean_x, std_x, q_off, va_np, te_np

    mlp, mean_x, std_x, mlp_q, _, mlp_np = _train_quantile_mlp(
        X_tr,
        train_df["obs_snow_cm"].to_numpy(),
        X_va,
        val_df["obs_snow_cm"].to_numpy(),
        X_te,
        residual=False,
        epochs=450,
    )
    mlp_records = [
        {
            "observed_snow_cm": float(obs_holdout[i]),
            "snow_p10_cm": mp10,
            "snow_p50_cm": mp50,
            "snow_p90_cm": mp90,
        }
        for i in range(len(holdout_df))
        for mp10, mp50, mp90 in [
            apply_conformal_quantile_calibration(
                float(mlp_np[i, 0]), float(mlp_np[i, 1]), float(mlp_np[i, 2]), mlp_q
            )
        ]
    ]

    # 3. Ablation: 18-feature Physics Residual Quantile MLP (CUDA)
    X_tr_18 = _extract_18_features(train_df, train_feats)
    X_va_18 = _extract_18_features(val_df, val_feats)
    X_te_18 = _extract_18_features(holdout_df, holdout_feats)
    _, _, _, phys_q, _, phys_np = _train_quantile_mlp(
        X_tr_18,
        train_df["obs_snow_cm"].to_numpy(),
        X_va_18,
        val_df["obs_snow_cm"].to_numpy(),
        X_te_18,
        residual=True,
        epochs=450,
    )
    phys_records = [
        {
            "observed_snow_cm": float(obs_holdout[i]),
            "snow_p10_cm": mp10,
            "snow_p50_cm": mp50,
            "snow_p90_cm": mp90,
        }
        for i in range(len(holdout_df))
        for mp10, mp50, mp90 in [
            apply_conformal_quantile_calibration(
                float(phys_np[i, 0]), float(phys_np[i, 1]), float(phys_np[i, 2]), phys_q
            )
        ]
    ]

    # 4. Ablation: CatBoost MultiQuantile (18-feature)
    cb_swe = CatBoostRegressor(
        loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
        iterations=800,
        depth=6,
        learning_rate=0.05,
        task_type="CPU",
        thread_count=-1,
        verbose=0,
        random_seed=42,
    ).fit(
        X_tr_18,
        train_df["obs_swe_mm"].to_numpy(),
        eval_set=(X_va_18, val_df["obs_swe_mm"].to_numpy()),
    )
    cb_swe_tr = np.maximum(0.0, cb_swe.predict(X_tr_18)[:, 1])
    cb_swe_va = np.maximum(0.0, cb_swe.predict(X_va_18)[:, 1])
    cb_swe_te = cb_swe.predict(X_te_18)

    X_tr_slr = _extract_18_slr_features(train_df, train_feats, cb_swe_tr)
    X_va_slr = _extract_18_slr_features(val_df, val_feats, cb_swe_va)
    X_te_slr = _extract_18_slr_features(holdout_df, holdout_feats, cb_swe_te[:, 1])
    cb_slr = CatBoostRegressor(
        loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
        iterations=800,
        depth=6,
        learning_rate=0.05,
        task_type="CPU",
        thread_count=-1,
        verbose=0,
        random_seed=42,
    ).fit(
        X_tr_slr,
        train_df["obs_slr"].to_numpy(),
        eval_set=(X_va_slr, val_df["obs_slr"].to_numpy()),
    )
    cb_slr_te = np.clip(cb_slr.predict(X_te_slr), 1.0, 26.0)
    cb_records = [
        {
            "observed_snow_cm": float(obs_holdout[i]),
            "snow_p10_cm": s10,
            "snow_p50_cm": s50,
            "snow_p90_cm": s90,
        }
        for i in range(len(holdout_df))
        for s10, s50, s90 in [
            sorted(
                (
                    max(0.0, float(cb_swe_te[i, 0]) * float(cb_slr_te[i, 0]) / 10.0),
                    max(0.0, float(cb_swe_te[i, 1]) * float(cb_slr_te[i, 1]) / 10.0),
                    max(0.0, float(cb_swe_te[i, 2]) * float(cb_slr_te[i, 2]) / 10.0),
                )
            )
        ]
    ]

    edge_v3.mlp = {
        "inputMean": [round(float(v), 4) for v in mean_x[0]],
        "inputStd": [round(max(1e-3, float(v)), 4) for v in std_x[0]],
        "conformalOffsetCm": round(float(mlp_q), 4),
        "layers": [
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[0].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[0].bias.detach().cpu().numpy()],
                "lnWeight": [round(float(w), 4) for w in mlp[1].weight.detach().cpu().numpy()],
                "lnBias": [round(float(b), 4) for b in mlp[1].bias.detach().cpu().numpy()],
            },
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[3].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[3].bias.detach().cpu().numpy()],
                "lnWeight": [round(float(w), 4) for w in mlp[4].weight.detach().cpu().numpy()],
                "lnBias": [round(float(b), 4) for b in mlp[4].bias.detach().cpu().numpy()],
            },
            {
                "weight": [
                    [round(float(w), 4) for w in row]
                    for row in mlp[6].weight.detach().cpu().numpy()
                ],
                "bias": [round(float(b), 4) for b in mlp[6].bias.detach().cpu().numpy()],
            },
        ],
    }

    phys_mlp_key = f"Cirque Physics-18 PyTorch Residual Quantile MLP ({device.type.upper()})"
    models_bench = {
        f"Cirque PyTorch Quantile MLP ({device.type.upper()})": evaluate_probabilistic_skill(
            mlp_records
        ),
        phys_mlp_key: evaluate_probabilistic_skill(phys_records),
        "Cirque CatBoost MultiQuantile (18-feature)": evaluate_probabilistic_skill(cb_records),
        "Cirque EdgeModelV3 (LGBM+Conformal)": evaluate_probabilistic_skill(edge_records),
        "NOAA HRRR 3km ASNOW (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_asnow_cm")
        ),
        "NOAA HRRR 3km + Kuchera (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_kuchera_cm")
        ),
        "NOAA HRRR 3km 10:1 (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "hrrr_10to1_cm")
        ),
    }

    # 8-state Leave-Region-Out
    lro_metrics: dict[str, dict[str, float]] = {}
    for state in TARGET_STATES:
        tr_sub, te_sub = df[df["state"] != state], df[df["state"] == state]
        if len(tr_sub) < 100 or len(te_sub) < 40:
            continue
        m_sub = EdgeModelV3().fit(
            _df_to_features(tr_sub),
            tr_sub["obs_swe_mm"].to_numpy(),
            tr_sub["obs_slr"].to_numpy(),
            n_estimators=28,
            max_depth=3,
            num_leaves=6,
        )
        te_obs = te_sub["obs_snow_cm"].to_numpy()
        te_recs = [
            {
                "observed_snow_cm": float(te_obs[i]),
                "snow_p10_cm": p["snow_p10_cm"],
                "snow_p50_cm": p["snow_p50_cm"],
                "snow_p90_cm": p["snow_p90_cm"],
            }
            for i, p in enumerate(
                predict_joint_quantile_snow(f, weights=m_sub) for f in _df_to_features(te_sub)
            )
        ]
        lro_metrics[state] = evaluate_probabilistic_skill(te_recs)

    edge_v3.metadata.update(
        {
            "trainingDataSource": manifest.source,
            "datasetId": manifest.dataset_id,
            "datasetSha256": ds_sha,
            "hardware": gpu_name,
            "states": manifest.states,
            "stationCount": manifest.station_count,
            "rowCount": manifest.row_count,
            "conformalOffsetCm": round(float(conformal_q), 4),
            "holdoutBenchmark": models_bench["Cirque EdgeModelV3 (LGBM+Conformal)"],
        }
    )

    weights_path = export_edge_model_v3(args.out_dir / "edge_model_v3.json", edge_v3)
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-hrrr3km-p3a"
    try:
        git_sha = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"], text=True
        ).strip()
    except Exception:
        git_sha = "unknown"

    run = ExperimentRun(
        run_id=run_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        git_sha=git_sha,
        hardware=gpu_name,
        dataset_id=manifest.dataset_id,
        dataset_sha256=ds_sha,
        split={"train": len(train_df), "val": len(val_df), "holdout": len(holdout_df)},
        hyperparameters={
            "n_estimators": 28,
            "max_depth": 3,
            "mlp_epochs": 450,
            "physics_features": list(PHYSICS_EXTRA_COLS),
        },
        models=models_bench,
        leave_region_out=lro_metrics,
        artifact_r2_key="models/edge_model_v3.json",
        artifact_size_bytes=int(weights_path.stat().st_size),
        artifact_sha256=sha256_file(weights_path),
    )
    save_experiment_run(run, args.out_dir)
    (args.out_dir / "run_record.json").write_text(
        (args.out_dir / f"{run_id}.json").read_text(encoding="utf-8"), encoding="utf-8"
    )

    print(
        f"\n=== 2024-25 3km NOAA HRRR Operational Holdout ({manifest.station_count} stations, "
        f"{manifest.states}, {manifest.row_count} storms, {len(holdout_df)} holdout) ==="
    )
    for name, m in sorted(models_bench.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(
            f"  {name:55s} | MAE={m['mae_cm']:.2f}cm | RMSE={m['rmse_cm']:.2f}cm "
            f'| CRPS={m["crps_cm"]:.2f}cm | Brier12"={m["brier_12in"]:.4f} '
            f"| Cov80%={m['coverage_80pct']:.3f}"
        )
    print("\n8-State Leave-Region-Out (EdgeModelV3):")
    for st, lm in lro_metrics.items():
        print(
            f"  {st}: MAE={lm['mae_cm']:.2f}cm | CRPS={lm['crps_cm']:.2f}cm | "
            f"Bias={lm['bias_cm']:+.2f}cm | Cov80%={lm['coverage_80pct']:.3f}"
        )
    print(
        f"\nExported {weights_path} ({weights_path.stat().st_size / 1024:.2f} KB) | Run: {run_id}"
    )


if __name__ == "__main__":
    main()
