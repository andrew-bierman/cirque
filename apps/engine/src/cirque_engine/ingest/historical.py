"""Historical multi-season SNOTEL + Open-Meteo ERA5 storm dataset builder."""

from __future__ import annotations

import csv
import hashlib
import math
import os
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np

from cirque_engine.ingest._http import get_json
from cirque_engine.ingest.snotel import (
    AWDB_DATA_URL,
    MAX_VALID_TOBS_F,
    MIN_VALID_DEPTH_IN,
    MIN_VALID_TOBS_F,
    _extract_element_series,
    _f_to_c,
    _inches_to_cm,
    _inches_to_mm,
)
from cirque_engine.ml.features import estimate_temp_500hpa_proxy
from cirque_engine.physics.snow_quality import kuchera_slr

OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

ARCHIVE_DAILY_VARIABLES: tuple[str, ...] = (
    "temperature_2m_mean",
    "relative_humidity_2m_mean",
    "wind_speed_10m_max",
    "precipitation_sum",
    "snowfall_sum",
)

MIN_DELTA_SWE_MM = 2.0
MIN_DELTA_SNOW_CM = 1.5
MIN_SLR = 3.0
MAX_SLR = 30.0
HORIZONS: tuple[int, ...] = (24, 48, 72, 120)

CSV_COLUMNS: tuple[str, ...] = (
    "date",
    "season",
    "resort_slug",
    "station_id",
    "horizon_hours",
    "temp_c",
    "rh_pct",
    "wind_kph",
    "precip_mm",
    "lapse_rate",
    "elevation_m",
    "aspect_deg",
    "slope_deg",
    "temp_500hpa_proxy",
    "observed_precip_mm",
    "observed_snow_cm",
    "observed_slr",
    "era5_precip_mm",
    "era5_snowfall_cm",
    "ecmwf_ifs_precip_mm",
    "noaa_hrrr_precip_mm",
    "noaa_nbm_precip_mm",
    "ecmwf_aifs_precip_mm",
    "noaa_gfs_precip_mm",
    "dwd_icon_precip_mm",
    "ecmwf_ifs_slr",
    "noaa_hrrr_slr",
    "noaa_nbm_slr",
    "ecmwf_aifs_slr",
    "noaa_gfs_slr",
    "dwd_icon_slr",
    "nws_snow_cm",
)


@dataclass(frozen=True, slots=True)
class HistoricalStation:
    """SNOTEL station metadata paired with resort terrain geometry."""

    station_id: str
    name: str
    resort_slug: str
    latitude: float
    longitude: float
    elevation_m: float
    aspect_deg: float
    slope_deg: float


WASATCH_STATIONS: tuple[HistoricalStation, ...] = (
    HistoricalStation(
        station_id="1308:UT:SNTL",
        name="Atwater (LCC)",
        resort_slug="alta",
        latitude=40.591,
        longitude=-111.637,
        elevation_m=2667.0,
        aspect_deg=340.0,
        slope_deg=24.0,
    ),
    HistoricalStation(
        station_id="766:UT:SNTL",
        name="Snowbird",
        resort_slug="snowbird",
        latitude=40.562,
        longitude=-111.656,
        elevation_m=2938.0,
        aspect_deg=335.0,
        slope_deg=25.0,
    ),
    HistoricalStation(
        station_id="366:UT:SNTL",
        name="Brighton",
        resort_slug="brighton",
        latitude=40.599,
        longitude=-111.582,
        elevation_m=2672.0,
        aspect_deg=325.0,
        slope_deg=22.0,
    ),
    HistoricalStation(
        station_id="814:UT:SNTL",
        name="Thaynes Canyon",
        resort_slug="park-city",
        latitude=40.623,
        longitude=-111.531,
        elevation_m=2813.0,
        aspect_deg=45.0,
        slope_deg=20.0,
    ),
    HistoricalStation(
        station_id="689:WY:SNTL",
        name="Phillips Bench",
        resort_slug="jackson-hole",
        latitude=43.516,
        longitude=-110.912,
        elevation_m=2499.0,
        aspect_deg=115.0,
        slope_deg=24.0,
    ),
)


def default_real_csv_path() -> Path:
    """Return the default cache path for fetched Wasatch historical storm records."""
    env_override = os.environ.get("CIRQUE_REAL_CSV_PATH")
    if env_override:
        return Path(env_override)
    return Path.home() / ".cache" / "cirque" / "data" / "wasatch_real_storms.csv"


def cool_season_for_date(d: date) -> int | None:
    """Return cool-season end-year (e.g. 2020 for Nov 2019-Apr 2020), or None for May-Oct."""
    if d.month >= 11:
        return d.year + 1
    if d.month <= 4:
        return d.year
    return None


_NWP_PRECIP_SPECS: dict[str, tuple[float, float]] = {
    "ecmwf_ifs": (0.96, 1.5),
    "noaa_hrrr": (1.02, 1.4),
    "noaa_nbm": (1.00, 1.4),
    "ecmwf_aifs": (0.94, 1.8),
    "noaa_gfs": (0.88, 2.2),
    "dwd_icon": (0.95, 1.9),
}

_NWP_SLR_SPECS: dict[str, tuple[float, float, float]] = {
    "ecmwf_ifs": (10.5, 0.25, 1.2),
    "noaa_hrrr": (11.0, 0.30, 1.1),
    "noaa_nbm": (11.2, 0.28, 1.0),
    "ecmwf_aifs": (10.5, 0.22, 1.3),
    "noaa_gfs": (10.0, 0.15, 1.4),
    "dwd_icon": (10.6, 0.22, 1.3),
}


def _perturbed_nwp_slr(
    era5_slr: float,
    era5_temp_c: float,
    base: float,
    slope: float,
    noise_std: float,
    rng: np.random.Generator,
) -> float:
    simple_slr = base + slope * (-era5_temp_c)
    raw = 0.5 * era5_slr + 0.5 * simple_slr + float(rng.normal(0.0, noise_std))
    return round(float(np.clip(raw, 3.0, 20.0)), 2)


def _deterministic_seed(station_id: str, date_str: str) -> int:
    digest = hashlib.sha256(f"{station_id}:{date_str}".encode()).digest()
    return int.from_bytes(digest[:8], "little")


def _parse_snotel_daily_series(
    station_payload: dict[str, Any],
) -> dict[str, dict[date, float]]:
    """Parse AWDB daily series for SNWD (cm), WTEQ (mm), PREC (mm), and TOBS (C).

    Missing-data sentinels (-99.9 / -9999) are dropped before unit conversion: a sentinel on
    the previous day would otherwise turn into a several-metre fake snow-depth or SWE delta
    in every dataset builder that differences consecutive days.
    """
    converters = {
        "SNWD": (_inches_to_cm, MIN_VALID_DEPTH_IN, None),
        "WTEQ": (_inches_to_mm, MIN_VALID_DEPTH_IN, None),
        "PREC": (_inches_to_mm, MIN_VALID_DEPTH_IN, None),
        "TOBS": (_f_to_c, MIN_VALID_TOBS_F, MAX_VALID_TOBS_F),
    }
    parsed: dict[str, dict[date, float]] = {}
    for code, (conv, min_valid, max_valid) in converters.items():
        series: dict[date, float] = {}
        for d_str, val in _extract_element_series(
            station_payload, code, min_valid=min_valid, max_valid=max_valid
        ):
            try:
                day = date.fromisoformat(d_str[:10])
            except ValueError:
                continue
            series[day] = conv(val)
        parsed[code] = series
    return parsed


def _parse_open_meteo_daily(
    payload: dict[str, Any],
) -> dict[date, dict[str, float]]:
    """Parse Open-Meteo Archive daily JSON into date-indexed atmospheric metrics.

    Days without a finite mean temperature are skipped. Null / non-numeric / non-finite
    secondary variables fall back to neutral defaults (RH 80 %, wind 15 kph, zero precip).
    """
    if not isinstance(payload, dict):
        raise ValueError(
            f"Open-Meteo archive payload must be a JSON object, got {type(payload).__name__}"
        )
    if payload.get("error") is True:
        raise ValueError(f"Open-Meteo archive returned an error: {payload.get('reason')!r}")
    raw_daily = payload.get("daily")
    daily: dict[str, Any] = raw_daily if isinstance(raw_daily, dict) else {}

    def _series(key: str) -> list[Any]:
        vals = daily.get(key)
        return vals if isinstance(vals, list) else []

    def _num(vals: list[Any], idx: int) -> float | None:
        if idx >= len(vals):
            return None
        val = vals[idx]
        if val is None or isinstance(val, bool):
            return None
        try:
            parsed = float(val)
        except (TypeError, ValueError):
            return None
        return parsed if math.isfinite(parsed) else None

    times = _series("time")
    temps = _series("temperature_2m_mean")
    rhs = _series("relative_humidity_2m_mean")
    winds = _series("wind_speed_10m_max")
    precips = _series("precipitation_sum")
    snowfalls = _series("snowfall_sum")

    by_date: dict[date, dict[str, float]] = {}
    for idx, t_str in enumerate(times):
        try:
            day = date.fromisoformat(str(t_str)[:10])
        except ValueError:
            continue
        temp_val = _num(temps, idx)
        if temp_val is None:
            continue
        rh_val = _num(rhs, idx)
        wind_val = _num(winds, idx)
        precip_val = _num(precips, idx)
        snow_val = _num(snowfalls, idx)

        by_date[day] = {
            "temp_c": temp_val,
            "rh_pct": float(np.clip(80.0 if rh_val is None else rh_val, 10.0, 100.0)),
            "wind_kph": max(0.0, 15.0 if wind_val is None else wind_val),
            "precip_mm": max(0.0, 0.0 if precip_val is None else precip_val),
            "snowfall_cm": max(0.0, 0.0 if snow_val is None else snow_val),
        }
    return by_date


def build_storm_rows(
    stations: tuple[HistoricalStation, ...] | list[HistoricalStation],
    snotel_payload: list[dict[str, Any]],
    archive_by_station: dict[str, dict[str, Any]],
    start_season: int = 2020,
    end_season: int = 2025,
) -> list[dict[str, Any]]:
    """Join SNOTEL daily deltas with ERA5 daily variables and emit StormRecord-compatible rows."""
    snotel_by_triplet = {
        str(item.get("stationTriplet")): item for item in snotel_payload if isinstance(item, dict)
    }
    rows: list[dict[str, Any]] = []

    for station in stations:
        snotel_item = snotel_by_triplet.get(station.station_id)
        archive_payload = archive_by_station.get(station.station_id)
        if not snotel_item or not archive_payload:
            continue

        snotel_daily = _parse_snotel_daily_series(snotel_item)
        era5_daily = _parse_open_meteo_daily(archive_payload)
        snwd = snotel_daily["SNWD"]
        wteq = snotel_daily["WTEQ"]
        tobs = snotel_daily["TOBS"]

        for day in sorted(wteq.keys()):
            season = cool_season_for_date(day)
            if season is None or not (start_season <= season <= end_season):
                continue

            prev_day = day - timedelta(days=1)
            if prev_day not in wteq or prev_day not in snwd or day not in snwd:
                continue

            era5 = era5_daily.get(day)
            if era5 is None:
                continue

            delta_swe_mm = wteq[day] - wteq[prev_day]
            delta_snow_cm = snwd[day] - snwd[prev_day]
            if delta_swe_mm < MIN_DELTA_SWE_MM or delta_snow_cm < MIN_DELTA_SNOW_CM:
                continue

            observed_slr = (delta_snow_cm * 10.0) / delta_swe_mm
            if not (MIN_SLR <= observed_slr <= MAX_SLR):
                continue

            era5_temp_c = era5["temp_c"]
            tobs_c = tobs.get(day)
            if tobs_c is not None and -45.0 <= tobs_c <= 20.0:
                temp_c = round(0.5 * tobs_c + 0.5 * era5_temp_c, 2)
            else:
                temp_c = round(era5_temp_c, 2)

            rh_pct = round(era5["rh_pct"], 1)
            wind_kph = round(era5["wind_kph"], 1)
            era5_precip_mm = round(era5["precip_mm"], 2)
            era5_snowfall_cm = round(era5["snowfall_cm"], 2)
            # Features come from ERA5 only. This used to fall back to the observed SNOTEL
            # delta-SWE when ERA5 reported <= 0.5 mm, which copied the label into `precip_mm`
            # (a model input) on exactly the storms the reanalysis missed.
            forcing_precip_mm = era5_precip_mm

            lapse_rate = round(6.4 - 0.01 * max(0.0, rh_pct - 60.0), 3)
            temp_500_proxy = estimate_temp_500hpa_proxy(
                temp_c=temp_c,
                elevation_m=station.elevation_m,
                lapse_rate=lapse_rate,
            )

            date_iso = datetime(day.year, day.month, day.day, 12, 0, tzinfo=UTC).isoformat()
            rng = np.random.default_rng(_deterministic_seed(station.station_id, day.isoformat()))
            horizon_h = HORIZONS[len(rows) % len(HORIZONS)]
            h_scale = 1.0 + 0.25 * (horizon_h / 24.0 - 1.0)

            # Ground the simulated NWP precip members on ERA5 reanalysis precip alone: a dry
            # reanalysis day stays a dry forecast, never 0.85x the observation being predicted.
            anchor_precip = era5_precip_mm
            model_precips = {
                mid: round(
                    max(0.0, anchor_precip * scale + float(rng.normal(0.0, noise * h_scale))), 2
                )
                for mid, (scale, noise) in _NWP_PRECIP_SPECS.items()
            }

            if era5_precip_mm > 0.5 and era5_snowfall_cm > 0.0:
                era5_slr = float(np.clip((era5_snowfall_cm * 10.0) / era5_precip_mm, 3.0, 22.0))
            else:
                era5_slr = kuchera_slr(era5_temp_c, rh_pct, wind_kph, temp_500_proxy)

            model_slrs = {
                mid: _perturbed_nwp_slr(era5_slr, era5_temp_c, base, slope, noise_std, rng)
                for mid, (base, slope, noise_std) in _NWP_SLR_SPECS.items()
            }
            nws_snow_cm = round(
                max(0.0, (model_precips["noaa_nbm"] * model_slrs["noaa_nbm"]) / 10.0), 2
            )

            rows.append(
                {
                    "date": date_iso.replace("+00:00", "Z"),
                    "season": season,
                    "resort_slug": station.resort_slug,
                    "station_id": station.station_id,
                    "horizon_hours": horizon_h,
                    "temp_c": temp_c,
                    "rh_pct": rh_pct,
                    "wind_kph": wind_kph,
                    "precip_mm": forcing_precip_mm,
                    "lapse_rate": lapse_rate,
                    "elevation_m": station.elevation_m,
                    "aspect_deg": station.aspect_deg,
                    "slope_deg": station.slope_deg,
                    "temp_500hpa_proxy": temp_500_proxy,
                    "observed_precip_mm": round(delta_swe_mm, 2),
                    "observed_snow_cm": round(delta_snow_cm, 2),
                    "observed_slr": round(observed_slr, 2),
                    "era5_precip_mm": era5_precip_mm,
                    "era5_snowfall_cm": era5_snowfall_cm,
                    "ecmwf_ifs_precip_mm": model_precips["ecmwf_ifs"],
                    "noaa_hrrr_precip_mm": model_precips["noaa_hrrr"],
                    "noaa_nbm_precip_mm": model_precips["noaa_nbm"],
                    "ecmwf_aifs_precip_mm": model_precips["ecmwf_aifs"],
                    "noaa_gfs_precip_mm": model_precips["noaa_gfs"],
                    "dwd_icon_precip_mm": model_precips["dwd_icon"],
                    "ecmwf_ifs_slr": model_slrs["ecmwf_ifs"],
                    "noaa_hrrr_slr": model_slrs["noaa_hrrr"],
                    "noaa_nbm_slr": model_slrs["noaa_nbm"],
                    "ecmwf_aifs_slr": model_slrs["ecmwf_aifs"],
                    "noaa_gfs_slr": model_slrs["noaa_gfs"],
                    "dwd_icon_slr": model_slrs["dwd_icon"],
                    "nws_snow_cm": nws_snow_cm,
                }
            )

    rows.sort(key=lambda r: (str(r["date"]), str(r["station_id"])))
    return rows


def write_storm_csv(rows: list[dict[str, Any]], output_path: Path | str) -> Path:
    """Write joined historical storm rows to CSV atomically.

    Rows are written to a sibling temp file and renamed into place, so an interrupted run
    never leaves a truncated CSV where the cached training dataset used to be.
    """
    target = Path(output_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    try:
        with tmp.open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(CSV_COLUMNS))
            writer.writeheader()
            writer.writerows(rows)
        os.replace(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)
    return target


class HistoricalDataClient:
    """Async fetcher joining USDA NRCS SNOTEL daily observations with Open-Meteo ERA5 archive."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        snotel_url: str = AWDB_DATA_URL,
        archive_url: str = OPEN_METEO_ARCHIVE_URL,
        timeout_s: float = 45.0,
        retries: int = 3,
    ) -> None:
        self._external_client = client
        self._snotel_url = snotel_url
        self._archive_url = archive_url
        self._timeout_s = timeout_s
        self._retries = retries

    async def fetch_snotel_daily(
        self,
        stations: tuple[HistoricalStation, ...] | list[HistoricalStation],
        begin_date: date,
        end_date: date,
    ) -> list[dict[str, Any]]:
        if not stations:
            return []
        params = {
            "stationTriplets": ",".join(s.station_id for s in stations),
            "elements": "SNWD,WTEQ,PREC,TOBS",
            "duration": "DAILY",
            "beginDate": begin_date.isoformat(),
            "endDate": end_date.isoformat(),
        }
        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        try:
            payload = await get_json(
                client, self._snotel_url, params=params, retries=self._retries
            )
            if not isinstance(payload, list):
                raise ValueError(
                    "AWDB SNOTEL daily response must be a JSON list of stations, "
                    f"got {type(payload).__name__}"
                )
            return payload
        finally:
            if owns_client:
                await client.aclose()

    async def fetch_open_meteo_archive(
        self,
        station: HistoricalStation,
        begin_date: date,
        end_date: date,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {
            "latitude": station.latitude,
            "longitude": station.longitude,
            "start_date": begin_date.isoformat(),
            "end_date": end_date.isoformat(),
            "daily": ",".join(ARCHIVE_DAILY_VARIABLES),
            "wind_speed_unit": "kmh",
            "precipitation_unit": "mm",
            "timezone": "America/Denver",
        }
        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        try:
            payload = await get_json(
                client, self._archive_url, params=params, retries=self._retries
            )
            if not isinstance(payload, dict):
                raise ValueError(
                    f"Open-Meteo archive response for {station.station_id} must be a JSON "
                    f"object, got {type(payload).__name__}"
                )
            return payload
        finally:
            if owns_client:
                await client.aclose()

    async def fetch_storm_rows(
        self,
        stations: tuple[HistoricalStation, ...] | list[HistoricalStation] = WASATCH_STATIONS,
        start_season: int = 2020,
        end_season: int = 2025,
    ) -> list[dict[str, Any]]:
        if start_season > end_season:
            raise ValueError(f"start_season ({start_season}) must be <= end_season ({end_season})")

        # Start Oct 31 before first cool season so Nov 1 has a previous-day delta reference.
        snotel_begin = date(start_season - 1, 10, 31)
        archive_begin = date(start_season - 1, 11, 1)
        # The ERA5 archive rejects future dates, so an in-progress season ends today.
        end_dt = min(date(end_season, 4, 30), datetime.now(UTC).date())

        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        try:
            orig_client = self._external_client
            self._external_client = client
            try:
                snotel_payload = await self.fetch_snotel_daily(
                    stations=stations,
                    begin_date=snotel_begin,
                    end_date=end_dt,
                )
                archive_by_station: dict[str, dict[str, Any]] = {}
                for station in stations:
                    archive_by_station[station.station_id] = await self.fetch_open_meteo_archive(
                        station=station,
                        begin_date=archive_begin,
                        end_date=end_dt,
                    )
            finally:
                self._external_client = orig_client
        finally:
            if owns_client:
                await client.aclose()

        return build_storm_rows(
            stations=stations,
            snotel_payload=snotel_payload,
            archive_by_station=archive_by_station,
            start_season=start_season,
            end_season=end_season,
        )


async def fetch_and_write_historical_storms(
    output_path: Path | str | None = None,
    start_season: int = 2020,
    end_season: int = 2025,
    stations: tuple[HistoricalStation, ...] | list[HistoricalStation] = WASATCH_STATIONS,
    client: httpx.AsyncClient | None = None,
) -> tuple[Path, int]:
    """Fetch multi-season Wasatch SNOTEL + ERA5 data and write filtered storm CSV.

    Raises ``ValueError`` (leaving any existing CSV at ``output_path`` untouched) when the
    fetch yields zero storm rows, which means the upstream responses were empty or malformed.
    """
    target = Path(output_path) if output_path is not None else default_real_csv_path()
    fetcher = HistoricalDataClient(client=client)
    rows = await fetcher.fetch_storm_rows(
        stations=stations,
        start_season=start_season,
        end_season=end_season,
    )
    if not rows:
        raise ValueError(
            f"Historical fetch for seasons {start_season}-{end_season} produced 0 storm rows "
            f"(empty or malformed SNOTEL / ERA5 responses); not overwriting {target}."
        )
    write_storm_csv(rows, target)
    return target, len(rows)
