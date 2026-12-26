"""Schema parity tests against packages/contracts JSON fixtures."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from cirque_engine.resorts import default_resorts_path, get_resort, list_resorts, load_resorts
from cirque_engine.schemas import (
    AccuracyScorecard,
    AlertsResponse,
    DashboardResponse,
    ForecastResponse,
    HourlyHighlights,
    LiveVerificationBreakdown,
    LiveVerificationSummary,
    ObservationsResponse,
    Resort,
    SearchLocationResult,
    SnotelObservation,
    SummerMetrics,
    WeatherAlert,
)


def _fixtures_dir() -> Path:
    return default_resorts_path().parent


def test_resorts_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "resorts.json").read_text(encoding="utf-8"))
    resorts = [Resort.model_validate(item) for item in raw]
    assert len(resorts) >= 10
    assert load_resorts()[0].slug == "alta"
    assert get_resort("alta").nws_grid_id == "SLC/106,166"
    assert any(r.featured for r in list_resorts(featured_only=True))

    # Round-trip camelCase JSON keys match fixture keys without exclude_none
    for resort, raw_item in zip(resorts, raw, strict=True):
        assert json.loads(resort.model_dump_json(by_alias=True)) == raw_item


def test_forecast_alta_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "forecast-alta.json").read_text(encoding="utf-8"))
    forecast = ForecastResponse.model_validate(raw)
    assert forecast.resort_slug == "alta"
    assert forecast.bands.mid.snow_24h.p50_cm == 18.2
    assert forecast.bands.mid.snow_quality == "blower"

    dumped = json.loads(forecast.model_dump_json(by_alias=True))
    assert dumped == raw


def test_forecast_alta_enriched_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "forecast-alta-enriched.json").read_text(encoding="utf-8"))
    forecast = ForecastResponse.model_validate(raw)
    assert forecast.resort_slug == "alta"
    assert forecast.bands.base.hourly_highlights is None
    assert forecast.bands.mid.hourly_highlights is not None
    assert forecast.bands.mid.hourly_highlights.peak_snow_hour is not None
    assert forecast.bands.mid.hourly_highlights.peak_snow_hour.snowfall_cm == 3.2
    assert forecast.bands.mid.hourly_highlights.total_72h_snow_cm == 34.6
    assert (
        forecast.bands.mid.microclimate_note
        == "Little Cottonwood NW flow enhances dendritic snowfall at Collins Mid."
    )
    assert forecast.bands.mid.summer_metrics is None

    dumped = json.loads(forecast.model_dump_json(by_alias=True))
    assert dumped == raw


def test_band_forecast_summer_metrics_roundtrip() -> None:
    raw = json.loads((_fixtures_dir() / "forecast-alta.json").read_text(encoding="utf-8"))
    raw["bands"]["mid"]["summerMetrics"] = {
        "trailScore": 8.4,
        "lightningRisk": "moderate",
        "convectiveWindow": "13:00 - 17:00 MDT",
        "trailCondition": "Dry Alpine",
        "precip24hMm": 1.2,
        "peakGust24hKph": 34.5,
    }
    forecast = ForecastResponse.model_validate(raw)
    assert forecast.bands.mid.summer_metrics == SummerMetrics(
        trail_score=8.4,
        lightning_risk="moderate",
        convective_window="13:00 - 17:00 MDT",
        trail_condition="Dry Alpine",
        precip_24h_mm=1.2,
        peak_gust_24h_kph=34.5,
    )
    dumped = json.loads(forecast.model_dump_json(by_alias=True))
    assert dumped == raw


def test_dashboard_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "dashboard.json").read_text(encoding="utf-8"))
    dashboard = DashboardResponse.model_validate(raw)
    assert dashboard.total_resorts_tracked == 42
    assert dashboard.active_storm_count == 6
    assert dashboard.max_snow_7d_cm == 51.0
    assert dashboard.top_resort_slug == "alta"
    assert dashboard.leaders[0].slug == "alta"

    dumped = json.loads(dashboard.model_dump_json(by_alias=True))
    assert dumped == raw


def test_live_verification_summary_fixture_parity() -> None:
    raw = json.loads(
        (_fixtures_dir() / "live-verification-summary.json").read_text(encoding="utf-8")
    )
    summary = LiveVerificationSummary.model_validate(raw)
    assert summary.sample_count == 148
    assert summary.source == "d1"
    assert summary.models[0].model_id == "cirque"
    assert summary.models[0].coverage_80pct == 0.81
    assert summary.models[1].coverage_80pct is None
    assert summary.regions is None
    assert summary.edge_models is None

    dumped = json.loads(summary.model_dump_json(by_alias=True))
    assert dumped == raw


def test_live_verification_summary_with_breakdowns_roundtrip() -> None:
    summary = LiveVerificationSummary(
        sample_count=50,
        last_verified_at=None,
        source="empty",
        models=[],
        regions=[
            LiveVerificationBreakdown(
                key="US",
                label="United States",
                sample_count=50,
                mae_cm=3.1,
                crps_cm=2.2,
                coverage_80pct=0.82,
                brier_12in=0.03,
            )
        ],
        edge_models=[
            LiveVerificationBreakdown(
                key="cirque-3.2-global-residual",
                label="Cirque-3.2 Global Residual",
                sample_count=50,
                mae_cm=4.71,
                crps_cm=3.12,
                coverage_80pct=0.813,
                brier_12in=0.0345,
            )
        ],
    )
    dumped = json.loads(summary.model_dump_json(by_alias=True))
    assert dumped["lastVerifiedAt"] is None
    assert dumped["regions"][0]["coverage80pct"] == 0.82
    assert dumped["edgeModels"][0]["brier12in"] == 0.0345
    assert LiveVerificationSummary.model_validate(dumped) == summary


def test_alerts_and_search_schemas_roundtrip() -> None:
    alerts = AlertsResponse(
        resort_slug="alta",
        resort_name="Alta Ski Area",
        alerts=[
            WeatherAlert(
                id="nws-slc-001",
                event="Winter Storm Warning",
                severity="severe",
                headline="Heavy mountain snow expected above 7,500 ft",
                description="12 to 24 inches possible in Little Cottonwood Canyon.",
                starts_at="2026-12-10T00:00:00Z",
                expires_at="2026-12-11T12:00:00Z",
                source="NOAA NWS",
            )
        ],
        updated_at="2026-12-10T05:00:00Z",
    )
    alerts_dumped = json.loads(alerts.model_dump_json(by_alias=True))
    assert alerts_dumped["resortSlug"] == "alta"
    assert alerts_dumped["alerts"][0]["startsAt"] == "2026-12-10T00:00:00Z"
    assert AlertsResponse.model_validate(alerts_dumped) == alerts

    curated = SearchLocationResult(
        slug="alta",
        name="Alta Ski Area",
        region="Utah Wasatch",
        country="US",
        latitude=40.5884,
        longitude=-111.6386,
        elevation_m=2945.0,
        timezone="America/Denver",
        is_curated=True,
    )
    curated_dumped = json.loads(curated.model_dump_json(by_alias=True))
    assert curated_dumped["slug"] == "alta"
    assert curated_dumped["elevationM"] == 2945.0
    assert curated_dumped["isCurated"] is True
    assert SearchLocationResult.model_validate(curated_dumped) == curated

    custom_point = SearchLocationResult(
        name="Mount Superior",
        region="Utah",
        country="US",
        latitude=40.591,
        longitude=-111.671,
        elevation_m=3362.0,
        timezone="America/Denver",
        is_curated=False,
    )
    point_dumped = json.loads(custom_point.model_dump_json(by_alias=True))
    assert "slug" not in point_dumped
    assert SearchLocationResult.model_validate(point_dumped) == custom_point


def test_extra_forbid_enforced_on_new_contracts() -> None:
    raw = json.loads((_fixtures_dir() / "dashboard.json").read_text(encoding="utf-8"))
    raw["unexpectedField"] = True
    with pytest.raises(ValidationError):
        DashboardResponse.model_validate(raw)

    enriched = json.loads(
        (_fixtures_dir() / "forecast-alta-enriched.json").read_text(encoding="utf-8")
    )
    enriched["bands"]["mid"]["unknownKey"] = 123
    with pytest.raises(ValidationError):
        ForecastResponse.model_validate(enriched)


def test_nullable_required_vs_optional_serialization() -> None:
    # Required .nullable() fields must serialize as JSON null and fail validation when omitted
    highlights = HourlyHighlights(
        peak_snow_hour=None,
        peak_gust_hour=None,
        min_temp_c=-12.0,
        max_temp_c=-4.0,
        min_snow_line_m=None,
        max_snow_line_m=None,
        total_24h_snow_cm=0.0,
        total_72h_snow_cm=0.0,
        total_7d_snow_cm=0.0,
    )
    hl_dumped = json.loads(highlights.model_dump_json(by_alias=True))
    assert hl_dumped["peakSnowHour"] is None
    assert hl_dumped["peakGustHour"] is None
    assert hl_dumped["minSnowLineM"] is None
    assert hl_dumped["maxSnowLineM"] is None
    assert HourlyHighlights.model_validate(hl_dumped) == highlights

    hl_missing = dict(hl_dumped)
    del hl_missing["peakSnowHour"]
    with pytest.raises(ValidationError):
        HourlyHighlights.model_validate(hl_missing)

    dashboard = DashboardResponse(
        generated_at="2026-12-10T05:00:00Z",
        engine_version="0.10.4",
        ml_model_version="cirque-3.2-global-residual",
        leaders=[],
        total_resorts_tracked=0,
        active_storm_count=0,
        max_snow_7d_cm=0.0,
        top_resort_slug=None,
        summary_headline="No active storms.",
    )
    dash_dumped = json.loads(dashboard.model_dump_json(by_alias=True))
    assert "topResortSlug" in dash_dumped
    assert dash_dumped["topResortSlug"] is None
    assert DashboardResponse.model_validate(dash_dumped) == dashboard

    dash_missing = dict(dash_dumped)
    del dash_missing["topResortSlug"]
    with pytest.raises(ValidationError):
        DashboardResponse.model_validate(dash_missing)

    breakdown = LiveVerificationBreakdown(
        key="JP",
        label="Japan",
        sample_count=0,
        mae_cm=0.0,
        crps_cm=0.0,
        coverage_80pct=None,
        brier_12in=0.0,
    )
    bd_dumped = json.loads(breakdown.model_dump_json(by_alias=True))
    assert "coverage80pct" in bd_dumped
    assert bd_dumped["coverage80pct"] is None
    assert LiveVerificationBreakdown.model_validate(bd_dumped) == breakdown

    bd_missing = dict(bd_dumped)
    del bd_missing["coverage80pct"]
    with pytest.raises(ValidationError):
        LiveVerificationBreakdown.model_validate(bd_missing)

    # Optional .optional() fields omit None keys on serialization
    obs_no_density = SnotelObservation(
        station_id="1308:UT:SNTL",
        station_name="Atwater (LCC)",
        network="SNOTEL",
        elevation_m=2667,
        observed_at="2026-12-10T05:00:00Z",
        snow_depth_cm=142.0,
        swe_mm=340.0,
        snow_24h_cm=16.5,
        snow_72h_cm=31.0,
        temp_c=-7.4,
        density_pct=None,
    )
    obs_dumped = json.loads(obs_no_density.model_dump_json(by_alias=True))
    assert "densityPct" not in obs_dumped
    assert SnotelObservation.model_validate(obs_dumped) == obs_no_density


def test_accuracy_scorecard_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "accuracy-scorecard.json").read_text(encoding="utf-8"))
    scorecard = AccuracyScorecard.model_validate(raw)
    assert scorecard.powder_bench_compatible is True
    assert scorecard.models[0].model_id == "cirque_ml_v1"

    dumped = json.loads(scorecard.model_dump_json(by_alias=True))
    assert dumped == raw


def test_observations_schema_camel_case() -> None:
    obs = ObservationsResponse(
        resort_slug="alta",
        resort_name="Alta Ski Area",
        stations=[
            SnotelObservation(
                station_id="1308:UT:SNTL",
                station_name="Atwater (LCC)",
                network="SNOTEL",
                elevation_m=2667,
                observed_at="2026-12-10T05:00:00Z",
                snow_depth_cm=142.0,
                swe_mm=340.0,
                snow_24h_cm=16.5,
                snow_72h_cm=31.0,
                temp_c=-7.4,
                density_pct=8.4,
            )
        ],
        updated_at="2026-12-10T05:05:00Z",
    )
    dumped = obs.model_dump(by_alias=True)
    assert dumped["resortSlug"] == "alta"
    assert dumped["stations"][0]["snow24hCm"] == 16.5
    assert ObservationsResponse.model_validate(dumped) == obs


def test_get_resort_unknown_raises() -> None:
    with pytest.raises(KeyError):
        get_resort("non-existent-resort")


def test_optional_source_status_fields_roundtrip() -> None:
    station = {
        "stationId": "628:UT:SNTL",
        "stationName": "Mill-D North",
        "network": "SNOTEL",
        "elevationM": 2733,
        "observedAt": "2026-12-10T05:00:00Z",
        "snowDepthCm": 80,
        "sweMm": 0,
        "snow24hCm": 0,
        "snow72hCm": 4,
        "tempC": -6,
        "missing": ["sweMm"],
    }
    observations = {
        "resortSlug": "alta",
        "resortName": "Alta Ski Area",
        "stations": [station],
        "updatedAt": "2026-12-10T05:00:00Z",
        "unavailableStations": [{"stationId": "766:UT:SNTL", "stationName": "Snowbird"}],
    }
    parsed = ObservationsResponse.model_validate(observations)
    assert json.loads(parsed.model_dump_json(by_alias=True)) == observations

    alerts = {
        "resortSlug": "alta",
        "resortName": "Alta Ski Area",
        "alerts": [],
        "updatedAt": "2026-12-10T05:00:00Z",
        "status": "unavailable",
    }
    assert (
        json.loads(AlertsResponse.model_validate(alerts).model_dump_json(by_alias=True)) == alerts
    )
    with pytest.raises(ValidationError):
        AlertsResponse.model_validate({**alerts, "status": "fine"})

    del alerts["status"]
    assert (
        json.loads(AlertsResponse.model_validate(alerts).model_dump_json(by_alias=True)) == alerts
    )
