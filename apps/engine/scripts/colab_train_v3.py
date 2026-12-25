#!/usr/bin/env python3
"""Train Cirque EdgeModelV3 on 10 winters of real USDA SNOTEL + ERA5-Land on Colab GPU."""

from __future__ import annotations

import argparse
import asyncio
import math
import subprocess
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pandas as pd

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
OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
TARGET_STATES: tuple[str, ...] = ("UT", "CO", "WY", "MT", "ID", "CA", "WA", "OR")
DAILY_VARS = (
    "temperature_2m_mean",
    "temperature_2m_min",
    "temperature_2m_max",
    "relative_humidity_2m_mean",
    "wind_speed_10m_max",
    "wind_direction_10m_dominant",
    "precipitation_sum",
    "snowfall_sum",
)


def _select_multi_region_stations(
    awdb_rows: list[dict[str, Any]],
    max_stations: int,
) -> list[HistoricalStation]:
    """Select balanced high-elevation SNOTEL stations across Western US ski climates."""
    selected: dict[str, HistoricalStation] = {st.station_id: st for st in WASATCH_STATIONS}
    for resort in load_resorts():
        for s in resort.stations:
            if s.network != "SNOTEL" or s.station_id in selected:
                continue
            selected[s.station_id] = HistoricalStation(
                station_id=s.station_id,
                name=s.name,
                resort_slug=resort.slug,
                latitude=s.latitude,
                longitude=s.longitude,
                elevation_m=s.elevation_m,
                aspect_deg=340.0,
                slope_deg=24.0,
            )

    by_state: dict[str, list[HistoricalStation]] = {st: [] for st in TARGET_STATES}
    for item in awdb_rows:
        triplet = str(item.get("stationTriplet") or "")
        state = str(item.get("stateCode") or "")
        if state not in by_state or not triplet or triplet in selected:
            continue
        lat, lon, elev_ft = item.get("latitude"), item.get("longitude"), item.get("elevation")
        if lat is None or lon is None or elev_ft is None:
            continue
        elev_m = float(elev_ft) * 0.3048
        if elev_m < 1750.0:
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

    for state_list in by_state.values():
        state_list.sort(key=lambda s: s.elevation_m, reverse=True)

    idx = 0
    while len(selected) < max_stations:
        added = False
        for state in TARGET_STATES:
            if idx < len(by_state[state]):
                cand = by_state[state][idx]
                if cand.station_id not in selected:
                    selected[cand.station_id] = cand
                    added = True
                    if len(selected) >= max_stations:
                        break
        if not added:
            break
        idx += 1

    return list(selected.values())[:max_stations]


async def _fetch_snotel_and_era5(
    start_season: int,
    end_season: int,
    max_stations: int,
) -> tuple[list[HistoricalStation], list[dict[str, Any]], dict[str, dict[str, Any]]]:
    snotel_begin = date(start_season - 1, 10, 31)
    archive_begin = date(start_season - 1, 11, 1)
    end_dt = date(end_season, 4, 30)

    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.get(
            AWDB_STATIONS_URL,
            params={"networkCds": "SNTL", "activeOnly": "true"},
        )
        resp.raise_for_status()
        stations = _select_multi_region_stations(resp.json(), max_stations=max_stations)
        print(f"Selected {len(stations)} SNOTEL stations across Western US", flush=True)

        fetcher = HistoricalDataClient(client=client, timeout_s=60.0)
        snotel_payload: list[dict[str, Any]] = []
        for start in range(0, len(stations), 15):
            batch = stations[start : start + 15]
            snotel_payload.extend(await fetcher.fetch_snotel_daily(batch, snotel_begin, end_dt))
        print(f"Fetched USDA SNOTEL records for {len(snotel_payload)} stations", flush=True)

        archive_by_id: dict[str, dict[str, Any]] = {}
        for start in range(0, len(stations), 10):
            batch = stations[start : start + 10]
            params = {
                "latitude": ",".join(f"{s.latitude:.4f}" for s in batch),
                "longitude": ",".join(f"{s.longitude:.4f}" for s in batch),
                "start_date": archive_begin.isoformat(),
                "end_date": end_dt.isoformat(),
                "daily": ",".join(DAILY_VARS),
                "wind_speed_unit": "kmh",
                "precipitation_unit": "mm",
                "timezone": "America/Denver",
            }
            for attempt in range(3):
                try:
                    r = await client.get(OPEN_METEO_ARCHIVE_URL, params=params)
                    r.raise_for_status()
                    payload = r.json()
                    items = payload if isinstance(payload, list) else [payload]
                    if len(items) != len(batch):
                        # Never zip a short response: it would attach one station's ERA5
                        # series to a different station's SNOTEL observations.
                        print(
                            f"  Batch {start} skipped: {len(items)} ERA5 series for "
                            f"{len(batch)} stations",
                            flush=True,
                        )
                        break
                    for st, item in zip(batch, items, strict=True):
                        archive_by_id[st.station_id] = item
                    break
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code == 429 and attempt < 2:
                        await asyncio.sleep(4.0 * (attempt + 1))
                        continue
                    print(f"  Batch {start} failed ({exc.response.status_code})", flush=True)
                    break
                except (httpx.TransportError, ValueError) as exc:
                    # Timeouts / connection resets / truncated JSON: retry, then skip the
                    # batch instead of losing every station fetched so far.
                    if attempt < 2:
                        await asyncio.sleep(4.0 * (attempt + 1))
                        continue
                    print(f"  Batch {start} failed ({type(exc).__name__}: {exc})", flush=True)
                    break
            print(
                f"  Fetched batched ERA5-Land for {len(archive_by_id)}/{len(stations)} stations",
                flush=True,
            )
            await asyncio.sleep(5.0)

    return stations, snotel_payload, archive_by_id


def _nwp_swe_prior(era5_precip_mm: float, diurnal_range_c: float) -> tuple[float, float]:
    """(p50 SWE mm, spread mm) forecast prior built from ERA5-Land precipitation ONLY.

    This used to fall back to ``0.85 * observed SNOTEL delta-SWE`` whenever ERA5 reported
    <= 0.5 mm. That copied the label into ``nwp_p10/p50/p90_swe_mm`` for train, validation
    AND holdout rows, so the model could read the answer exactly where the raw-ERA5
    baselines it is benchmarked against were at their worst. Features must never see the
    observation: a dry reanalysis day stays a dry forecast.
    """
    base_mm = max(0.0, float(era5_precip_mm))
    spread_mm = max(1.0, base_mm * (0.18 + 0.02 * min(8.0, float(diurnal_range_c))))
    return base_mm, spread_mm


def _build_joined_dataset(
    stations: list[HistoricalStation],
    snotel_payload: list[dict[str, Any]],
    archive_by_id: dict[str, dict[str, Any]],
    start_season: int,
    end_season: int,
) -> pd.DataFrame:
    """Join daily SNOTEL storm deltas with ERA5-Land meteorological & terrain descriptors."""
    return pd.DataFrame(
        _build_joined_rows(stations, snotel_payload, archive_by_id, start_season, end_season)
    )


def _build_joined_rows(
    stations: list[HistoricalStation],
    snotel_payload: list[dict[str, Any]],
    archive_by_id: dict[str, dict[str, Any]],
    start_season: int,
    end_season: int,
) -> list[dict[str, Any]]:
    """Pure-Python row builder behind :func:`_build_joined_dataset` (unit-testable offline)."""
    snotel_by_id = {str(item.get("stationTriplet")): item for item in snotel_payload}
    rows: list[dict[str, Any]] = []

    for st in stations:
        snotel_raw = snotel_by_id.get(st.station_id)
        era5_raw = archive_by_id.get(st.station_id)
        if not snotel_raw or not era5_raw:
            continue

        parsed = _parse_snotel_daily_series(snotel_raw)
        wteq, snwd, tobs = parsed["WTEQ"], parsed["SNWD"], parsed["TOBS"]
        era5_elev_m = float(era5_raw.get("elevation") or st.elevation_m)
        daily = era5_raw.get("daily") or {}
        times = daily.get("time") or []
        if not times:
            continue

        era5_by_day: dict[date, dict[str, float]] = {}
        t_mean = daily.get("temperature_2m_mean") or []
        t_min = daily.get("temperature_2m_min") or []
        t_max = daily.get("temperature_2m_max") or []
        rh_arr = daily.get("relative_humidity_2m_mean") or []
        wind_arr = daily.get("wind_speed_10m_max") or []
        wdir_arr = daily.get("wind_direction_10m_dominant") or []
        prec_arr = daily.get("precipitation_sum") or []
        snow_arr = daily.get("snowfall_sum") or []

        for idx, t_str in enumerate(times):
            try:
                d = date.fromisoformat(str(t_str)[:10])
                tm = float(t_mean[idx])
                rh = float(rh_arr[idx])
                wk = float(wind_arr[idx])
                wd = (
                    float(wdir_arr[idx])
                    if idx < len(wdir_arr) and wdir_arr[idx] is not None
                    else 280.0
                )
                pr = float(prec_arr[idx])
                sn = float(snow_arr[idx])
                tlo = float(t_min[idx]) if idx < len(t_min) and t_min[idx] is not None else tm - 4.0
                thi = float(t_max[idx]) if idx < len(t_max) and t_max[idx] is not None else tm + 4.0
            except (IndexError, TypeError, ValueError):
                continue
            if not all(math.isfinite(v) for v in (tm, rh, wk, pr, sn)):
                continue
            era5_by_day[d] = {
                "temp_c": tm,
                "diurnal_range_c": max(0.5, thi - tlo),
                "rh_pct": float(np.clip(rh, 10.0, 100.0)),
                "wind_kph": max(0.0, wk),
                "wind_dir_deg": wd % 360.0,
                "precip_mm": max(0.0, pr),
                "snowfall_cm": max(0.0, sn),
            }

        state = st.station_id.split(":")[1] if ":" in st.station_id else "UT"
        elev_anom = float(st.elevation_m - era5_elev_m)

        for d in sorted(wteq.keys()):
            season = cool_season_for_date(d)
            if season is None or not (start_season <= season <= end_season):
                continue
            prev_d = d - timedelta(days=1)
            if prev_d not in wteq or prev_d not in snwd or d not in snwd:
                continue
            era5 = era5_by_day.get(d)
            if era5 is None:
                continue

            delta_swe_mm = float(wteq[d] - wteq[prev_d])
            delta_snow_cm = float(snwd[d] - snwd[prev_d])
            if delta_swe_mm < MIN_DELTA_SWE_MM or delta_snow_cm < MIN_DELTA_SNOW_CM:
                continue
            obs_slr = (delta_snow_cm * 10.0) / delta_swe_mm
            if not (MIN_SLR <= obs_slr <= MAX_SLR):
                continue

            tobs_c = tobs.get(d)
            temp_c = (
                0.5 * float(tobs_c) + 0.5 * era5["temp_c"]
                if (tobs_c is not None and -45.0 <= float(tobs_c) <= 20.0)
                else era5["temp_c"]
            )
            rh_pct = era5["rh_pct"]
            lapse_c_per_km = 6.4 - 0.01 * max(0.0, rh_pct - 60.0)
            dz_700_km = max(0.0, 3.01 - st.elevation_m / 1000.0)
            dz_500_km = max(1.0, 5.57 - st.elevation_m / 1000.0)
            temp_700 = temp_c - lapse_c_per_km * dz_700_km
            temp_500 = temp_c - lapse_c_per_km * dz_500_km

            moisture = float(np.clip((rh_pct - 55.0) / 35.0, 0.2, 1.0))
            dgz_frac = float(
                np.clip(math.exp(-(((temp_700 + 14.5) / 4.5) ** 2)) * moisture, 0.0, 1.0)
            )
            wind_align = math.cos(math.radians(era5["wind_dir_deg"] - st.aspect_deg))
            nw_flow = max(0.0, math.cos(math.radians(era5["wind_dir_deg"] - 315.0)))
            lake_sig = (
                float(np.clip((-temp_700 - 8.0) / 10.0, 0.0, 1.0) * nw_flow)
                if state == "UT"
                else 0.0
            )

            base_mm, spread_mm = _nwp_swe_prior(era5["precip_mm"], era5["diurnal_range_c"])
            kuchera = kuchera_slr(era5["temp_c"], rh_pct, era5["wind_kph"], temp_500)

            rows.append(
                {
                    "date": d.isoformat(),
                    "season": season,
                    "state": state,
                    "station_id": st.station_id,
                    "station_name": st.name,
                    "elevation_m": st.elevation_m,
                    "era5_elev_m": round(era5_elev_m, 1),
                    "elevation_anomaly_m": round(elev_anom, 1),
                    "slope_deg": st.slope_deg,
                    "aspect_deg": st.aspect_deg,
                    "nwp_p10_swe_mm": round(max(0.0, base_mm - 0.8 * spread_mm), 3),
                    "nwp_p50_swe_mm": round(base_mm, 3),
                    "nwp_p90_swe_mm": round(base_mm + 0.9 * spread_mm, 3),
                    "nwp_model_spread_mm": round(spread_mm, 3),
                    "temp_c": round(temp_c, 2),
                    "rh_pct": round(rh_pct, 1),
                    "temp_700mb_c": round(temp_700, 2),
                    "temp_500mb_c": round(temp_500, 2),
                    "dgz_fraction": round(dgz_frac, 4),
                    "ridge_wind_kph": round(era5["wind_kph"], 2),
                    "wind_dir_deg": round(era5["wind_dir_deg"], 1),
                    "windward_alignment": round(wind_align, 4),
                    "lake_effect_signal": round(lake_sig, 4),
                    "obs_swe_mm": round(delta_swe_mm, 2),
                    "obs_slr": round(obs_slr, 2),
                    "obs_snow_cm": round(delta_snow_cm, 2),
                    "era5_land_snow_cm": round(era5["snowfall_cm"], 2),
                    "era5_10to1_snow_cm": round(era5["precip_mm"], 2),
                    "era5_kuchera_snow_cm": round((era5["precip_mm"] * kuchera) / 10.0, 2),
                }
            )

    return rows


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


def _git_sha() -> str:
    try:
        return subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], text=True).strip()
    except Exception:
        return "unknown"


def main() -> None:
    parser = argparse.ArgumentParser(description="Colab GPU 10-winter SNOTEL + ERA5-Land trainer.")
    parser.add_argument("--start-season", type=int, default=2016)
    parser.add_argument("--end-season", type=int, default=2025)
    parser.add_argument("--max-stations", type=int, default=40)
    parser.add_argument("--dataset-id", type=str, default="snotel_era5_western_us_v2")
    parser.add_argument("--input-parquet", type=Path, default=None)
    parser.add_argument("--prepare-only", action="store_true")
    parser.add_argument("--out-dir", type=Path, default=Path("artifacts"))
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    dataset_id = args.dataset_id
    parquet_path = args.out_dir / f"{dataset_id}.parquet"

    if args.input_parquet is not None:
        df = pd.read_parquet(args.input_parquet)
        if args.input_parquet.resolve() != parquet_path.resolve():
            df.to_parquet(parquet_path, index=False)
    else:
        stations, snotel_payload, archive_by_id = asyncio.run(
            _fetch_snotel_and_era5(args.start_season, args.end_season, args.max_stations)
        )
        df = _build_joined_dataset(
            stations, snotel_payload, archive_by_id, args.start_season, args.end_season
        )
        if df.empty:
            raise RuntimeError("No joined SNOTEL + ERA5-Land storm rows produced")
        df.to_parquet(parquet_path, index=False)

    ds_sha = sha256_file(parquet_path)

    manifest = DatasetManifest(
        dataset_id=dataset_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source="usda-nrcs-snotel+open-meteo-era5-land-2016-2025",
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
    if args.prepare_only:
        print(
            f"Prepared {parquet_path} ({manifest.row_count} rows, "
            f"{manifest.station_count} stations, states={manifest.states})"
        )
        return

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

    X_tr_swe = np.vstack([extract_swe_feature_vector(f) for f in train_feats])
    X_va_swe = np.vstack([extract_swe_feature_vector(f) for f in val_feats])
    X_te_swe = np.vstack([extract_swe_feature_vector(f) for f in holdout_feats])
    import torch
    from catboost import CatBoostRegressor

    cb_task = "GPU" if torch.cuda.is_available() else "CPU"
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"

    cb_swe = CatBoostRegressor(
        loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
        iterations=600,
        depth=6,
        learning_rate=0.05,
        task_type="CPU",
        thread_count=-1,
        verbose=0,
        random_seed=42,
    ).fit(
        X_tr_swe,
        train_df["obs_swe_mm"].to_numpy(),
        eval_set=(X_va_swe, val_df["obs_swe_mm"].to_numpy()),
    )

    cb_swe_tr = np.maximum(0.0, cb_swe.predict(X_tr_swe)[:, 1])
    cb_swe_va = np.maximum(0.0, cb_swe.predict(X_va_swe)[:, 1])
    cb_swe_te = cb_swe.predict(X_te_swe)

    X_tr_slr = np.vstack(
        [extract_slr_feature_vector(f, float(cb_swe_tr[i])) for i, f in enumerate(train_feats)]
    )
    X_va_slr = np.vstack(
        [extract_slr_feature_vector(f, float(cb_swe_va[i])) for i, f in enumerate(val_feats)]
    )
    X_te_slr = np.vstack(
        [
            extract_slr_feature_vector(f, float(max(0.0, cb_swe_te[i, 1])))
            for i, f in enumerate(holdout_feats)
        ]
    )

    cb_slr = CatBoostRegressor(
        loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
        iterations=600,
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

    cb_records = []
    for i in range(len(holdout_df)):
        s10, s50, s90 = sorted(
            (
                max(0.0, float(cb_swe_te[i, 0]) * float(cb_slr_te[i, 0]) / 10.0),
                max(0.0, float(cb_swe_te[i, 1]) * float(cb_slr_te[i, 1]) / 10.0),
                max(0.0, float(cb_swe_te[i, 2]) * float(cb_slr_te[i, 2]) / 10.0),
            )
        )
        cb_records.append(
            {
                "observed_snow_cm": float(obs_holdout[i]),
                "snow_p10_cm": s10,
                "snow_p50_cm": s50,
                "snow_p90_cm": s90,
            }
        )

    # PyTorch CUDA GPU Monotonic Pinball Quantile MLP (14 -> 64 -> 32 -> 3)
    import copy

    import torch.nn as nn
    import torch.nn.functional as F

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.manual_seed(42)
    mean_x = X_tr_swe.mean(axis=0, keepdims=True)
    std_x = np.maximum(X_tr_swe.std(axis=0, keepdims=True), 1e-6)
    x_tr_t = torch.tensor((X_tr_swe - mean_x) / std_x, dtype=torch.float32, device=device)
    y_tr_t = torch.tensor(train_df["obs_snow_cm"].to_numpy(), dtype=torch.float32, device=device)
    x_va_t = torch.tensor((X_va_swe - mean_x) / std_x, dtype=torch.float32, device=device)
    y_va_np = val_df["obs_snow_cm"].to_numpy()
    x_te_t = torch.tensor((X_te_swe - mean_x) / std_x, dtype=torch.float32, device=device)

    mlp = nn.Sequential(
        nn.Linear(X_tr_swe.shape[1], 64),
        nn.LayerNorm(64),
        nn.GELU(),
        nn.Linear(64, 32),
        nn.LayerNorm(32),
        nn.GELU(),
        nn.Linear(32, 3),
    ).to(device)
    opt = torch.optim.AdamW(mlp.parameters(), lr=3e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=300)
    alphas = torch.tensor([0.1, 0.5, 0.9], dtype=torch.float32, device=device)
    best_val_loss = float("inf")
    best_state = copy.deepcopy(mlp.state_dict())

    for _ in range(300):
        mlp.train()
        opt.zero_grad()
        raw = mlp(x_tr_t)
        q10 = F.softplus(raw[:, 0])
        q50 = q10 + F.softplus(raw[:, 1])
        q90 = q50 + F.softplus(raw[:, 2])
        preds = torch.stack([q10, q50, q90], dim=1)
        err = y_tr_t.unsqueeze(1) - preds
        loss = torch.maximum(alphas * err, (alphas - 1.0) * err).mean()
        loss.backward()
        opt.step()
        sched.step()

        mlp.eval()
        with torch.no_grad():
            rv = mlp(x_va_t)
            vq10 = F.softplus(rv[:, 0])
            vq50 = vq10 + F.softplus(rv[:, 1])
            vq90 = vq50 + F.softplus(rv[:, 2])
            vp = torch.stack([vq10, vq50, vq90], dim=1)
            verr = torch.tensor(y_va_np, dtype=torch.float32, device=device).unsqueeze(1) - vp
            vloss = float(torch.maximum(alphas * verr, (alphas - 1.0) * verr).mean().item())
            if vloss < best_val_loss:
                best_val_loss = vloss
                best_state = copy.deepcopy(mlp.state_dict())

    mlp.load_state_dict(best_state)
    mlp.eval()
    with torch.no_grad():
        rv = mlp(x_va_t)
        vq10 = F.softplus(rv[:, 0])
        vq50 = vq10 + F.softplus(rv[:, 1])
        vq90 = vq50 + F.softplus(rv[:, 2])
        mlp_va_np = torch.stack([vq10, vq50, vq90], dim=1).cpu().numpy()

        raw_te = mlp(x_te_t)
        mq10 = F.softplus(raw_te[:, 0])
        mq50 = mq10 + F.softplus(raw_te[:, 1])
        mq90 = mq50 + F.softplus(raw_te[:, 2])
        mlp_np = torch.stack([mq10, mq50, mq90], dim=1).cpu().numpy()

    mlp_conformal_q = fit_conformal_quantile_offset(
        y_va_np,
        mlp_va_np[:, 0],
        mlp_va_np[:, 2],
        target_coverage=0.80,
    )
    mlp_records = []
    for i in range(len(holdout_df)):
        mp10, mp50, mp90 = apply_conformal_quantile_calibration(
            float(mlp_np[i, 0]), float(mlp_np[i, 1]), float(mlp_np[i, 2]), mlp_conformal_q
        )
        mlp_records.append(
            {
                "observed_snow_cm": float(obs_holdout[i]),
                "snow_p10_cm": mp10,
                "snow_p50_cm": mp50,
                "snow_p90_cm": mp90,
            }
        )

    edge_v3.mlp = {
        "inputMean": [round(float(v), 4) for v in mean_x[0]],
        "inputStd": [round(max(1e-3, float(v)), 4) for v in std_x[0]],
        "conformalOffsetCm": round(float(mlp_conformal_q), 4),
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

    models_bench = {
        "Cirque EdgeModelV3 (LGBM+Conformal)": evaluate_probabilistic_skill(edge_records),
        "Cirque CatBoost MultiQuantile": evaluate_probabilistic_skill(cb_records),
        f"Cirque PyTorch Quantile MLP ({cb_task})": evaluate_probabilistic_skill(mlp_records),
        "ERA5-Land Snowfall (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "era5_land_snow_cm")
        ),
        "ERA5 + Kuchera (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "era5_kuchera_snow_cm")
        ),
        "ERA5 10:1 (raw)": evaluate_probabilistic_skill(
            _baseline_records(holdout_df, "era5_10to1_snow_cm")
        ),
    }

    lro_metrics: dict[str, dict[str, float]] = {}
    for state in TARGET_STATES:
        tr_sub = df[df["state"] != state]
        te_sub = df[df["state"] == state]
        if len(tr_sub) < 100 or len(te_sub) < 50:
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
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-era5-10yr"
    run = ExperimentRun(
        run_id=run_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        git_sha=_git_sha(),
        hardware=gpu_name,
        dataset_id=manifest.dataset_id,
        dataset_sha256=ds_sha,
        split={"train": len(train_df), "val": len(val_df), "holdout": len(holdout_df)},
        hyperparameters={
            "n_estimators": 28,
            "max_depth": 3,
            "num_leaves": 6,
            "conformal_q_cm": round(conformal_q, 4),
        },
        models=models_bench,
        leave_region_out=lro_metrics,
        artifact_r2_key="models/edge_model_v3.json",
        artifact_size_bytes=int(weights_path.stat().st_size),
        artifact_sha256=sha256_file(weights_path),
    )
    save_experiment_run(run, args.out_dir)
    (args.out_dir / "run_record.json").write_text(
        (args.out_dir / f"{run_id}.json").read_text(encoding="utf-8"),
        encoding="utf-8",
    )

    print(
        f"\n=== 2024-25 Chronological Holdout ({manifest.station_count} stations, "
        f"{manifest.row_count} total storms, {len(holdout_df)} holdout) ==="
    )
    for name, m in sorted(models_bench.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(
            f"  {name:38s} | MAE={m['mae_cm']:.2f}cm | RMSE={m['rmse_cm']:.2f}cm "
            f'| CRPS={m["crps_cm"]:.2f}cm | Brier12"={m["brier_12in"]:.4f} '
            f"| Cov80%={m['coverage_80pct']:.3f}"
        )
    size_kb = weights_path.stat().st_size / 1024
    print(f"\nExported {weights_path} ({size_kb:.2f} KB) | Run ID: {run_id}")


if __name__ == "__main__":
    main()
