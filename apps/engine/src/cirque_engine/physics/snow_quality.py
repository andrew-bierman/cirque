"""Kuchera/Roebber-style physics SLR baseline, snow quality classification, and powder score."""

from __future__ import annotations

import math

from cirque_engine.physics.elevation import wet_bulb_temp_c
from cirque_engine.schemas import SnowQuality, WindHoldRisk


def _require_finite(value: float, name: str) -> float:
    if isinstance(value, bool) or not math.isfinite(value):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return float(value)


def kuchera_slr(
    temp_c: float,
    rh_pct: float = 85.0,
    wind_kph: float = 15.0,
    temp_500hpa_proxy_c: float | None = None,
) -> float:
    """Estimate Snow-to-Liquid Ratio (SLR) using Kuchera/Roebber mountain physics.

    Peak SLR occurs in the dendritic growth zone (-12 °C to -18 °C) under light winds
    and high relative humidity, dropping near 0 above +1.8 °C wet-bulb and compacting
    under high winds (>35 kph).
    """
    t_val = _require_finite(temp_c, "temp_c")
    rh_val = _require_finite(rh_pct, "rh_pct")
    wind_val = _require_finite(wind_kph, "wind_kph")
    t500_val = (
        _require_finite(temp_500hpa_proxy_c, "temp_500hpa_proxy_c")
        if temp_500hpa_proxy_c is not None
        else None
    )

    tw_c = wet_bulb_temp_c(t_val, rh_val)
    if tw_c >= 1.8:
        return 0.0

    # Base thermal curve inspired by Kuchera (max T in column) & Roebber dendritic peak
    if tw_c > 0.0:
        # Transition rain/snow mix zone: 0 -> +1.8 °C drops from ~7:1 to 0
        base_slr = 7.0 * max(0.0, 1.0 - tw_c / 1.8)
    elif tw_c >= -3.0:
        base_slr = 8.0 + (-tw_c) * 1.1  # 8.0 to 11.3
    elif tw_c >= -12.0:
        base_slr = 11.3 + (-tw_c - 3.0) * 0.58  # 11.3 to 16.5
    elif tw_c >= -18.0:
        # Dendritic growth zone peak
        base_slr = 16.5 + (-tw_c - 12.0) * 0.25  # 16.5 to 18.0
    else:
        # Very cold crystal columns/plates break down slightly
        base_slr = max(11.5, 18.0 - (-tw_c - 18.0) * 0.35)

    # Mid-level cold air aloft (500 hPa proxy) favors dendritic lift if <= -24 °C
    if t500_val is not None and t500_val < -22.0 and tw_c <= -1.0:
        aloft_boost = min(1.5, (-22.0 - t500_val) * 0.12)
        base_slr += aloft_boost

    # Humidity boost for sustained supersaturated crystal growth vs dry sublimation
    rh_factor = 0.90 + 0.14 * max(0.0, min(1.0, (rh_val - 55.0) / 45.0))

    # Wind compaction / crystal fracturing above 25 kph
    if wind_val <= 20.0:
        wind_factor = 1.0
    elif wind_val <= 55.0:
        wind_factor = 1.0 - 0.28 * ((wind_val - 20.0) / 35.0)
    else:
        wind_factor = 0.72

    slr = base_slr * rh_factor * wind_factor
    return round(max(0.0, min(25.0, slr)), 2)


def classify_snow_quality(
    temp_c: float,
    slr: float,
    wind_kph: float,
    precip_mm: float = 0.0,
    snowfall_cm: float = 0.0,
    elevation_m: float | None = None,
    snow_line_m: float | None = None,
) -> SnowQuality:
    """Classify snow quality into the Cirque contract SnowQuality enum."""
    temp_val = _require_finite(temp_c, "temp_c")
    slr_val = _require_finite(slr, "slr")
    wind_val = _require_finite(wind_kph, "wind_kph")
    precip_val = _require_finite(precip_mm, "precip_mm")
    snowfall_val = _require_finite(snowfall_cm, "snowfall_cm")
    elev_val = _require_finite(elevation_m, "elevation_m") if elevation_m is not None else None
    snow_line_val = (
        _require_finite(snow_line_m, "snow_line_m") if snow_line_m is not None else None
    )

    # Check rain/snow mix first when warm or below snow line with active precip
    below_snow_line = (
        elev_val is not None
        and snow_line_val is not None
        and elev_val < snow_line_val - 60.0
    )
    if precip_val > 0.05 and (temp_val > 1.2 or below_snow_line):
        if snowfall_val > 0.05 or temp_val <= 2.5:
            return "mixed_rain_snow"
        return "wet_heavy"

    if precip_val <= 0.05 and snowfall_val <= 0.05:
        if wind_val >= 48.0:
            return "wind_affected"
        if temp_val <= -3.0:
            return "packed_powder"
        return "dry"

    if wind_val >= 45.0:
        return "wind_affected"
    if temp_val > 0.3 or (slr_val > 0.0 and slr_val < 8.5):
        return "wet_heavy"
    if slr_val >= 13.8 and temp_val <= -6.5 and wind_val < 40.0:
        return "blower"
    if slr_val >= 10.5 and temp_val <= -2.0:
        return "dry_powder"
    return "packed_powder"


def compute_powder_score(
    snow_24h_cm: float,
    avg_slr: float,
    wind_kph: float,
    snow_quality: SnowQuality,
) -> float:
    """Compute a 0-10 skier powder score balancing depth, lightness, and wind."""
    snow_val = _require_finite(snow_24h_cm, "snow_24h_cm")
    slr_val = _require_finite(avg_slr, "avg_slr")
    wind_val = _require_finite(wind_kph, "wind_kph")
    depth_component = min(6.5, (max(0.0, snow_val) / 25.0) * 6.5)
    slr_component = min(2.5, max(0.0, (slr_val - 7.0) / 9.0) * 2.5)
    quality_bonus = {
        "blower": 1.2,
        "dry_powder": 0.9,
        "packed_powder": 0.3,
        "wind_affected": -0.7,
        "wet_heavy": -0.9,
        "mixed_rain_snow": -2.0,
        "dry": 0.0,
    }[snow_quality]
    wind_penalty = max(0.0, (wind_val - 35.0) / 30.0) * 1.6
    score = depth_component + slr_component + quality_bonus - wind_penalty
    return round(max(0.0, min(10.0, score)), 1)


def compute_wind_hold_risk(summit_wind_kph: float, summit_gust_kph: float) -> WindHoldRisk:
    """Estimate lift wind-hold risk from summit sustained wind and gusts."""
    wind_val = _require_finite(summit_wind_kph, "summit_wind_kph")
    gust_val = _require_finite(summit_gust_kph, "summit_gust_kph")
    if wind_val >= 65.0 or gust_val >= 90.0:
        return "high"
    if wind_val >= 42.0 or gust_val >= 62.0:
        return "moderate"
    return "low"
