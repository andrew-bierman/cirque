"""Schema parity tests against packages/contracts JSON fixtures."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from cirque_engine.resorts import default_resorts_path, get_resort, list_resorts, load_resorts
from cirque_engine.schemas import (
    AccuracyScorecard,
    ForecastResponse,
    ObservationsResponse,
    Resort,
    SnotelObservation,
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

    # Round-trip camelCase JSON keys match fixture keys
    dumped = [r.model_dump(by_alias=True, exclude_none=True) for r in resorts]
    assert dumped[0]["primaryAspect"] == raw[0]["primaryAspect"]
    assert dumped[0]["bands"]["mid"]["elevationM"] == raw[0]["bands"]["mid"]["elevationM"]


def test_forecast_alta_fixture_parity() -> None:
    raw = json.loads((_fixtures_dir() / "forecast-alta.json").read_text(encoding="utf-8"))
    forecast = ForecastResponse.model_validate(raw)
    assert forecast.resort_slug == "alta"
    assert forecast.bands.mid.snow_24h.p50_cm == 18.2
    assert forecast.bands.mid.snow_quality == "blower"

    dumped = json.loads(forecast.model_dump_json(by_alias=True))
    assert dumped == raw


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
