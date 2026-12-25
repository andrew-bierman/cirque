#!/usr/bin/env python3
"""Phase 7: Global Station Expansion (Japan, S. Hemisphere, Europe, Nordics).

Two-stage pipeline:
  1. ``--fetch-only`` (local CPU, 0 Colab credits):
     Reuses cached Open-Meteo ERA5-Land payloads (e.g. Phase 5 ``om_cache``),
     fetches remaining uncached Japan, Southern Hemisphere (CL/AR/NZ/AU),
     Europe, and Nordics stations from Open-Meteo Archive API in polite batches
     of 5 with 2s delay + 429 backoff, merges with ``global_mountain_era5_v1``,
     and writes ``global_mountain_era5_v3.parquet`` + manifest.
  2. ``--train-only`` (Colab NVIDIA L4 GPU):
     Trains 18-feature CatBoost + LightGBM teacher ensemble, distills into a
     portable 14-feature PyTorch Quantile MLP + split-conformal calibration
     (``edge_model_global_v6.json``), and scores strict 2024-25 chronological
     holdout overall, by horizon (24h/48h/72h), and by continent.
"""

from __future__ import annotations

import argparse
import copy
import csv
import io
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta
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
)
from cirque_engine.ml.tracking import (
    DatasetManifest,
    ExperimentRun,
    save_dataset_manifest,
    save_experiment_run,
    sha256_file,
)

GHCN_STATIONS_URL = "https://noaa-ghcn-pds.s3.amazonaws.com/ghcnd-stations.txt"
GHCN_INVENTORY_URL = "https://noaa-ghcn-pds.s3.amazonaws.com/ghcnd-inventory.txt"
GHCN_STATION_CSV = "https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/{sid}.csv"
OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

# FIPS country codes in ghcnd-stations.txt -> (macro_region, iso2, min_elev_m, cap)
GLOBAL_REGION_RULES: dict[str, tuple[str, str, float, int]] = {
    "AU": ("Europe", "AT", 700.0, 35),
    "SZ": ("Europe", "CH", 700.0, 35),
    "IT": ("Europe", "IT", 700.0, 25),
    "FR": ("Europe", "FR", 700.0, 25),
    "GM": ("Europe", "DE", 700.0, 15),
    "SP": ("Europe", "ES", 900.0, 10),
    "JA": ("Japan", "JP", 50.0, 60),
    "CA": ("North America", "CA", 700.0, 50),
    "US": ("North America", "US", 1800.0, 80),
    "NO": ("Nordics", "NO", 300.0, 30),
    "SW": ("Nordics", "SE", 300.0, 25),
    "FI": ("Nordics", "FI", 200.0, 15),
    "CI": ("S. Hemisphere", "CL", 300.0, 30),
    "AR": ("S. Hemisphere", "AR", 300.0, 30),
    "NZ": ("S. Hemisphere", "NZ", 300.0, 30),
    "AS": ("S. Hemisphere", "AU", 700.0, 30),
}

EXPANSION_REGIONS = frozenset({"Japan", "S. Hemisphere", "Europe", "Nordics"})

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


def _cirque_cache_dir() -> Path:
    """Root of the persistent download cache (``CIRQUE_CACHE_DIR`` or ``~/.cache/cirque``)."""
    override = os.environ.get("CIRQUE_CACHE_DIR", "").strip()
    return Path(override).expanduser() if override else Path.home() / ".cache" / "cirque"


def _atomic_write_text(path: Path, text: str) -> None:
    """Write via a sibling temp file + rename so a crash never leaves a truncated file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}-{time.monotonic_ns()}")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _retry_call(
    fn: Callable[..., Any],
    *args: Any,
    attempts: int = 4,
    base_delay_s: float = 2.0,
    label: str = "",
    sleep: Callable[[float], None] | None = None,
    fatal: tuple[type[BaseException], ...] = (),
) -> Any:
    """Call ``fn(*args)`` with exponential backoff; re-raise the last error when exhausted."""
    if attempts < 1:
        raise ValueError(f"attempts must be >= 1, got {attempts}")
    for attempt in range(1, attempts + 1):
        try:
            return fn(*args)
        except fatal:
            raise
        except Exception as err:
            if attempt == attempts:
                raise
            wait_s = min(60.0, base_delay_s * (2 ** (attempt - 1)))
            print(
                f"  retry {attempt}/{attempts - 1} for {label or getattr(fn, '__name__', 'call')} "
                f"after {type(err).__name__}: {err} (sleeping {wait_s:.0f}s)",
                file=sys.stderr,
                flush=True,
            )
            (sleep or time.sleep)(wait_s)
    raise AssertionError("unreachable")


def _nearest_grid_indices(
    grid_lats: np.ndarray,
    grid_lons: np.ndarray,
    lats: np.ndarray,
    lons: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Nearest regular-grid cell per station; longitude is matched on the circle.

    Works for 0..360 and -180..180 grids and station longitudes alike, and picks the
    0 deg column for stations just west of Greenwich instead of the 359.75 deg one.
    """
    g_lat = np.asarray(grid_lats, dtype=np.float64)
    g_lon = np.asarray(grid_lons, dtype=np.float64) % 360.0
    st_lat = np.atleast_1d(np.asarray(lats, dtype=np.float64))
    st_lon = np.atleast_1d(np.asarray(lons, dtype=np.float64))
    if g_lat.ndim != 1 or g_lon.ndim != 1 or g_lat.size == 0 or g_lon.size == 0:
        raise ValueError("grid latitude/longitude must be non-empty 1D arrays")
    if st_lat.shape != st_lon.shape:
        raise ValueError("station latitude and longitude arrays must have equal shape")
    if not (np.all(np.isfinite(st_lat)) and np.all(np.isfinite(st_lon))):
        raise ValueError("station coordinates must be finite")
    if np.any(np.abs(st_lat) > 90.0) or np.any(np.abs(st_lon) > 360.0):
        raise ValueError("station coordinates out of range (lat in [-90, 90], |lon| <= 360)")
    lat_idx = np.array([int(np.argmin(np.abs(g_lat - lat))) for lat in st_lat], dtype=np.int64)
    lon_idx = np.empty(st_lon.shape, dtype=np.int64)
    for i, lon in enumerate(st_lon % 360.0):
        d = np.abs(g_lon - lon)
        lon_idx[i] = int(np.argmin(np.minimum(d, 360.0 - d)))
    return lat_idx, lon_idx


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


def _pair_batch_payloads(
    batch: list[dict[str, Any]], items: list[Any], *, label: str = "Open-Meteo batch"
) -> list[tuple[dict[str, Any], Any]]:
    """Pair each requested station with its payload, or nothing if the response is short.

    ``zip(batch, items, strict=False)`` attached station B's ERA5 series to station A when one
    location was missing from a multi-location response, and then cached it under A's id so
    every later run inherited the mix-up. A payload whose grid point is more than 1 degree
    from the station it is paired with is rejected for the same reason.
    """
    if len(items) != len(batch):
        print(
            f"  {label} skipped: {len(items)} payloads for {len(batch)} stations",
            flush=True,
        )
        return []
    pairs: list[tuple[dict[str, Any], Any]] = []
    for st, payload in zip(batch, items, strict=True):
        if isinstance(payload, dict):
            try:
                d_lat = abs(float(payload["latitude"]) - float(st["latitude"]))
                d_lon = abs(float(payload["longitude"]) - float(st["longitude"]))
                d_lon = min(d_lon, 360.0 - d_lon)
            except (KeyError, TypeError, ValueError):
                d_lat = d_lon = 0.0  # no coordinates echoed back: nothing to cross-check
            if d_lat > 1.0 or d_lon > 1.0:
                print(
                    f"  {label}: payload for {st.get('station_id')} is {d_lat:.2f}/{d_lon:.2f} deg "
                    "away from the station; discarded",
                    flush=True,
                )
                continue
        pairs.append((st, payload))
    return pairs


def _download_cached_text(url: str, cache_path: Path) -> str:
    if cache_path.exists() and cache_path.stat().st_size > 1000:
        return cache_path.read_text(encoding="utf-8", errors="replace")
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {url}...", flush=True)

    def _get() -> str:
        with urllib.request.urlopen(url, timeout=90) as resp:
            return resp.read().decode("utf-8", errors="replace")

    text = _retry_call(_get, label=url)
    _atomic_write_text(cache_path, text)
    return text


def _discover_global_stations(cache_dir: Path) -> pd.DataFrame:
    """Discover inventory-verified snow-reporting mountain stations across 5 macro-regions."""
    inv_text = _download_cached_text(GHCN_INVENTORY_URL, cache_dir / "ghcnd-inventory.txt")
    active_snow_ids: set[str] = set()
    for line in inv_text.splitlines():
        if len(line) < 45:
            continue
        element = line[31:35].strip()
        if element not in ("SNOW", "SNWD"):
            continue
        try:
            last_year = int(line[41:45].strip())
        except ValueError:
            continue
        if last_year >= 2022:
            active_snow_ids.add(line[0:11].strip())

    st_text = _download_cached_text(GHCN_STATIONS_URL, cache_dir / "ghcnd-stations.txt")
    rows: list[dict[str, Any]] = []
    for line in st_text.splitlines():
        if len(line) < 40:
            continue
        sid = line[0:11].strip()
        if sid not in active_snow_ids:
            continue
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

    if not rows:
        raise RuntimeError(
            "No GHCN stations matched GLOBAL_REGION_RULES; check that "
            f"{cache_dir / 'ghcnd-stations.txt'} and ghcnd-inventory.txt are complete downloads "
            "(delete them to re-fetch)."
        )
    df = pd.DataFrame(rows)
    selected: list[pd.DataFrame] = []
    for fips, (_, _, _, cap) in GLOBAL_REGION_RULES.items():
        sub = df[df["fips"] == fips].sort_values("elevation_m", ascending=False).head(cap)
        if not sub.empty:
            selected.append(sub)
    if not selected:
        raise RuntimeError("GLOBAL_REGION_RULES selected zero stations")
    out = pd.concat(selected, ignore_index=True)
    print(
        f"Discovered {len(out)} inventory-verified stations (>=2022 SNOW/SNWD) across "
        f"{out['macro_region'].value_counts().to_dict()}",
        flush=True,
    )
    return out


DEFAULT_MIN_DATE = "20181001"

# Station ids whose GHCN download failed after retries in this process (never silently dropped).
FAILED_STATION_IDS: list[str] = []


def _station_cache_path(sid: str) -> Path | None:
    """Per-station SNOW/SNWD cache file, or None when ``CIRQUE_GHCN_STATION_CACHE=0``."""
    if os.environ.get("CIRQUE_GHCN_STATION_CACHE", "1").strip().lower() in ("0", "false", "no"):
        return None
    return _cirque_cache_dir() / "ghcn" / "by_station" / f"{sid}.csv"


def _parse_ghcn_snow_rows(raw: str) -> list[tuple[str, float | None, float | None]]:
    """Reduce a GHCN by-station CSV to date-sorted ``(YYYYMMDD, SNOW, SNWD)`` in raw 1/10 units.

    Rows with a quality flag are dropped; the first unflagged value per (date, element) wins.
    """
    by_date: dict[str, dict[str, float]] = {}
    for rec in csv.DictReader(io.StringIO(raw)):
        element = (rec.get("ELEMENT") or "").strip()
        if element not in ("SNOW", "SNWD") or (rec.get("Q_FLAG") or "").strip():
            continue
        date = (rec.get("DATE") or "").strip()
        if len(date) != 8 or not date.isdigit():
            continue
        try:
            value = float(rec.get("DATA_VALUE") or "")
        except ValueError:
            continue
        if not math.isfinite(value):
            continue
        by_date.setdefault(date, {}).setdefault(element, value)
    return [(d, v.get("SNOW"), v.get("SNWD")) for d, v in sorted(by_date.items())]


def _rows_to_cache_text(rows: Iterable[tuple[str, float | None, float | None]]) -> str:
    out = ["DATE,SNOW,SNWD"]
    for date, snow, snwd in rows:
        out.append(
            f"{date},{'' if snow is None else repr(float(snow))},"
            f"{'' if snwd is None else repr(float(snwd))}"
        )
    return "\n".join(out) + "\n"


def _rows_from_cache_text(text: str) -> list[tuple[str, float | None, float | None]]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "DATE,SNOW,SNWD":
        raise ValueError("unrecognized GHCN station cache header")
    rows: list[tuple[str, float | None, float | None]] = []
    for line in lines[1:]:
        if not line.strip():
            continue
        date, snow, snwd = line.split(",")
        rows.append((date, float(snow) if snow else None, float(snwd) if snwd else None))
    return rows


def _load_station_snow_rows(sid: str) -> list[tuple[str, float | None, float | None]] | None:
    """Cached-or-downloaded SNOW/SNWD rows for one station; None if the download failed.

    Set ``CIRQUE_GHCN_REFRESH=1`` to ignore (and overwrite) existing cache entries.
    """
    cache_path = _station_cache_path(sid)
    refresh = os.environ.get("CIRQUE_GHCN_REFRESH", "").strip().lower() in ("1", "true", "yes")
    if cache_path is not None and cache_path.exists() and not refresh:
        try:
            return _rows_from_cache_text(cache_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as err:
            print(f"  WARNING: ignoring corrupt GHCN cache {cache_path}: {err}", file=sys.stderr)

    url = GHCN_STATION_CSV.format(sid=sid)

    def _get() -> str:
        try:
            with urllib.request.urlopen(url, timeout=20) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            if err.code == 404:  # station has no by_station CSV: a real, cacheable "no data"
                return ""
            raise

    try:
        raw = _retry_call(_get, attempts=3, base_delay_s=1.5, label=f"GHCN {sid}")
    except Exception as err:
        FAILED_STATION_IDS.append(sid)
        print(
            f"  WARNING: GHCN download failed for {sid}: {type(err).__name__}: {err}",
            file=sys.stderr,
        )
        return None

    rows = _parse_ghcn_snow_rows(raw) if raw else []
    if cache_path is not None:
        try:
            _atomic_write_text(cache_path, _rows_to_cache_text(rows))
        except OSError as err:
            print(f"  WARNING: could not write GHCN cache {cache_path}: {err}", file=sys.stderr)
    return rows


def _check_station_failures(n_stations: int, *, max_failed_fraction: float = 0.02) -> None:
    """Abort a dataset build when too many station downloads failed (re-runs reuse the cache)."""
    failed = sorted(set(FAILED_STATION_IDS))
    if not failed:
        return
    print(
        f"WARNING: {len(failed)}/{n_stations} GHCN station downloads failed: {failed[:10]}"
        f"{' ...' if len(failed) > 10 else ''}",
        file=sys.stderr,
        flush=True,
    )
    if len(failed) > max_failed_fraction * max(1, n_stations):
        raise RuntimeError(
            f"{len(failed)}/{n_stations} GHCN station downloads failed (> "
            f"{max_failed_fraction:.0%}); the dataset would silently lose stations. "
            "Re-run: stations already downloaded are served from the on-disk cache."
        )


def _daily_snow_from_rows(
    rows: Iterable[tuple[str, float | None, float | None]],
    *,
    is_sh: bool,
    min_date: str = DEFAULT_MIN_DATE,
) -> dict[str, float]:
    """24h new snow (cm) per ISO date from date-sorted raw GHCN ``(date, SNOW mm, SNWD mm)``."""
    winter_months = (5, 6, 7, 8, 9, 10) if is_sh else (11, 12, 1, 2, 3, 4)

    daily_snow: dict[str, float] = {}
    prev_snwd_cm: float | None = None
    prev_date: datetime | None = None
    for ds, snow_raw, snwd_raw in rows:
        if ds < min_date:
            continue
        dt = datetime.strptime(ds, "%Y%m%d")
        if dt.month not in winter_months:
            prev_snwd_cm = None
            prev_date = dt
            continue

        snow_cm: float | None = None if snow_raw is None else float(snow_raw) / 10.0
        snwd_cm: float | None = None if snwd_raw is None else float(snwd_raw) / 10.0

        obs_24h: float | None = None
        if snow_cm is not None and 0.0 <= snow_cm <= 150.0:
            obs_24h = snow_cm
        elif (
            snwd_cm is not None
            and prev_snwd_cm is not None
            and prev_date is not None
            and (dt - prev_date).days == 1
        ):
            delta = snwd_cm - prev_snwd_cm
            if -5.0 <= delta <= 130.0:
                obs_24h = max(0.0, delta)

        prev_snwd_cm = snwd_cm
        prev_date = dt
        if obs_24h is not None:
            daily_snow[dt.strftime("%Y-%m-%d")] = obs_24h
    return daily_snow


def _fetch_station_storms(
    station: dict[str, Any], *, min_date: str = DEFAULT_MIN_DATE
) -> list[dict[str, Any]]:
    """Fetch GHCN CSV for one station and extract 24h/48h/72h winter storm events.

    ``min_date`` (``YYYYMMDD``) is the earliest observation used; callers that backfill
    seasons before 2019 must lower it explicitly.
    """
    sid = str(station["station_id"])
    rows = _load_station_snow_rows(sid)
    if not rows:
        return []
    daily_snow = _daily_snow_from_rows(
        rows, is_sh=float(station["latitude"]) < 0, min_date=min_date
    )
    return _events_from_daily_snow(station, daily_snow)


def _events_from_daily_snow(
    station: dict[str, Any], daily_snow: dict[str, float]
) -> list[dict[str, Any]]:
    """Expand per-day new snow into 24h/48h/72h storm events ending on each date."""
    sid = str(station["station_id"])
    events: list[dict[str, Any]] = []
    for iso_date, val_24h in sorted(daily_snow.items()):
        dt = datetime.strptime(iso_date, "%Y-%m-%d")
        season = _season_for_date(iso_date)
        if val_24h >= 2.0:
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
                    "season": season,
                    "horizon_hours": 24,
                    "obs_snow_cm": round(float(val_24h), 2),
                }
            )

        d1 = (dt - timedelta(days=1)).strftime("%Y-%m-%d")
        d2 = (dt - timedelta(days=2)).strftime("%Y-%m-%d")
        if d1 in daily_snow:
            val_48h = val_24h + daily_snow[d1]
            if val_48h >= 3.5 and (val_24h >= 1.5 or daily_snow[d1] >= 1.5):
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
                        "season": season,
                        "horizon_hours": 48,
                        "obs_snow_cm": round(float(val_48h), 2),
                    }
                )
        if d1 in daily_snow and d2 in daily_snow:
            val_72h = val_24h + daily_snow[d1] + daily_snow[d2]
            if val_72h >= 5.0 and max(val_24h, daily_snow[d1], daily_snow[d2]) >= 2.0:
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
                        "season": season,
                        "horizon_hours": 72,
                        "obs_snow_cm": round(float(val_72h), 2),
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


def _enrich_with_open_meteo_era5(
    events_df: pd.DataFrame,
    cache_dir: Path,
    *,
    seed_om_cache: Path | None = None,
    cache_only: bool = False,
) -> pd.DataFrame:
    """Attach 9 km ERA5-Land / ERA5 historical archive features per station with disk cache."""
    om_cache = cache_dir / "om_cache"
    om_cache.mkdir(parents=True, exist_ok=True)

    # Seed from an existing om_cache directory (e.g. Phase 5's 42 cached stations)
    if seed_om_cache is not None and seed_om_cache.exists():
        copied = 0
        for src in seed_om_cache.glob("*.json"):
            dst = om_cache / src.name
            if not dst.exists() and src.stat().st_size > 200:
                dst.write_bytes(src.read_bytes())
                copied += 1
        if copied:
            print(f"Seeded {copied} cached Open-Meteo stations from {seed_om_cache}", flush=True)

    cached_ids = {p.stem for p in om_cache.glob("*.json") if p.stat().st_size > 200}

    unique_stations = events_df[
        ["station_id", "macro_region", "country", "latitude", "longitude", "elevation_m"]
    ].drop_duplicates()

    if cache_only:
        events_df = events_df[events_df["station_id"].isin(cached_ids)].copy()
        unique_stations = unique_stations[unique_stations["station_id"].isin(cached_ids)]
    else:
        counts = events_df[events_df["horizon_hours"] == 24]["station_id"].value_counts().to_dict()
        unique_stations = unique_stations.assign(cnt=unique_stations["station_id"].map(counts).fillna(0))
        keep_ids: set[str] = set(cached_ids & set(unique_stations["station_id"].tolist()))
        for reg, grp in unique_stations.groupby("macro_region"):
            if reg not in EXPANSION_REGIONS:
                continue
            cap = 45 if reg in ("Japan", "S. Hemisphere", "Europe") else 35
            keep_ids.update(grp.sort_values("cnt", ascending=False).head(cap)["station_id"].tolist())
        events_df = events_df[events_df["station_id"].isin(keep_ids)].copy()
        unique_stations = unique_stations[unique_stations["station_id"].isin(keep_ids)]

    print(
        f"Enriching Open-Meteo ERA5-Land archive for {len(unique_stations)} stations "
        f"({len(events_df)} multi-horizon storm events)...",
        flush=True,
    )

    def _parse_payload(st: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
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
                "prcp_mm": float(prcp),
                "snow_cm": _num_or(snow, 0.0),
                "wind_kph": _num_or(wspd, 15.0),
                "wind_dir": _num_or(wdir, 270.0),
            }
        return {
            "grid_elev_m": float(payload.get("elevation") or st["elevation_m"]),
            "by_date": by_date,
        }

    station_weather: dict[str, dict[str, Any]] = {}
    uncached: list[dict[str, Any]] = []
    for st in unique_stations.to_dict("records"):
        sid = str(st["station_id"])
        st_cache = om_cache / f"{sid}.json"
        if st_cache.exists() and st_cache.stat().st_size > 200:
            try:
                payload = json.loads(st_cache.read_text(encoding="utf-8"))
                station_weather[sid] = _parse_payload(st, payload)
                continue
            except Exception:
                pass
        uncached.append(st)

    print(
        f"  Open-Meteo cache hit: {len(station_weather)}/{len(unique_stations)} | "
        f"fetching {len(uncached)} uncached stations in polite batches of 5 (2s delay)...",
        flush=True,
    )

    batch_size = 5
    if cache_only:
        uncached = []
    quota_exhausted = False
    for start in range(0, len(uncached), batch_size):
        if quota_exhausted:
            break
        batch = uncached[start : start + batch_size]
        params = urllib.parse.urlencode(
            {
                "latitude": ",".join(f"{st['latitude']:.4f}" for st in batch),
                "longitude": ",".join(f"{st['longitude']:.4f}" for st in batch),
                "start_date": "2018-10-01",
                "end_date": "2025-05-01",
                "daily": (
                    "temperature_2m_mean,temperature_2m_min,temperature_2m_max,"
                    "precipitation_sum,snowfall_sum,wind_speed_10m_max,"
                    "wind_direction_10m_dominant"
                ),
                "timezone": "UTC",
            }
        )
        url = f"{OPEN_METEO_ARCHIVE_URL}?{params}"
        raw_resp: Any = None
        for attempt in range(6):
            try:
                if start > 0 or attempt > 0:
                    time.sleep(2.0 if attempt == 0 else min(60.0, 4.0 * (2**attempt)))
                with urllib.request.urlopen(url, timeout=60) as resp:
                    raw_resp = json.loads(resp.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as err:
                body = err.read().decode("utf-8", errors="replace")
                if err.code == 429:
                    if "daily" in body.lower():
                        print(
                            f"  Open-Meteo daily API limit reached on batch {start // batch_size + 1}; "
                            f"using {len(station_weather)} cached stations.",
                            flush=True,
                        )
                        quota_exhausted = True
                        break
                    wait_s = min(60.0, 5.0 * (2**attempt))
                    print(
                        f"  Open-Meteo 429 on batch {start // batch_size + 1}, sleeping {wait_s:.0f}s...",
                        flush=True,
                    )
                    time.sleep(wait_s)
                    continue
                print(f"  Open-Meteo HTTP {err.code} on batch {start // batch_size + 1}: {body[:200]}", flush=True)
                break
            except Exception as err:
                print(f"  Open-Meteo error on batch {start // batch_size + 1}: {err}", flush=True)
                time.sleep(2.0 * (attempt + 1))

        if raw_resp is None:
            continue
        items = raw_resp if isinstance(raw_resp, list) else [raw_resp]
        for st, payload in _pair_batch_payloads(
            batch, items, label=f"Open-Meteo batch {start // batch_size + 1}"
        ):
            if not isinstance(payload, dict) or "daily" not in payload:
                continue
            sid = str(st["station_id"])
            _atomic_write_text(om_cache / f"{sid}.json", json.dumps(payload))
            station_weather[sid] = _parse_payload(st, payload)
        print(
            f"  Open-Meteo ERA5 progress: {len(station_weather)}/{len(unique_stations)} stations",
            flush=True,
        )

    enriched: list[dict[str, Any]] = []
    for row in events_df.itertuples(index=False):
        sw = station_weather.get(row.station_id)
        if sw is None:
            continue
        n_days = max(1, int(row.horizon_hours) // 24)
        end_dt = datetime.strptime(row.date, "%Y-%m-%d")
        days = []
        for offset in range(n_days):
            d_key = (end_dt - timedelta(days=offset)).strftime("%Y-%m-%d")
            d_obj = sw["by_date"].get(d_key)
            if d_obj is None:
                days = []
                break
            days.append(d_obj)
        if not days:
            continue

        st_elev = float(row.elevation_m)
        g_elev = float(sw["grid_elev_m"])
        elev_anom = st_elev - g_elev
        lapse = 6.3

        t_mean_raw = sum(d["t_mean"] for d in days) / len(days)
        tp_mm = max(0.0, sum(d["prcp_mm"] for d in days))
        sf_cm = max(0.0, sum(d["snow_cm"] for d in days))
        peak_day = max(days, key=lambda d: d["prcp_mm"])
        ridge_wind_kph = max(5.0, max(d["wind_kph"] for d in days) * 1.35)

        temp_adj = t_mean_raw - (elev_anom / 1000.0) * lapse
        t700 = temp_adj - ((3000.0 - st_elev) / 1000.0) * lapse
        dgz_prox = max(0.0, 1.0 - abs(t700 - (-15.0)) / 8.0)
        kuchera_cm = tp_mm * _kuchera_slr(temp_adj, t700) / 10.0
        swe_mm = tp_mm * (0.95 if temp_adj <= 0.0 else max(0.1, 1.0 - temp_adj / 3.5))
        ivt_proxy = swe_mm * max(1.0, ridge_wind_kph / 25.0)
        lake_sig = 1.0 if row.macro_region in ("Japan", "North America") and dgz_prox > 0.4 else 0.0
        wind_rad = math.radians(peak_day["wind_dir"])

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
                "horizon_hours": int(row.horizon_hours),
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
    print(
        f"Enriched {len(out_df)} global multi-horizon rows across {out_df['station_id'].nunique()} stations | "
        f"regions={out_df['macro_region'].value_counts().to_dict()} | "
        f"horizons={out_df['horizon_hours'].value_counts().to_dict()}",
        flush=True,
    )
    return out_df


def fetch_global_dataset(
    out_dir: Path,
    *,
    seed_om_cache: Path | None = None,
    ghcn_cache: Path | None = None,
    cache_only: bool = False,
    merge_v1: Path | None = None,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    effective_ghcn_cache = ghcn_cache if (ghcn_cache is not None and ghcn_cache.exists()) else (out_dir / "ghcn_cache")
    stations = _discover_global_stations(effective_ghcn_cache)
    all_events: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = [ex.submit(_fetch_station_storms, row) for row in stations.to_dict("records")]
        for fut in as_completed(futs):
            all_events.extend(fut.result())

    _check_station_failures(len(stations))
    events_df = pd.DataFrame(_sorted_events(all_events))
    if events_df.empty:
        raise RuntimeError("No GHCN global storm events fetched.")
    print(
        f"Fetched {len(events_df)} raw GHCN multi-horizon storm events across "
        f"{events_df['station_id'].nunique()} stations: "
        f"{events_df['macro_region'].value_counts().to_dict()}",
        flush=True,
    )

    full_df = _enrich_with_open_meteo_era5(
        events_df, out_dir, seed_om_cache=seed_om_cache, cache_only=cache_only
    )
    if merge_v1 is not None and merge_v1.exists():
        v1_df = pd.read_parquet(merge_v1)
        if "horizon_hours" not in v1_df.columns:
            v1_df["horizon_hours"] = 24
        full_df = pd.concat([full_df, v1_df], ignore_index=True)
        full_df = full_df.drop_duplicates(subset=["station_id", "date", "horizon_hours"], keep="first")
        print(
            f"Merged with {merge_v1.name}: {len(full_df)} total rows across "
            f"{full_df['station_id'].nunique()} stations | "
            f"regions={full_df['macro_region'].value_counts().to_dict()} | "
            f"horizons={full_df['horizon_hours'].value_counts().to_dict()}",
            flush=True,
        )
    parquet_path = out_dir / "global_mountain_era5_v3.parquet"
    full_df.to_parquet(parquet_path, index=False)
    ds_sha = sha256_file(parquet_path)

    manifest = DatasetManifest(
        dataset_id="global_mountain_era5_v3",
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        source=f"GHCN-Daily ({GHCN_STATIONS_URL}) + Open-Meteo ERA5-Land ({OPEN_METEO_ARCHIVE_URL})",
        station_count=int(full_df["station_id"].nunique()),
        states=sorted(full_df["macro_region"].unique().tolist()),
        seasons=sorted(int(s) for s in full_df["season"].unique().tolist()),
        row_count=int(len(full_df)),
        size_bytes=int(parquet_path.stat().st_size),
        sha256=ds_sha,
        r2_key="datasets/global_mountain_era5_v3.parquet",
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


def train_global_phase7(parquet_path: Path, out_dir: Path, epochs: int = 240) -> None:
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
    print(f"Training Global Phase 7 on {gpu_name} | rows={len(df)} | stations={df['station_id'].nunique()}", flush=True)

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

    quantiles = (0.10, 0.50, 0.90)
    gkf = GroupKFold(n_splits=min(3, len(np.unique(groups_tr))))
    oof_cb = np.zeros((len(y_tr), 3), dtype=np.float64)
    oof_lgb = np.zeros((len(y_tr), 3), dtype=np.float64)
    for tr_idx, val_idx in gkf.split(x_tr18, y_tr, groups_tr):
        for qi, q in enumerate(quantiles):
            cb_f = CatBoostRegressor(
                loss_function=f"Quantile:alpha={q}",
                iterations=450,
                depth=6,
                learning_rate=0.05,
                verbose=0,
                random_seed=42,
            )
            cb_f.fit(x_tr18[tr_idx], y_tr[tr_idx])
            oof_cb[val_idx, qi] = cb_f.predict(x_tr18[val_idx])
            lg_f = lgb.LGBMRegressor(
                objective="quantile",
                alpha=q,
                n_estimators=350,
                num_leaves=31,
                learning_rate=0.05,
                verbosity=-1,
                random_state=42,
            )
            lg_f.fit(x_tr18[tr_idx], y_tr[tr_idx])
            oof_lgb[val_idx, qi] = lg_f.predict(x_tr18[val_idx])

    cb_va = np.zeros((len(y_va), 3))
    cb_te = np.zeros((len(y_te), 3))
    lg_va = np.zeros((len(y_va), 3))
    lg_te = np.zeros((len(y_te), 3))
    for qi, q in enumerate(quantiles):
        cb = CatBoostRegressor(
            loss_function=f"Quantile:alpha={q}",
            iterations=550,
            depth=6,
            learning_rate=0.05,
            verbose=0,
            random_seed=42,
        )
        cb.fit(x_tr18, y_tr)
        cb_va[:, qi], cb_te[:, qi] = cb.predict(x_va18), cb.predict(x_te18)
        lg = lgb.LGBMRegressor(
            objective="quantile",
            alpha=q,
            n_estimators=400,
            num_leaves=31,
            learning_rate=0.05,
            verbosity=-1,
            random_state=42,
        )
        lg.fit(x_tr18, y_tr)
        lg_va[:, qi], lg_te[:, qi] = lg.predict(x_va18), lg.predict(x_te18)

    t_tr = np.sort(np.maximum(0.0, 0.55 * oof_cb + 0.45 * oof_lgb), axis=1)
    t_va = np.sort(np.maximum(0.0, 0.55 * cb_va + 0.45 * lg_va), axis=1)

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

    edge_v6 = EdgeModelV3(
        version="edge-ml-global-v6",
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
            "datasetId": "global_mountain_era5_v3",
            "datasetSha256": ds_sha,
            "hardware": gpu_name,
            "regions": sorted(df["macro_region"].unique().tolist()),
            "horizons": sorted(int(h) for h in df["horizon_hours"].unique().tolist()),
            "stationCount": int(df["station_id"].nunique()),
            "rowCount": int(len(df)),
            "bestSeed": best_seed,
        },
    )

    cb_q = fit_conformal_quantile_offset(y_va, cb_va[:, 0], cb_va[:, 2])
    lg_q = fit_conformal_quantile_offset(y_va, lg_va[:, 0], lg_va[:, 2])

    models_bench = {
        "Cirque Global Quantile MLP v6 (L4 GPU, All Horizons)": evaluate_probabilistic_skill(mlp_records),
        "Cirque Global CatBoost MultiQuantile (18-feat)": evaluate_probabilistic_skill(_make_records(y_te, cb_te, cb_q)),
        "Cirque Global LightGBM Quantile (18-feat)": evaluate_probabilistic_skill(_make_records(y_te, lg_te, lg_q)),
        "ERA5 + Kuchera (global multi-horizon baseline)": evaluate_probabilistic_skill(_baseline_records(holdout_df, "era5_kuchera_cm")),
        "ERA5 Snowfall (raw multi-horizon baseline)": evaluate_probabilistic_skill(_baseline_records(holdout_df, "era5_snow_cm")),
    }

    for h in (24, 48, 72):
        h_mask = (holdout_df["horizon_hours"] == h).to_numpy()
        if h_mask.sum() >= 20:
            sub_mlp = [mlp_records[idx] for idx, flag in enumerate(h_mask) if flag]
            sub_raw = _baseline_records(holdout_df[h_mask], "era5_snow_cm")
            models_bench[f"Cirque Global MLP v6 ({h}h horizon)"] = evaluate_probabilistic_skill(sub_mlp)
            models_bench[f"ERA5 Snowfall raw ({h}h horizon)"] = evaluate_probabilistic_skill(sub_raw)

    lco_metrics: dict[str, dict[str, float]] = {}
    for region in sorted(holdout_df["macro_region"].unique()):
        mask = (holdout_df["macro_region"] == region).to_numpy()
        if mask.sum() >= 5:
            sub_rec = [mlp_records[idx] for idx, flag in enumerate(mask) if flag]
            lco_metrics[region] = evaluate_probabilistic_skill(sub_rec)

    weights_path = export_edge_model_v3(out_dir / "edge_model_global_v6.json", edge_v6)
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}-global-p7"
    run = ExperimentRun(
        run_id=run_id,
        created_at_utc=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        git_sha="phase7",
        hardware=gpu_name,
        dataset_id="global_mountain_era5_v3",
        dataset_sha256=ds_sha,
        split={"train": len(train_df), "val": len(val_df), "holdout": len(holdout_df)},
        hyperparameters={"epochs": epochs, "best_seed": best_seed, "conformal_q_cm": round(float(mlp_q), 4)},
        models=models_bench,
        leave_region_out=lco_metrics,
        artifact_r2_key="models/edge_model_global_v6.json",
        artifact_size_bytes=int(weights_path.stat().st_size),
        artifact_sha256=sha256_file(weights_path),
    )
    save_experiment_run(run, out_dir)
    (out_dir / "run_record.json").write_text((out_dir / f"{run_id}.json").read_text(encoding="utf-8"), encoding="utf-8")

    print("\n=== Phase 7 Global Multi-Horizon 2024-25 Holdout Results ===", flush=True)
    for k, m in sorted(models_bench.items(), key=lambda kv: kv[1]["crps_cm"]):
        print(
            f"  {k:52s} | MAE={m['mae_cm']:.2f}cm | CRPS={m['crps_cm']:.2f}cm | Cov={m['coverage_80pct']*100:.1f}%",
            flush=True,
        )
    print("Per-Continent Holdout (Global Quantile MLP v6):", flush=True)
    for reg, m in lco_metrics.items():
        n_reg = int((holdout_df["macro_region"] == reg).sum())
        print(
            f"  {reg:16s} (n={n_reg:4d}) | MAE={m['mae_cm']:.2f}cm | CRPS={m['crps_cm']:.2f}cm | Cov={m['coverage_80pct']*100:.1f}%",
            flush=True,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Phase 7 Global Station Expansion Mountain Snow ML")
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--cache-only", action="store_true")
    parser.add_argument("--seed-om-cache", type=Path, default=None)
    parser.add_argument("--ghcn-cache", type=Path, default=None)
    parser.add_argument("--merge-v1", type=Path, default=None)
    parser.add_argument("--train-only", action="store_true")
    parser.add_argument("--parquet", type=Path, default=Path("global_mountain_era5_v3.parquet"))
    parser.add_argument("--out-dir", type=Path, default=Path("out"))
    parser.add_argument("--epochs", type=int, default=240)
    args = parser.parse_args()

    if args.fetch_only:
        fetch_global_dataset(
            args.out_dir,
            seed_om_cache=args.seed_om_cache,
            ghcn_cache=args.ghcn_cache,
            cache_only=args.cache_only,
            merge_v1=args.merge_v1,
        )
    if args.train_only:
        train_global_phase7(args.parquet, args.out_dir, epochs=args.epochs)


if __name__ == "__main__":
    main()
