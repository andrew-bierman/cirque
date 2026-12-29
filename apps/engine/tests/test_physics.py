"""Tests for mountain meteorology physics: lapse rates, snow line, orography, and SLR."""

from __future__ import annotations

import math

import pytest

from cirque_engine.physics.elevation import (
    downscale_band_meteorology,
    downscale_temperature_c,
    effective_lapse_rate_c_per_km,
    freezing_and_snow_line_m,
    orographic_precip_factor,
    scale_ridge_wind,
    wet_bulb_temp_c,
)
from cirque_engine.physics.snow_quality import (
    classify_snow_quality,
    compute_powder_score,
    compute_wind_hold_risk,
    kuchera_slr,
)
from cirque_engine.resorts import get_resort


def test_moist_vs_dry_lapse_rate_and_downscaling() -> None:
    moist = effective_lapse_rate_c_per_km(rh_pct=95.0, precip_mm=2.0)
    dry = effective_lapse_rate_c_per_km(rh_pct=35.0, precip_mm=0.0)
    assert moist < dry
    assert 5.5 <= moist <= 6.2
    assert dry >= 8.0

    t_summit = downscale_temperature_c(
        ref_temp_c=-4.0,
        ref_elevation_m=2600.0,
        target_elevation_m=3374.0,
        rh_pct=92.0,
        precip_mm=1.5,
    )
    assert t_summit < -8.0


def test_wet_bulb_and_snow_line_below_freezing_level() -> None:
    tw_dry = wet_bulb_temp_c(temp_c=1.5, rh_pct=45.0)
    tw_wet = wet_bulb_temp_c(temp_c=1.5, rh_pct=98.0)
    assert tw_dry < tw_wet < 1.5

    freezing_m, snow_line_m = freezing_and_snow_line_m(
        temp_c=2.0,
        rh_pct=60.0,
        ref_elevation_m=2000.0,
    )
    assert snow_line_m < freezing_m


def test_orographic_precip_and_ridge_wind() -> None:
    windward = orographic_precip_factor(
        ref_elevation_m=2600.0,
        target_elevation_m=3374.0,
        wind_kph=40.0,
        wind_dir_deg=330.0,
        aspect_deg=330.0,
        slope_deg=30.0,
    )
    leeward = orographic_precip_factor(
        ref_elevation_m=2600.0,
        target_elevation_m=3374.0,
        wind_kph=40.0,
        wind_dir_deg=150.0,
        aspect_deg=330.0,
        slope_deg=30.0,
    )
    assert windward > leeward > 1.0

    w_base, g_base = scale_ridge_wind(20.0, 30.0, 2600.0, 2600.0, slope_deg=18.0, band_key="base")
    w_sum, g_sum = scale_ridge_wind(20.0, 30.0, 2600.0, 3374.0, slope_deg=31.0, band_key="summit")
    assert w_sum > w_base
    assert g_sum > g_base


def test_downscale_band_meteorology_alta() -> None:
    alta = get_resort("alta")
    mid = downscale_band_meteorology(
        band=alta.bands.mid,
        ref_elevation_m=alta.bands.base.elevation_m,
        ref_temp_c=-6.0,
        ref_precip_mm=2.0,
        rh_pct=92.0,
        wind_kph=22.0,
        wind_gust_kph=34.0,
        wind_dir_deg=315.0,
    )
    assert mid.temp_c < -6.0
    assert mid.precip_mm > 2.0
    assert mid.snow_line_m <= mid.freezing_level_m


def test_kuchera_slr_and_snow_quality_classification() -> None:
    slr_dendritic = kuchera_slr(temp_c=-13.0, rh_pct=92.0, wind_kph=12.0, temp_500hpa_proxy_c=-28.0)
    slr_windy = kuchera_slr(temp_c=-13.0, rh_pct=92.0, wind_kph=50.0, temp_500hpa_proxy_c=-28.0)
    slr_warm = kuchera_slr(temp_c=3.0, rh_pct=90.0, wind_kph=15.0)
    assert slr_dendritic > 15.0
    assert slr_dendritic > slr_windy
    assert slr_warm == 0.0

    assert classify_snow_quality(-12.0, 15.5, 18.0, precip_mm=2.0, snowfall_cm=3.1) == "blower"
    assert classify_snow_quality(-4.5, 11.5, 20.0, precip_mm=1.5, snowfall_cm=1.7) == "dry_powder"
    assert classify_snow_quality(0.8, 6.5, 15.0, precip_mm=2.0, snowfall_cm=1.3) == "wet_heavy"
    assert (
        classify_snow_quality(
            1.6, 2.0, 15.0, precip_mm=2.0, snowfall_cm=0.4, elevation_m=1500, snow_line_m=1700
        )
        == "mixed_rain_snow"
    )
    assert (
        classify_snow_quality(-8.0, 13.0, 52.0, precip_mm=1.5, snowfall_cm=1.9)
        == "wind_affected"
    )
    assert (
        classify_snow_quality(-4.0, 11.0, 12.0, precip_mm=0.0, snowfall_cm=0.0)
        == "packed_powder"
    )
    assert classify_snow_quality(2.0, 0.0, 12.0, precip_mm=0.0, snowfall_cm=0.0) == "dry"

    assert compute_powder_score(24.0, 15.0, 18.0, "blower") >= 8.5
    assert compute_wind_hold_risk(70.0, 95.0) == "high"
    assert compute_wind_hold_risk(20.0, 32.0) == "low"


def test_physics_rejects_non_finite_inputs() -> None:
    with pytest.raises(ValueError, match="finite"):
        kuchera_slr(math.nan, 85.0, 15.0)
    with pytest.raises(ValueError, match="finite"):
        freezing_and_snow_line_m(math.nan, 85.0, 2500.0)
    with pytest.raises(ValueError, match="finite"):
        wet_bulb_temp_c(math.inf, 85.0)
    with pytest.raises(ValueError, match="finite"):
        classify_snow_quality(math.nan, 12.0, 15.0, precip_mm=1.0, snowfall_cm=1.2)
    with pytest.raises(ValueError, match="finite"):
        classify_snow_quality(-5.0, math.inf, 15.0, elevation_m=math.nan, snow_line_m=2000.0)
    with pytest.raises(ValueError, match="finite"):
        compute_powder_score(math.nan, 12.0, 15.0, "dry_powder")
    with pytest.raises(ValueError, match="finite"):
        compute_powder_score(20.0, 12.0, math.nan, "dry_powder")
    with pytest.raises(ValueError, match="finite"):
        compute_wind_hold_risk(math.nan, 30.0)
    with pytest.raises(ValueError, match="finite"):
        compute_wind_hold_risk(20.0, math.inf)


def test_snow_quality_and_powder_score_boundaries() -> None:
    assert compute_wind_hold_risk(42.0, 50.0) == "moderate"
    assert compute_wind_hold_risk(30.0, 62.0) == "moderate"
    assert compute_wind_hold_risk(65.0, 70.0) == "high"
    assert compute_wind_hold_risk(35.0, 90.0) == "high"
    assert compute_powder_score(0.0, 5.0, 80.0, "mixed_rain_snow") == 0.0
    assert compute_powder_score(60.0, 20.0, 5.0, "blower") == 10.0
    assert kuchera_slr(temp_c=-30.0, rh_pct=85.0, wind_kph=10.0) >= 10.0
