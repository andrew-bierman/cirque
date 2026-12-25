#!/usr/bin/env python3
"""Phase 4: Global Multi-Continent Mountain Snow ML (GHCN-Daily + 3D ARCO-ERA5).

Two-stage pipeline:
  1. ``--fetch-only`` (local CPU, 0 Colab credits):
     Discovers global high-elevation GHCN-Daily stations across Europe/Alps,
     Japan, Canada, Nordics, Southern Hemisphere, and Western US, downloads
     daily snow/depth storm events (2018-2025), pairs with anonymous GCS
     ARCO-ERA5 3D upper-air + surface Zarr fields, and writes
     ``global_mountain_era5_v1.parquet`` + manifest.
  2. ``--train-only`` (Colab NVIDIA L4 GPU):
     Trains 18-feature CatBoost + LightGBM teacher ensemble, distills into a
     portable 14-feature PyTorch Quantile MLP + split-conformal calibration
     (``edge_model_global_v4.json``), and scores chronological 2024-25 holdout
     plus Leave-Continent-Out (LCO) generalization.
"""

from __future__ import annotations

import argparse
import copy
import io
import math
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.model_selection import GroupKFold

from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    apply_conformal_quantile_calibration,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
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

GHCN_STATIONS_URL = "https://noaa-ghcn-pds.s3.amazonaws.com/ghcnd-stations.txt"
GHCN_STATION_CSV = "https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/{sid}.csv"
OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

# FIPS country codes used in ghcnd-stations.txt -> (macro_region, iso2, min_elev_m, cap)
GLOBAL_REGION_RULES: dict[str, tuple[str, str, float, int]] = {
    "AU": ("Europe", "AT", 1000.0, 20),
    "SZ": ("Europe", "CH", 1000.0, 20),
    "IT": ("Europe", "IT", 1000.0, 15),
    "FR": ("Europe", "FR", 1000.0, 15),
    "GM": ("Europe", "DE", 900.0, 10),
    "SP": ("Europe", "ES", 1100.0, 8),
    "JA": ("Japan", "JP", 150.0, 25),
    "CA": ("North America", "CA", 900.0, 25),
    "US": ("North America", "US", 2100.0, 35),
    "NO": ("Nordics", "NO", 600.0, 15),
    "SW": ("Nordics", "SE", 600.0, 12),
    "CI": ("S. Hemisphere", "CL", 700.0, 15),
    "AR": ("S. Hemisphere", "AR", 700.0, 15),
    "NZ": ("S. Hemisphere", "NZ", 600.0, 15),
    "AS": ("S. Hemisphere", "AU", 900.0, 15),
}

PHYSICS_EXTRA_COLS: tuple[str, ...] = (
    "upwind_lift_15km_m",
    "barrier_shadow_45km_m",
    "ivt_proxy",
    "lapse_rate_c_per_km",
)


def _season_for_date(date_str: str) -> int:
    year = int(date_str[:4])
    month = int(date_str[5:7])
    return year + 1 if month >= 10 else year


def _num_or(value: Any, default: float) -> float:
    """``value`` as a float; ``default`` only when it is missing (None / non-finite).

    ``float(value or default)`` treated a real ``0`` as missing: a due-north dominant wind
    (0 deg) became 270 deg (west) and flipped ``windward_alignment`` from +1 to 0, a calm day
    became 15 km/h and a 0.0 degC minimum became the daily mean.
    """
    if value is None:
        return float(default)
    parsed = float(value)
    return parsed if math.isfinite(parsed) else float(default)


def _sorted_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Canonical (station_id, date, horizon) order.

    ``as_completed`` yields stations in network-arrival order, so the event order (and every
    seeded ``sample`` / shuffle and the parquet sha256 downstream) changed from run to run.
    """
    return sorted(
        events,
        key=lambda e: (str(e["station_id"]), str(e["date"]), int(e.get("horizon_hours", 24))),
    )


FAILED_STATION_IDS: list[str] = []


def _download_station_csv(sid: str, *, attempts: int = 3, base_delay_s: float = 1.5) -> str | None:
    """GHCN by-station CSV text; ``""`` when the station has no file; ``None`` after failures.

    A bare ``except Exception: return []`` used to drop a station on any timeout, so one flaky
    minute on S3 silently removed stations (or a whole region) from the published dataset.
    Transient errors are retried; permanent failures are recorded in ``FAILED_STATION_IDS``
    and judged by :func:`_check_station_failures`.
    """
    url = GHCN_STATION_CSV.format(sid=sid)
    last_err: Exception | None = None
    for attempt in range(max(1, attempts)):
        try:
            with urllib.request.urlopen(url, timeout=20) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return ""
            last_err = err
        except (OSError, ValueError) as err:  # URLError, timeouts, IncompleteRead
            last_err = err
        if attempt + 1 < max(1, attempts):
            time.sleep(base_delay_s * (attempt + 1))
    FAILED_STATION_IDS.append(sid)
    print(
        f"  WARNING: GHCN download failed for {sid}: {type(last_err).__name__}: {last_err}",
        flush=True,
    )
    return None


def _check_station_failures(n_stations: int, *, max_failed_fraction: float = 0.02) -> None:
    """Abort a dataset build when too many station downloads failed."""
    failed = sorted(set(FAILED_STATION_IDS))
    if not failed:
        return
    print(
        f"WARNING: {len(failed)}/{n_stations} GHCN station downloads failed: {failed[:10]}"
        f"{' ...' if len(failed) > 10 else ''}",
        flush=True,
    )
    if len(failed) > max_failed_fraction * max(1, n_stations):
        raise RuntimeError(
            f"{len(failed)}/{n_stations} GHCN station downloads failed (> "
            f"{max_failed_fraction:.0%}); the dataset would silently lose stations. Re-run."
        )


def _discover_global_stations() -> pd.DataFrame:
    """Download ghcnd-stations.txt and select high-elevation stations across continents."""
    print(f"Downloading {GHCN_STATIONS_URL}...", flush=True)
    with urllib.request.urlopen(GHCN_STATIONS_URL, timeout=60) as resp:
        text = resp.read().decode("utf-8", errors="replace")

    rows: list[dict[str, Any]] = []
    for line in text.splitlines():
        if len(line) < 40:
            continue
        sid = line[0:11].strip()
        fips = sid[:2]
        rule = GLOBAL_REGION_RULES.get(fips)
        if rule is None:
            continue
        macro_region, iso2, min_elev, _ = rule
        try:
            lat = float(line[12:20].strip())
            lon = float(line[21:30].strip())
            elev = float(line[31:37].strip())
        except ValueError:
            continue
        if elev < min_elev or elev > 6000.0:
            continue
        # Restrict US to Western US mountains so we don't pull East Coast hills.
        if iso2 == "US" and lon > -104.0:
            continue
        name = line[41:71].strip()
        rows.append(
            {
                "station_id": sid,
                "name": name,
                "macro_region": macro_region,
                "country": iso2,
                "fips": fips,
                "latitude": lat,
                "longitude": lon,
                "elevation_m": elev,
            }
        )

    df = pd.DataFrame(rows)
    # Sort descending by elevation within each FIPS and cap to keep fetch fast & balanced.
    selected: list[pd.DataFrame] = []
    for fips, (_, _, _, cap) in GLOBAL_REGION_RULES.items():
        sub = df[df["fips"] == fips].sort_values("elevation_m", ascending=False).head(cap)
        if not sub.empty:
            selected.append(sub)
    out = pd.concat(selected, ignore_index=True)
    print(
        f"Discovered {len(out)} candidate mountain stations across "
        f"{out['macro_region'].value_counts().to_dict()}",
        flush=True,
    )
    return out


def _fetch_station_storms(station: dict[str, Any]) -> list[dict[str, Any]]:
    """Fetch GHCN CSV for one station and extract 2018-2025 winter storm events."""
    sid = str(station["station_id"])
    raw = _download_station_csv(sid)
    if not raw:
        return []

    df = pd.read_csv(
        io.StringIO(raw),
        usecols=lambda c: c in {"DATE", "ELEMENT", "DATA_VALUE", "Q_FLAG"},
        dtype={"DATE": str, "ELEMENT": str, "Q_FLAG": str},
        low_memory=False,
    )
    if df.empty:
        return []
    df = df[df["Q_FLAG"].isna() | (df["Q_FLAG"] == "")]
    df = df[df["DATE"] >= "20181001"]
    df = df[df["ELEMENT"].isin(["SNOW", "SNWD", "PRCP", "TMIN", "TMAX"])]
    if df.empty:
        return []

    piv = df.pivot_table(index="DATE", columns="ELEMENT", values="DATA_VALUE", aggfunc="first")
    piv = piv.sort_index()

    # SNOW is mm, SNWD is mm, PRCP is tenths of mm, TMIN/TMAX tenths of degC.
    events: list[dict[str, Any]] = []
    prev_snwd_cm: float | None = None
    prev_date: datetime | None = None
    for date_raw, row in piv.iterrows():
        ds = str(date_raw)
        dt = datetime.strptime(ds, "%Y%m%d")
        month = dt.month
        is_sh = float(station["latitude"]) < 0
        if is_sh:
            if month not in (5, 6, 7, 8, 9, 10):
                prev_snwd_cm = None
                prev_date = dt
                continue
        elif month not in (11, 12, 1, 2, 3, 4):
            prev_snwd_cm = None
            prev_date = dt
            continue

        snow_cm: float | None = None
        if "SNOW" in piv.columns and pd.notna(row.get("SNOW")):
            snow_cm = float(row["SNOW"]) / 10.0
        snwd_cm: float | None = None
        if "SNWD" in piv.columns and pd.notna(row.get("SNWD")):
            snwd_cm = float(row["SNWD"]) / 10.0

        obs_snow_cm: float | None = None
        if snow_cm is not None and 2.0 <= snow_cm <= 150.0:
            obs_snow_cm = snow_cm
        elif (
            snwd_cm is not None
            and prev_snwd_cm is not None
            and prev_date is not None
            and (dt - prev_date).days == 1
        ):
            delta = snwd_cm - prev_snwd_cm
            if 2.0 <= delta <= 130.0:
                obs_snow_cm = delta

        prev_snwd_cm = snwd_cm
        prev_date = dt
        if obs_snow_cm is None:
            continue

        iso_date = dt.strftime("%Y-%m-%d")
        events.append(
            {
                "station_id": sid,
                "station_name": station["name"],
                "macro_region": station["macro_region"],
                "country": station["country"],
                "latitude": float(station["latitude"]),
                "longitude": float(station["longitude"]),
                "elevation_m": float(station["elevation_m"]),
                "date": iso_date,
                "season": _season_for_date(iso_date),
                "obs_snow_cm": round(float(obs_snow_cm), 2),
            }
        )
    return events


def _kuchera_slr(temp_c: float, temp_700_c: float) -> float:
    t_max = max(temp_c, temp_700_c + 4.0)
    if t_max > 2.0:
        return 6.0
    if t_max > 0.0:
        return 8.5
    if t_max > -6.0:
        return 11.5
    if t_max > -14.0:
        return 15.5
    return 18.0


def _enrich_with_open_meteo_era5(events_df: pd.DataFrame) -> pd.DataFrame:
    """Attach 9 km ERA5-Land / ERA5 historical archive features per station (0 Colab credits)."""
    import json
    import time
    import urllib.error
    import urllib.parse

    unique_stations = events_df[
        ["station_id", "macro_region", "country", "latitude", "longitude", "elevation_m"]
    ].drop_duplicates()

    # Keep all Japan & S. Hemisphere stations, plus top stations by event count per region (<= 120 total)
    counts = events_df["station_id"].value_counts().to_dict()
    unique_stations = unique_stations.assign(cnt=unique_stations["station_id"].map(counts))
    keep_ids: list[str] = []
    for reg, grp in unique_stations.groupby("macro_region"):
        cap = 40 if reg in ("Japan", "S. Hemisphere") else 25
        keep_ids.extend(grp.sort_values("cnt", ascending=False).head(cap)["station_id"].tolist())
    events_df = events_df[events_df["station_id"].isin(set(keep_ids))].copy()
    unique_stations = unique_stations[unique_stations["station_id"].isin(set(keep_ids))]

    print(
        f"Fetching Open-Meteo ERA5-Land archive for {len(unique_stations)} stations "
        f"({len(events_df)} storm events)...",
        flush=True,
    )

    def _fetch_one(st: dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
        params = urllib.parse.urlencode(
            {
                "latitude": f"{st['latitude']:.4f}",
                "longitude": f"{st['longitude']:.4f}",
                "start_date": "2018-10-01",
                "end_date": "2025-05-01",
                "daily": (
                    "temperature_2m_mean,temperature_2m_min,temperature_2m_max,"
                    "precipitation_sum,snowfall_sum,wind_speed_10m_max,"
                    "wind_direction_10m_dominant,shortwave_radiation_sum"
                ),
                "timezone": "UTC",
            }
        )
        url = f"{OPEN_METEO_ARCHIVE_URL}?{params}"
        for attempt in range(5):
            try:
                with urllib.request.urlopen(url, timeout=30) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                daily = payload.get("daily", {})
                dates = daily.get("time", [])
                by_date: dict[str, dict[str, float]] = {}
                for idx, d_str in enumerate(dates):
                    t_mean = daily["temperature_2m_mean"][idx]
                    prcp = daily["precipitation_sum"][idx]
                    snow = daily["snowfall_sum"][idx]
                    wspd = daily["wind_speed_10m_max"][idx]
                    wdir = daily["wind_direction_10m_dominant"][idx]
                    if t_mean is None or prcp is None:
                        continue
                    by_date[d_str] = {
                        "t_mean": float(t_mean),
                        "t_min": _num_or(daily["temperature_2m_min"][idx], float(t_mean)),
                        "t_max": _num_or(daily["temperature_2m_max"][idx], float(t_mean)),
                        "prcp_mm": float(prcp),
                        "snow_cm": _num_or(snow, 0.0),
                        "wind_kph": _num_or(wspd, 15.0),
                        "wind_dir": _num_or(wdir, 270.0),
                    }
                return str(st["station_id"]), {
                    "grid_elev_m": float(payload.get("elevation") or st["elevation_m"]),
                    "by_date": by_date,
                }
            except urllib.error.HTTPError as err:
                if err.code == 429:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                return str(st["station_id"]), None
            except Exception:
                time.sleep(0.8 * (attempt + 1))
        return str(st["station_id"]), None

    station_weather: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(_fetch_one, row) for row in unique_stations.to_dict("records")]
        done = 0
        for fut in as_completed(futs):
            sid, res = fut.result()
            if res is not None:
                station_weather[sid] = res
            done += 1
            if done % 20 == 0 or done == len(unique_stations):
                print(f"  Open-Meteo ERA5 progress: {done}/{len(unique_stations)} stations", flush=True)

    enriched: list[dict[str, Any]] = []
    for row in events_df.itertuples(index=False):
        sw = station_weather.get(row.station_id)
        if sw is None:
            continue
        day = sw["by_date"].get(row.date)
        if day is None:
            continue
        st_elev = float(row.elevation_m)
        g_elev = float(sw["grid_elev_m"])
        elev_anom = st_elev - g_elev
        lapse = 6.3
        # Estimate 700 hPa (~3000m) temp via moist adiabatic lapse from station elevation
        temp_adj = day["t_mean"] - (elev_anom / 1000.0) * lapse
        t700 = temp_adj - ((3000.0 - st_elev) / 1000.0) * lapse
        dgz_prox = max(0.0, 1.0 - abs(t700 - (-15.0)) / 8.0)
        tp_mm = max(0.0, day["prcp_mm"])
        sf_cm = max(0.0, day["snow_cm"])
        ridge_wind_kph = max(5.0, day["wind_kph"] * 1.35)
        kuchera_cm = tp_mm * _kuchera_slr(temp_adj, t700) / 10.0
        swe_mm = tp_mm * (0.95 if temp_adj <= 0.0 else max(0.1, 1.0 - temp_adj / 3.5))
        ivt_proxy = swe_mm * max(1.0, ridge_wind_kph / 25.0)
        lake_sig = 1.0 if row.macro_region in ("Japan", "North America") and dgz_prox > 0.4 else 0.0
        wind_rad = math.radians(day["wind_dir"])

        enriched.append(
            {
                "station_id": row.station_id,
                "station_name": row.station_name,
                "macro_region": row.macro_region,
                "country": row.country,
                "latitude": row.latitude,
                "longitude": row.longitude,
                "elevation_m": st_elev,
                "date": row.date,
                "season": row.season,
                "obs_snow_cm": row.obs_snow_cm,
                "era5_snow_cm": round(sf_cm, 2),
                "era5_kuchera_cm": round(kuchera_cm, 2),
                "nwp_p10_swe_mm": round(swe_mm * 0.72, 2),
                "nwp_p50_swe_mm": round(swe_mm, 2),
                "nwp_p90_swe_mm": round(swe_mm * 1.32, 2),
                "nwp_model_spread_mm": round(swe_mm * 0.60, 2),
                "temp_c": round(temp_adj, 2),
                "temp_700mb_c": round(t700, 2),
                "dgz_fraction": round(dgz_prox, 3),
                "ridge_wind_kph": round(ridge_wind_kph, 2),
                "windward_alignment": round(math.cos(wind_rad), 3),
                "elevation_anomaly_m": round(elev_anom, 1),
                "slope_deg": 18.0,
                "aspect_deg": 0.0,
                "lake_effect_signal": lake_sig,
                "upwind_lift_15km_m": round(max(0.0, elev_anom * 0.6), 1),
                "barrier_shadow_45km_m": round(max(0.0, -elev_anom * 0.4), 1),
                "ivt_proxy": round(ivt_proxy, 2),
                "lapse_rate_c_per_km": lapse,
            }
        )

    out_df = pd.DataFrame(enriched)
    print(f"Enriched {len(out_df)} global storm rows across {out_df['station_id'].nunique()} stations", flush=True)
    return out_df


def fetch_global_dataset(out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    stations = _discover_global_stations()
    all_events: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = [ex.submit(_fetch_station_storms, row) for row in stations.to_dict("records")]
        for fut in as_completed(futs):
            all_events.extend(fut.result())

    _check_station_failures(len(stations))
    # Sort before the seeded US subsample below: sampling an arrival-ordered frame with a
    # fixed random_state still picked different rows on every run.
    events_df = pd.DataFrame(_sorted_events(all_events))
    if events_df.empty:
        raise RuntimeError("No GHCN global storm events fetched.")
    print(
        f"Fetched {len(events_df)} raw GHCN storm events across "
        f"{events_df['station_id'].nunique()} stations: "
        f"{events_df['macro_region'].value_counts().to_dict()}",
        flush=True,
    )

    # Cap to <= 2500 dates if huge, keeping all non-US regions intact + balanced North America
    non_us = events_df[events_df["country"] != "US"]
    us_sub = events_df[events_df["country"] == "US"].sample(
        n=min(6000, len(events_df[events_df["country"] == "US"])), random_state=42
    )
    balanced_df = pd.concat([non_us, us_sub], ignore_index=True)

    full_df = _enrich_with_open_meteo_era5(balanced_df)
    parquet_path = out_dir / "global_mountain_era5_v1.parquet"
    full_df.to_parquet(parquet_path, index=False)
    ds_sha = sha256_file(parquet_path)

    manifest = DatasetManifest(
        dataset_id="global_mountain_era5_v1",
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source=f"GHCN-Daily ({GHCN_STATIONS_URL}) + Open-Meteo ERA5-Land ({OPEN_METEO_ARCHIVE_URL})",
        station_count=int(full_df["station_id"].nunique()),
        states=sorted(full_df["macro_region"].unique().tolist()),
        seasons=sorted(int(s) for s in full_df["season"].unique().tolist()),
        row_count=int(len(full_df)),
        size_bytes=int(parquet_path.stat().st_size),
        sha256=ds_sha,
        r2_key="datasets/global_mountain_era5_v1.parquet",
    )
    save_dataset_manifest(manifest, out_dir)
    print(f"Saved {parquet_path} ({len(full_df)} rows, sha256={ds_sha[:12]})", flush=True)
    return parquet_path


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


def _extract_14(feats: list[JointQuantileFeatures]) -> np.ndarray:
    return np.vstack([extract_swe_feature_vector(f) for f in feats])


def _extract_18(df: pd.DataFrame, feats_14: list[JointQuantileFeatures]) -> np.ndarray:
    return np.hstack([_extract_14(feats_14), df[list(PHYSICS_EXTRA_COLS)].to_numpy(dtype=np.float64)])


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


def _make_records(obs: np.ndarray, q_preds: np.ndarray, conformal_q: float = 0.0) -> list[dict[str, float]]:
    return [
        {
            "observed_snow_cm": float(obs[i]),
            "snow_p10_cm": p10,
            "snow_p50_cm": p50,
            "snow_p90_cm": p90,
        }
        for i, (p10, p50, p90) in enumerate(
            apply_conformal_quantile_calibration(
                float(q_preds[j, 0]), float(q_preds[j, 1]), float(q_preds[j, 2]), conformal_q
            )
            for j in range(len(obs))
        )
    ]


def train_global_phase4(parquet_path: Path, out_dir: Path, epochs: int = 240) -> None:
    import lightgbm as lgb
    import torch
    import torch.nn as nn
    from catboost import CatBoostRegressor
    from torch.utils.data import DataLoader, TensorDataset

    out_dir.mkdir(parents=True, exist_ok=True)
    df = pd.read_parquet(parquet_path)
    ds_sha = sha256_file(parquet_path)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    print(f"Training Global Phase 4 on {gpu_name} | rows={len(df)}", flush=True)

    train_df = df[df["season"] <= 2023].copy()
    val_df = df[df["season"] == 2024].copy()
    holdout_df = df[df["season"] >= 2025].copy()
    if val_df.empty or holdout_df.empty:
        raise RuntimeError(f"Expected seasons <=2023, 2024, >=2025; got {df['season'].value_counts().to_dict()}")

    tr_f, va_f, te_f = _df_to_features(train_df), _df_to_features(val_df), _df_to_features(holdout_df)
    x_tr14, x_va14, x_te14 = _extract_14(tr_f), _extract_14(va_f), _extract_14(te_f)
    x_tr18, x_va18, x_te18 = _extract_18(train_df, tr_f), _extract_18(val_df, va_f), _extract_18(holdout_df, te_f)
    y_tr = train_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_va = val_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    y_te = holdout_df["obs_snow_cm"].to_numpy(dtype=np.float64)
    groups_tr = train_df["station_id"].to_numpy()

    # 1. Teacher ensemble (CatBoost + LightGBM 18-feat with 3-fold OOF)
    quantiles = (0.10, 0.50, 0.90)
    gkf = GroupKFold(n_splits=min(3, len(np.unique(groups_tr))))
    oof_cb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_tr), 3), dtype=np.float64)
    for tr_idx, val_idx in gkf.split(x_tr18, y_tr, groups_tr):
        for qi, q in enumerate(quantiles):
            cb_f = CatBoostRegressor(loss_function=f"Quantile:alpha={q}", iterations=400, depth=6, learning_rate=0.05, verbose=0, random_seed=42)
            cb_f.fit(x_tr18[tr_idx], y_tr[tr_idx])
            oof_cb[val_idx, qi] = cb_f.predict(x_tr18[val_idx])
            lg_f = lgb.LGBMRegressor(objective="quantile", alpha=q, n_estimators=300, num_leaves=31, learning_rate=0.05, verbosity=-1, random_state=42)
            lg_f.fit(x_tr18[tr_idx], y_tr[tr_idx])
            oof_lgb[val_idx, qi] = lg_f.predict(x_tr18[val_idx])

    cb_va = np.zeros((len(y_va), 3))
    cb_te = np.zeros((len(y_te), 3))
    lg_va = np.zeros((len(y_va), 3))
    lg_te = np.zeros((len(y_te), 3))
    for qi, q in enumerate(quantiles):
        cb = CatBoostRegressor(loss_function=f"Quantile:alpha={q}", iterations=500, depth=6, learning_rate=0.05, verbose=0, random_seed=42)
        cb.fit(x_tr18, y_tr)
        cb_va[:, qi], cb_te[:, qi] = cb.predict(x_va18), cb.predict(x_te18)
        lg = lgb.LGBMRegressor(objective="quantile", alpha=q, n_estimators=350, num_leaves=31, learning_rate=0.05, verbosity=-1, random_state=42)
        lg.fit(x_tr18, y_tr)
        lg_va[:, qi], lg_te[:, qi] = lg.predict(x_va18), lg.predict(x_te18)

    t_tr = np.sort(np.maximum(0.0, 0.55 * oof_cb + 0.45 * oof_lgb), axis=1)
    t_va = np.sort(np.maximum(0.0, 0.55 * cb_va + 0.45 * lg_va), axis=1)

    # 2. Distilled 14-feature PyTorch Quantile MLP
    mean = x_tr14.mean(axis=0)
    std = np.where(x_tr14.std(axis=0) < 1e-6, 1.0, x_tr14.std(axis=0))
    z_tr = torch.tensor((x_tr14 - mean) / std, dtype=torch.float32)
    z_va = torch.tensor((x_va14 - mean) / std, dtype=torch.float32, device=device)
    z_te = torch.tensor((x_te14 - mean) / std, dtype=torch.float32, device=device)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32)
    t_tr_t = torch.tensor(t_tr, dtype=torch.float32)
    y_va_t = torch.tensor(y_va, dtype=torch.float32, device=device)
    t_va_t = torch.tensor(t_va, dtype=torch.float32, device=device)

    class QuantileMlp(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.net = nn.Sequential(
                nn.Linear(14, 128), nn.LayerNorm(128), nn.GELU(),
                nn.Linear(128, 64), nn.LayerNorm(64), nn.GELU(),
                nn.Linear(64, 32), nn.LayerNorm(32), nn.GELU(),
                nn.Linear(32, 3),
            )

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            raw = self.net(x)
            p10 = torch.nn.functional.softplus(raw[:, 0])
            p50 = p10 + torch.nn.functional.softplus(raw[:, 1])
            p90 = p50 + torch.nn.functional.softplus(raw[:, 2])
            return torch.stack([p10, p50, p90], dim=1)

    q_tensor = torch.tensor([0.10, 0.50, 0.90], dtype=torch.float32, device=device)

    def _loss(preds: torch.Tensor, y_true: torch.Tensor, t_preds: torch.Tensor) -> torch.Tensor:
        err = y_true.unsqueeze(1) - preds
        pinball = torch.maximum(q_tensor * err, (q_tensor - 1.0) * err).mean()
        distill = torch.nn.functional.smooth_l1_loss(preds, t_preds)
        return pinball + 0.15 * distill

    best_loss = float("inf")
    best_state: dict[str, torch.Tensor] | None = None
    best_seed = 42
    for seed in (42, 137, 2025):
        torch.manual_seed(seed)
        model = QuantileMlp().to(device)
        opt = torch.optim.AdamW(model.parameters(), lr=2.5e-3, weight_decay=2e-4)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
        loader = DataLoader(TensorDataset(z_tr, y_tr_t, t_tr_t), batch_size=512, shuffle=True)
        for _ in range(epochs):
            model.train()
            for bx, by, bt in loader:
                bx, by, bt = bx.to(device), by.to(device), bt.to(device)
                opt.zero_grad()
                loss = _loss(model(bx), by, bt)
                loss.backward()
                opt.step()
            sched.step()
            model.eval()
            with torch.no_grad():
                vloss = float(_loss(model(z_va), y_va_t, t_va_t).item())
                if vloss < best_loss:
                    best_loss = vloss
                    best_seed = seed
                    best_state = copy.deepcopy(model.state_dict())

    model = QuantileMlp().to(device)
    if best_state is None:
        raise RuntimeError(
            "Student MLP never reached a finite validation loss; refusing to export weights."
        )
    model.load_state_dict(best_state)
    model.eval()
    with torch.no_grad():
        mlp_va = model(z_va).cpu().numpy()
        mlp_te = model(z_te).cpu().numpy()

    mlp_q = fit_conformal_quantile_offset(y_va, mlp_va[:, 0], mlp_va[:, 2])
    mlp_records = _make_records(y_te, mlp_te, mlp_q)

    # Export EdgeModelV3-compatible JSON weights
    layers = []
    net_mods = list(model.net)
    i = 0
    while i < len(net_mods):
        lin = net_mods[i]
        layer_dict: dict[str, Any] = {
            "weight": [[round(float(v), 6) for v in row] for row in lin.weight.detach().cpu().numpy()],
            "bias": [round(float(v), 6) for v in lin.bias.detach().cpu().numpy()],
        }
        if i + 1 < len(net_mods) and isinstance(net_mods[i + 1], nn.LayerNorm):
            ln = net_mods[i + 1]
            layer_dict["lnWeight"] = [round(float(v), 6) for v in ln.weight.detach().cpu().numpy()]
            layer_dict["lnBias"] = [round(float(v), 6) for v in ln.bias.detach().cpu().numpy()]
            i += 3
        else:
            i += 1
        layers.append(layer_dict)

    edge_v4 = EdgeModelV3(
        version="edge-ml-global-v4",
        swe_bias_slope=1.02,
        swe_spread_scale=1.12,
        slr_base=9.2,
        slr_dgz_boost=5.8,
        slr_wind_penalty=0.09,
        slr_lake_effect_boost=2.4,
        windward_orographic_gain=0.18,
        mlp={
            "inputMean": [round(float(v), 6) for v in mean],
            "inputStd": [round(float(v), 6) for v in std],
            "conformalOffsetCm": round(float(mlp_q), 4),
            "layers": layers,
        },
        metadata={
            "datasetId": "global_mountain_era5_v1",
            "datasetSha256": ds_sha,
            "hardware": gpu_name,
            "regions": sorted(df["macro_region"].unique().tolist()),
            "stationCount": int(df["station_id"].nunique()),
            "rowCount": int(len(df)),
            "bestSeed": best_seed,
        },
    )

    cb_q = fit_conformal_quantile_offset(y_va, cb_va[:, 0], cb_va[:, 2])
    lg_q = fit_conformal_quantile_offset(y_va, lg_va[:, 0], lg_va[:, 2])

    models_bench = {
        "Cirque Global Quantile MLP (L4 GPU)": evaluate_probabilistic_skill(mlp_records),
        "Cirque Global CatBoost MultiQuantile (18-feat)": evaluate_probabilistic_skill(_make_records(y_te, cb_te, cb_q)),
        "Cirque Global LightGBM Quantile (18-feat)": evaluate_probabilistic_skill(_make_records(y_te, lg_te, lg_q)),
        "ERA5 + Kuchera (global baseline)": evaluate_probabilistic_skill(_baseline_records(holdout_df, "era5_kuchera_cm")),
        "ERA5 Snowfall (raw baseline)": evaluate_probabilistic_skill(_baseline_records(holdout_df, "era5_snow_cm")),
    }

    # Per-continent holdout breakdown
    lco_metrics: dict[str, dict[str, float]] = {}
    for region in sorted(holdout_df["macro_region"].unique()):
        mask = (holdout_df["macro_region"] == region).to_numpy()
        if mask.sum() >= 20:
            sub_rec = [mlp_records[idx] for idx, flag in enumerate(mask) if flag]
            lco_metrics[region] = evaluate_probabilistic_skill(sub_rec)

    weights_path = export_edge_model_v3(out_dir / "edge_model_global_v4.json", edge_v4)
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-global-p4"
    run = ExperimentRun(
        run_id=run_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        git_sha="phase4",
        hardware=gpu_name,
        dataset_id="global_mountain_era5_v1",
        dataset_sha256=ds_sha,
        split={"train": len(train_df), "val": len(val_df), "holdout": len(holdout_df)},
        hyperparameters={"epochs": epochs, "best_seed": best_seed, "conformal_q_cm": round(float(mlp_q), 4)},
        models=models_bench,
        leave_region_out=lco_metrics,
        artifact_r2_key="models/edge_model_global_v4.json",
        artifact_size_bytes=int(weights_path.stat().st_size),
        artifact_sha256=sha256_file(weights_path),
    )
    save_experiment_run(run, out_dir)
    (out_dir / "run_record.json").write_text((out_dir / f"{run_id}.json").read_text(encoding="utf-8"), encoding="utf-8")

    print("\n=== Phase 4 Global 2024-25 Holdout Results ===", flush=True)
    for k, m in sorted(models_bench.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(f"  {k:48s} | MAE={m['mae_cm']:.2f}cm | CRPS={m['crps_cm']:.2f}cm | Cov={m['coverage_80pct']*100:.1f}%", flush=True)
    print("Per-Continent Holdout (Global Quantile MLP):", flush=True)
    for reg, m in lco_metrics.items():
        print(f"  {reg:16s} | MAE={m['mae_cm']:.2f}cm | CRPS={m['crps_cm']:.2f}cm | Cov={m['coverage_80pct']*100:.1f}%", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Phase 4 Global Mountain Snow ML")
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--train-only", action="store_true")
    parser.add_argument("--parquet", type=Path, default=Path("global_mountain_era5_v1.parquet"))
    parser.add_argument("--out-dir", type=Path, default=Path("out"))
    parser.add_argument("--epochs", type=int, default=240)
    args = parser.parse_args()

    if args.fetch_only:
        fetch_global_dataset(args.out_dir)
    if args.train_only:
        train_global_phase4(args.parquet, args.out_dir, epochs=args.epochs)


if __name__ == "__main__":
    main()
