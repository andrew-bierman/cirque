"""Elevation downscaling, wet-bulb snow line, orographic enhancement, and ridge wind physics."""

from __future__ import annotations

import math
from dataclasses import dataclass

from cirque_engine.schemas import ElevationBand, ElevationBandKey


@dataclass(frozen=True, slots=True)
class DownscaledBandState:
    temp_c: float
    apparent_temp_c: float
    wet_bulb_c: float
    lapse_rate_c_per_km: float
    precip_mm: float
    orographic_factor: float
    wind_kph: float
    wind_gust_kph: float
    freezing_level_m: float
    snow_line_m: float


def wet_bulb_temp_c(temp_c: float, rh_pct: float) -> float:
    """Compute wet-bulb temperature (°C) using Stull (2011) empirical formulation."""
    if not (math.isfinite(temp_c) and math.isfinite(rh_pct)):
        raise ValueError("temp_c and rh_pct must be finite")
    rh = max(5.0, min(100.0, rh_pct))
    return (
        temp_c * math.atan(0.151977 * math.sqrt(rh + 8.313659))
        + math.atan(temp_c + rh)
        - math.atan(rh - 1.676331)
        + 0.00391838 * (rh**1.5) * math.atan(0.023101 * rh)
        - 4.686035
    )


def effective_lapse_rate_c_per_km(rh_pct: float, precip_mm: float = 0.0) -> float:
    """Blend moist (~5.7 °C/km) and dry/environmental (~8.6 °C/km) lapse rates."""
    rh = max(0.0, min(100.0, rh_pct))
    moist_weight = max(0.0, min(1.0, (rh - 50.0) / 45.0))
    if precip_mm > 0.1:
        moist_weight = max(moist_weight, 0.8)
    dry_env_lapse = 8.4
    moist_lapse = 5.7
    return round(dry_env_lapse * (1.0 - moist_weight) + moist_lapse * moist_weight, 3)


def downscale_temperature_c(
    ref_temp_c: float,
    ref_elevation_m: float,
    target_elevation_m: float,
    rh_pct: float = 80.0,
    precip_mm: float = 0.0,
) -> float:
    """Downscale air temperature from a reference NWP elevation to a mountain band."""
    lapse = effective_lapse_rate_c_per_km(rh_pct=rh_pct, precip_mm=precip_mm)
    dz_km = (target_elevation_m - ref_elevation_m) / 1000.0
    return ref_temp_c - lapse * dz_km


def freezing_and_snow_line_m(
    temp_c: float,
    rh_pct: float,
    ref_elevation_m: float,
    lapse_rate_c_per_km: float | None = None,
    nwp_freezing_level_m: float | None = None,
) -> tuple[float, float]:
    """Estimate 0 °C freezing level and wet-bulb snow line elevation (meters MSL)."""
    if not (math.isfinite(temp_c) and math.isfinite(rh_pct) and math.isfinite(ref_elevation_m)):
        raise ValueError("temp_c, rh_pct, and ref_elevation_m must be finite")
    if lapse_rate_c_per_km is not None and not math.isfinite(lapse_rate_c_per_km):
        raise ValueError("lapse_rate_c_per_km must be finite when provided")
    if nwp_freezing_level_m is not None and not math.isfinite(nwp_freezing_level_m):
        raise ValueError("nwp_freezing_level_m must be finite when provided")
    lapse = (
        effective_lapse_rate_c_per_km(rh_pct=rh_pct)
        if lapse_rate_c_per_km is None
        else lapse_rate_c_per_km
    )
    lapse = max(4.0, lapse)

    computed_freezing = ref_elevation_m + (temp_c / lapse) * 1000.0
    if nwp_freezing_level_m is not None and nwp_freezing_level_m > 0:
        freezing_level_m = 0.65 * nwp_freezing_level_m + 0.35 * computed_freezing
    else:
        freezing_level_m = computed_freezing

    tw_c = wet_bulb_temp_c(temp_c, rh_pct)
    # Evaporative cooling lowers the rain-snow transition ~100-400m below 0°C isotherm.
    temp_depression = max(0.0, temp_c - tw_c)
    snow_line_offset_m = 120.0 + (temp_depression / lapse) * 1000.0
    snow_line_m = freezing_level_m - min(650.0, snow_line_offset_m)

    return round(max(0.0, freezing_level_m), 1), round(max(0.0, snow_line_m), 1)


def orographic_precip_factor(
    ref_elevation_m: float,
    target_elevation_m: float,
    wind_kph: float,
    wind_dir_deg: float,
    aspect_deg: float | None = None,
    slope_deg: float | None = None,
) -> float:
    """Compute orographic precipitation multiplier from elevation delta and upslope flow."""
    dz_km = (target_elevation_m - ref_elevation_m) / 1000.0
    # Base orographic gradient: ~35% increase per 1000m in winter storm regimes.
    elev_term = 1.0 + 0.35 * dz_km

    # Windward alignment: wind_dir_deg is direction wind blows FROM; aspect_deg is slope facing.
    if aspect_deg is not None and wind_kph > 5.0:
        angle_rad = math.radians(wind_dir_deg - aspect_deg)
        upslope_align = math.cos(angle_rad)  # +1 on windward aspect, -1 on leeward
        slope_norm = min(1.0, (20.0 if slope_deg is None else slope_deg) / 35.0)
        wind_norm = min(1.0, wind_kph / 55.0)
        orographic_boost = 0.14 * upslope_align * slope_norm * wind_norm
    else:
        orographic_boost = 0.0

    factor = elev_term + orographic_boost
    return round(max(0.75, min(1.85, factor)), 4)


def scale_ridge_wind(
    wind_kph: float,
    gust_kph: float,
    ref_elevation_m: float,
    target_elevation_m: float,
    slope_deg: float | None = None,
    band_key: ElevationBandKey = "mid",
) -> tuple[float, float]:
    """Scale surface wind and gusts for elevation exposure and ridge acceleration."""
    dz_km = max(-1.0, (target_elevation_m - ref_elevation_m) / 1000.0)
    band_exposure = {"base": 0.94, "mid": 1.04, "summit": 1.24}[band_key]
    slope_boost = 1.0 + 0.08 * min(1.0, (20.0 if slope_deg is None else slope_deg) / 35.0)
    elev_factor = max(0.72, (1.0 + 0.28 * dz_km) * band_exposure * (0.95 + 0.05 * slope_boost))

    scaled_wind = max(0.0, wind_kph * elev_factor)
    gust_ratio = (gust_kph / wind_kph) if wind_kph > 1.0 else 1.45
    gust_ratio = max(1.15, min(2.2, gust_ratio))
    summit_gust_bump = 1.1 if band_key == "summit" else 1.0
    scaled_gust = max(scaled_wind, scaled_wind * gust_ratio * summit_gust_bump)
    return round(scaled_wind, 1), round(scaled_gust, 1)


def apparent_temperature_c(temp_c: float, wind_kph: float) -> float:
    """Compute wind chill / apparent temperature (°C) using North American wind chill index."""
    if temp_c <= 10.0 and wind_kph > 4.8:
        v_pow = wind_kph**0.16
        wc = 13.12 + 0.6215 * temp_c - 11.37 * v_pow + 0.3965 * temp_c * v_pow
        return round(wc, 1)
    return round(temp_c, 1)


def downscale_band_meteorology(
    band: ElevationBand,
    ref_elevation_m: float,
    ref_temp_c: float,
    ref_precip_mm: float,
    rh_pct: float,
    wind_kph: float,
    wind_gust_kph: float,
    wind_dir_deg: float,
    nwp_freezing_level_m: float | None = None,
) -> DownscaledBandState:
    """Downscale reference-level NWP fields to a resort elevation band."""
    lapse = effective_lapse_rate_c_per_km(rh_pct=rh_pct, precip_mm=ref_precip_mm)
    band_temp = downscale_temperature_c(
        ref_temp_c=ref_temp_c,
        ref_elevation_m=ref_elevation_m,
        target_elevation_m=band.elevation_m,
        rh_pct=rh_pct,
        precip_mm=ref_precip_mm,
    )
    oro_factor = orographic_precip_factor(
        ref_elevation_m=ref_elevation_m,
        target_elevation_m=band.elevation_m,
        wind_kph=wind_kph,
        wind_dir_deg=wind_dir_deg,
        aspect_deg=band.aspect_deg,
        slope_deg=band.slope_deg,
    )
    band_precip = max(0.0, ref_precip_mm * oro_factor)
    scaled_wind, scaled_gust = scale_ridge_wind(
        wind_kph=wind_kph,
        gust_kph=wind_gust_kph,
        ref_elevation_m=ref_elevation_m,
        target_elevation_m=band.elevation_m,
        slope_deg=band.slope_deg,
        band_key=band.key,
    )
    tw_c = wet_bulb_temp_c(band_temp, rh_pct)
    freezing_m, snow_line_m = freezing_and_snow_line_m(
        temp_c=ref_temp_c,
        rh_pct=rh_pct,
        ref_elevation_m=ref_elevation_m,
        lapse_rate_c_per_km=lapse,
        nwp_freezing_level_m=nwp_freezing_level_m,
    )
    app_temp = apparent_temperature_c(band_temp, scaled_wind)
    return DownscaledBandState(
        temp_c=round(band_temp, 2),
        apparent_temp_c=app_temp,
        wet_bulb_c=round(tw_c, 2),
        lapse_rate_c_per_km=lapse,
        precip_mm=round(band_precip, 3),
        orographic_factor=oro_factor,
        wind_kph=scaled_wind,
        wind_gust_kph=scaled_gust,
        freezing_level_m=freezing_m,
        snow_line_m=snow_line_m,
    )
