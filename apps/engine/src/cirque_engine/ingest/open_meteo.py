"""Async Open-Meteo multi-model client and optional AWS Open Data .om reader."""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from cirque_engine.ingest._http import get_json

logger = logging.getLogger(__name__)

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

HOURLY_VARIABLES = (
    "temperature_2m",
    "relative_humidity_2m",
    "apparent_temperature",
    "precipitation",
    "snowfall",
    "precipitation_probability",
    "cloud_cover",
    "visibility",
    "wind_speed_10m",
    "wind_gusts_10m",
    "wind_direction_10m",
    "freezing_level_height",
    "temperature_500hPa",
)


@dataclass(frozen=True, slots=True)
class ModelSpec:
    open_meteo_id: str
    model_id: str
    display_name: str
    provider: str
    resolution_km: float
    conus_only: bool = False


MODEL_CATALOG: dict[str, ModelSpec] = {
    "ecmwf_ifs025": ModelSpec(
        open_meteo_id="ecmwf_ifs025",
        model_id="ecmwf_ifs",
        display_name="ECMWF IFS",
        provider="ECMWF",
        resolution_km=9.0,
    ),
    "ecmwf_aifs025": ModelSpec(
        open_meteo_id="ecmwf_aifs025_single",
        model_id="ecmwf_aifs",
        display_name="ECMWF AIFS",
        provider="ECMWF",
        resolution_km=28.0,
    ),
    "gfs_seamless": ModelSpec(
        open_meteo_id="gfs_seamless",
        model_id="noaa_gfs",
        display_name="NOAA GFS",
        provider="NOAA",
        resolution_km=13.0,
    ),
    "hrrr_conus": ModelSpec(
        open_meteo_id="ncep_hrrr_conus",
        model_id="noaa_hrrr",
        display_name="NOAA HRRR",
        provider="NOAA",
        resolution_km=3.0,
        conus_only=True,
    ),
    "nbm_conus": ModelSpec(
        open_meteo_id="ncep_nbm_conus",
        model_id="noaa_nbm",
        display_name="NOAA NBM",
        provider="NOAA",
        resolution_km=2.5,
        conus_only=True,
    ),
    "icon_seamless": ModelSpec(
        open_meteo_id="icon_seamless",
        model_id="dwd_icon",
        display_name="DWD ICON",
        provider="DWD",
        resolution_km=11.0,
    ),
    "gem_seamless": ModelSpec(
        open_meteo_id="gem_seamless",
        model_id="msc_gem",
        display_name="MSC GEM",
        provider="MSC",
        resolution_km=2.5,
    ),
    "icon_eu": ModelSpec(
        open_meteo_id="icon_eu",
        model_id="dwd_icon_eu",
        display_name="DWD ICON-EU",
        provider="DWD",
        resolution_km=7.0,
    ),
    "meteofrance_seamless": ModelSpec(
        open_meteo_id="meteofrance_seamless",
        model_id="meteofrance_arome",
        display_name="Météo-France AROME",
        provider="Météo-France",
        resolution_km=2.5,
    ),
    "jma_seamless": ModelSpec(
        open_meteo_id="jma_seamless",
        model_id="jma_msm",
        display_name="JMA MSM",
        provider="JMA",
        resolution_km=5.0,
    ),
}

MODEL_SPECS: dict[str, ModelSpec] = MODEL_CATALOG

EUROPE_COUNTRIES: frozenset[str] = frozenset(
    {"FR", "CH", "AT", "IT", "NO", "SE", "DE", "AD", "ES", "FI", "GB"}
)

_CONUS_MODEL_IDS = ("ecmwf_ifs025", "ecmwf_aifs025", "hrrr_conus", "nbm_conus", "gfs_seamless")
_CANADA_MODEL_IDS = (
    "ecmwf_ifs025",
    "ecmwf_aifs025",
    "gem_seamless",
    "gfs_seamless",
    "icon_seamless",
)
_EUROPE_MODEL_IDS = (
    "ecmwf_ifs025",
    "ecmwf_aifs025",
    "icon_eu",
    "meteofrance_seamless",
    "gfs_seamless",
)
_JAPAN_MODEL_IDS = (
    "ecmwf_ifs025",
    "ecmwf_aifs025",
    "jma_seamless",
    "gfs_seamless",
    "icon_seamless",
)
_ROW_MODEL_IDS = ("ecmwf_ifs025", "ecmwf_aifs025", "icon_seamless", "gfs_seamless")


@dataclass(frozen=True, slots=True)
class OpenMeteoHourlyPoint:
    """One model hour. ``temp_c`` / ``precip_mm`` are NaN when Open-Meteo returned null."""

    time: str
    temp_c: float
    rh_pct: float
    apparent_temp_c: float
    precip_mm: float
    raw_snowfall_cm: float
    precip_prob_pct: float
    cloud_cover_pct: float
    visibility_m: float
    wind_kph: float
    wind_gust_kph: float
    wind_dir_deg: float
    freezing_level_m: float | None
    temp_500hpa_c: float | None


@dataclass(frozen=True, slots=True)
class OpenMeteoModelRun:
    model_id: str
    open_meteo_id: str
    display_name: str
    provider: str
    resolution_km: float
    elevation_m: float
    initialized_at: str
    hourly: list[OpenMeteoHourlyPoint]


def is_in_conus(latitude: float, longitude: float) -> bool:
    """Return True if coordinates fall inside the CONUS domain for HRRR/NBM."""
    return 24.0 <= latitude <= 50.0 and -125.5 <= longitude <= -66.5


def select_models_for_resort(lat: float, lon: float, country: str = "") -> list[ModelSpec]:
    """Select regional high-resolution and global Open-Meteo NWP models for a resort."""
    norm_country = country.strip().upper()
    if norm_country in ("US", "") and is_in_conus(lat, lon):
        # HRRR/NBM CONUS grids cover only the lower 48; Alaska and Hawaii use the global models
        model_ids = _CONUS_MODEL_IDS
    elif norm_country == "CA":
        model_ids = _CANADA_MODEL_IDS
    elif norm_country in EUROPE_COUNTRIES:
        model_ids = _EUROPE_MODEL_IDS
    elif norm_country == "JP":
        model_ids = _JAPAN_MODEL_IDS
    else:
        model_ids = _ROW_MODEL_IDS
    return [MODEL_CATALOG[mid] for mid in model_ids]


def models_for_location(latitude: float, longitude: float, country: str = "") -> list[ModelSpec]:
    """Select applicable Open-Meteo NWP models for a resort's coordinates and country."""
    return select_models_for_resort(latitude, longitude, country=country)


def _finite_float_or_none(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _val_at_optional(series: dict[str, Any], key: str, idx: int) -> float | None:
    arr = series.get(key)
    if not isinstance(arr, list) or idx >= len(arr):
        return None
    return _finite_float_or_none(arr[idx])


def _val_at_required(series: dict[str, Any], key: str, idx: int, default: float) -> float:
    val = _val_at_optional(series, key, idx)
    return default if val is None else val


def _is_hourly_timestamp(ts: Any) -> bool:
    """True for ISO-8601 timestamps that carry an hour (downstream slices ``ts[11:13]``)."""
    if not isinstance(ts, str) or len(ts) < 13 or not ts[11:13].isdigit():
        return False
    try:
        datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _parse_hourly_payload(
    spec: ModelSpec,
    payload: dict[str, Any],
    fallback_elevation_m: float,
    initialized_at: str,
) -> OpenMeteoModelRun:
    if not isinstance(payload, dict):
        raise ValueError(f"Open-Meteo payload must be a JSON object, got {type(payload).__name__}")
    if payload.get("error") is True:
        raise ValueError(f"Open-Meteo returned an error payload: {payload.get('reason')!r}")
    raw_hourly = payload.get("hourly")
    hourly_block: dict[str, Any] = raw_hourly if isinstance(raw_hourly, dict) else {}
    raw_times = hourly_block.get("time")
    if raw_times is not None and not isinstance(raw_times, list):
        raise ValueError(
            f"Open-Meteo hourly.time must be a list, got {type(raw_times).__name__}"
        )
    times: list[Any] = raw_times or []
    raw_elev = _finite_float_or_none(payload.get("elevation"))
    elev = fallback_elevation_m if raw_elev is None else raw_elev

    points: list[OpenMeteoHourlyPoint] = []
    for idx, ts in enumerate(times):
        if not _is_hourly_timestamp(ts):
            continue
        raw_temp = _val_at_optional(hourly_block, "temperature_2m", idx)
        raw_precip = _val_at_optional(hourly_block, "precipitation", idx)
        if raw_temp is None and raw_precip is None:
            continue

        # A half-reported hour is kept but its missing field stays NaN: a null precipitation
        # is "this model has no forecast for the hour", not a 0 mm forecast that drags the
        # blend dry, and a null temperature must not become 0.0 C right at the rain/snow
        # boundary. forecast.py leaves the model out of the consensus for such hours
        # (weather-core skips null hours the same way).
        temp_c = math.nan if raw_temp is None else raw_temp
        raw_rh = _val_at_required(hourly_block, "relative_humidity_2m", idx, 75.0)
        rh_pct = max(0.0, min(100.0, raw_rh))
        app_temp = _val_at_required(hourly_block, "apparent_temperature", idx, temp_c)
        precip = math.nan if raw_precip is None else max(0.0, raw_precip)
        snowfall = max(0.0, _val_at_required(hourly_block, "snowfall", idx, 0.0))
        raw_prob = _val_at_required(hourly_block, "precipitation_probability", idx, 0.0)
        prob = max(0.0, min(100.0, raw_prob))
        cloud = max(0.0, min(100.0, _val_at_required(hourly_block, "cloud_cover", idx, 50.0)))
        vis = max(0.0, _val_at_required(hourly_block, "visibility", idx, 10000.0))
        wind = max(0.0, _val_at_required(hourly_block, "wind_speed_10m", idx, 0.0))
        gust = max(wind, _val_at_required(hourly_block, "wind_gusts_10m", idx, wind))
        wdir = _val_at_required(hourly_block, "wind_direction_10m", idx, 270.0) % 360.0
        frz = _val_at_optional(hourly_block, "freezing_level_height", idx)
        t500 = _val_at_optional(hourly_block, "temperature_500hPa", idx)

        points.append(
            OpenMeteoHourlyPoint(
                time=ts,
                temp_c=temp_c,
                rh_pct=rh_pct,
                apparent_temp_c=app_temp,
                precip_mm=precip,
                raw_snowfall_cm=snowfall,
                precip_prob_pct=prob,
                cloud_cover_pct=cloud,
                visibility_m=vis,
                wind_kph=wind,
                wind_gust_kph=gust,
                wind_dir_deg=wdir,
                freezing_level_m=frz,
                temp_500hpa_c=t500,
            )
        )

    return OpenMeteoModelRun(
        model_id=spec.model_id,
        open_meteo_id=spec.open_meteo_id,
        display_name=spec.display_name,
        provider=spec.provider,
        resolution_km=spec.resolution_km,
        elevation_m=elev,
        initialized_at=initialized_at,
        hourly=points,
    )


class OpenMeteoClient:
    """Async Open-Meteo multi-model hourly forecast client."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        base_url: str = OPEN_METEO_FORECAST_URL,
        timeout_s: float = 20.0,
        retries: int = 1,
    ) -> None:
        self._external_client = client
        self._base_url = base_url
        self._timeout_s = timeout_s
        self._retries = retries

    async def fetch_model(
        self,
        latitude: float,
        longitude: float,
        spec: ModelSpec,
        timezone: str = "UTC",
        forecast_days: int = 15,
        elevation_m: float | None = None,
    ) -> OpenMeteoModelRun:
        params: dict[str, Any] = {
            "latitude": latitude,
            "longitude": longitude,
            "hourly": ",".join(HOURLY_VARIABLES),
            "models": spec.open_meteo_id,
            "timezone": timezone,
            "forecast_days": forecast_days,
            "wind_speed_unit": "kmh",
            "precipitation_unit": "mm",
        }
        if elevation_m is not None:
            params["elevation"] = round(elevation_m)

        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        try:
            payload = await get_json(
                client, self._base_url, params=params, retries=self._retries
            )
        finally:
            if owns_client:
                await client.aclose()

        init_ts = datetime.now(UTC).replace(minute=0, second=0, microsecond=0).isoformat().replace(
            "+00:00", "Z"
        )
        return _parse_hourly_payload(
            spec=spec,
            payload=payload,
            fallback_elevation_m=2000.0 if elevation_m is None else elevation_m,
            initialized_at=init_ts,
        )

    async def fetch_multi_model(
        self,
        latitude: float,
        longitude: float,
        timezone: str = "UTC",
        forecast_days: int = 15,
        elevation_m: float | None = None,
        country: str = "",
    ) -> list[OpenMeteoModelRun]:
        """Fetch all applicable NWP models for the given coordinates and country."""
        specs = select_models_for_resort(latitude, longitude, country=country)
        owns_client = self._external_client is None
        client = self._external_client or httpx.AsyncClient(timeout=self._timeout_s)
        runs: list[OpenMeteoModelRun] = []
        try:
            orig_client = self._external_client
            self._external_client = client
            try:
                for spec in specs:
                    try:
                        run = await self.fetch_model(
                            latitude=latitude,
                            longitude=longitude,
                            spec=spec,
                            timezone=timezone,
                            forecast_days=forecast_days,
                            elevation_m=elevation_m,
                        )
                        if run.hourly:
                            runs.append(run)
                        else:
                            logger.warning(
                                "Open-Meteo model %s returned no usable hours; dropping it",
                                spec.open_meteo_id,
                            )
                    except (httpx.HTTPError, ValueError, TypeError) as exc:
                        logger.warning(
                            "Open-Meteo model %s failed; dropping it: %s", spec.open_meteo_id, exc
                        )
            finally:
                self._external_client = orig_client
        finally:
            if owns_client:
                await client.aclose()
        return runs


def read_openmeteo_om_s3(
    s3_uri: str, variable_slice: tuple[slice, ...] | None = None
) -> dict[str, Any]:
    """Read an Open-Meteo `.om` file from AWS Open Data (`s3://openmeteo/...`).

    Requires optional `omfiles` (and `fsspec`/`s3fs`) packages; returns a clear
    message when optional dependencies are not installed.
    """
    try:
        import omfiles  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ImportError(
            "Optional package 'omfiles' is not installed. Install with: "
            "uv pip install omfiles fsspec s3fs"
        ) from exc

    reader = omfiles.OmFileReader.from_path(s3_uri)
    data = reader[variable_slice] if variable_slice is not None else reader[...]
    return {
        "uri": s3_uri,
        "shape": getattr(data, "shape", None),
        "data": data,
    }
