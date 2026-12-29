"""Edge-case unit tests for SNOTEL, NWS, and HTTP ingest helpers."""

from __future__ import annotations

import math
from typing import Any

import httpx
import pytest

from cirque_engine.ingest._http import get_json
from cirque_engine.ingest.nws import NwsClient, _parse_wind_kph
from cirque_engine.ingest.snotel import (
    MAX_VALID_TOBS_F,
    MIN_VALID_DEPTH_IN,
    MIN_VALID_TOBS_F,
    SnotelClient,
    _extract_element_series,
    _observed_at_utc,
    _snow_delta_cm,
)
from cirque_engine.schemas import ElevationBand, Resort, ResortBands, StationRef


def _make_resort(*, country: str = "US", nws_grid_id: str | None = "SLC/100,175") -> Resort:
    band_base = ElevationBand(
        key="base", label="Base", elevation_m=2600.0, elevation_ft=8530.0, aspect_deg=330.0
    )
    band_mid = ElevationBand(
        key="mid", label="Mid", elevation_m=2950.0, elevation_ft=9678.0, aspect_deg=330.0
    )
    band_sum = ElevationBand(
        key="summit", label="Summit", elevation_m=3350.0, elevation_ft=10991.0, aspect_deg=330.0
    )
    return Resort(
        slug="test-resort",
        name="Test Resort",
        region="Wasatch",
        country=country,
        latitude=40.59,
        longitude=-111.63,
        timezone="America/Denver",
        primary_aspect="NW",
        nws_grid_id=nws_grid_id,
        bands=ResortBands(base=band_base, mid=band_mid, summit=band_sum),
        stations=[
            StationRef(
                station_id="1308:UT:SNTL",
                name="Atwater",
                network="SNOTEL",
                elevation_m=2667.0,
                latitude=40.59,
                longitude=-111.64,
            ),
            StationRef(
                station_id="NON_SNTL",
                name="Other",
                network="MESOWEST",
                elevation_m=2700.0,
                latitude=40.59,
                longitude=-111.64,
            ),
        ],
    )


def test_extract_element_series_filters_sentinels_and_non_finite() -> None:
    payload: dict[str, Any] = {
        "data": [
            {
                "stationElement": {"elementCode": "SNWD"},
                "values": [
                    {"date": "2026-12-28 00:00", "value": None},
                    {"date": "2026-12-28 01:00", "value": True},
                    {"date": "2026-12-28 02:00", "value": -9999},
                    {"date": "2026-12-28 03:00", "value": math.nan},
                    {"date": "2026-12-28 04:00", "value": "bad"},
                    {"date": "2026-12-28 05:00", "value": 42.5},
                ],
            },
            {
                "stationElement": {"elementCode": "TOBS"},
                "values": [
                    {"date": "2026-12-28 04:00", "value": -120.0},
                    {"date": "2026-12-28 05:00", "value": 150.0},
                    {"date": "2026-12-28 06:00", "value": 24.0},
                ],
            },
        ]
    }
    assert _extract_element_series(payload, "SNWD", min_valid=MIN_VALID_DEPTH_IN) == [
        ("2026-12-28 05:00", 42.5)
    ]
    assert _extract_element_series(
        payload, "TOBS", min_valid=MIN_VALID_TOBS_F, max_valid=MAX_VALID_TOBS_F
    ) == [("2026-12-28 06:00", 24.0)]
    assert _extract_element_series(payload, "WTEQ") == []


def test_snow_delta_cm_handles_empty_short_gaps_and_unparseable_timestamps() -> None:
    assert _snow_delta_cm([], hours=24) == 0.0
    assert _snow_delta_cm([("2026-12-29 12:00", 40.0)], hours=24) == 0.0

    # Exact 24h match
    series = [
        ("2026-12-28 12:00", 30.0),
        ("2026-12-29 12:00", 40.0),
    ]
    assert _snow_delta_cm(series, hours=24) == pytest.approx(25.4)

    # Gap exceeds tolerance_hours -> 0.0 instead of misleading delta
    stale = [
        ("2026-12-20 12:00", 10.0),
        ("2026-12-29 12:00", 40.0),
    ]
    assert _snow_delta_cm(stale, hours=24, tolerance_hours=6.0) == 0.0

    # Unparseable latest timestamp falls back to index offset
    unparseable = [("bad-ts-1", 20.0), ("bad-ts-2", 25.0)]
    assert _snow_delta_cm(unparseable, hours=24) == pytest.approx(12.7)


def test_observed_at_utc_timezone_offsets() -> None:
    assert _observed_at_utc("2026-12-29 12:00", "1308:UT:SNTL") == "2026-12-29T20:00:00Z"
    assert _observed_at_utc("2026-12-29 12:00", "1091:AK:SNTL") == "2026-12-29T21:00:00Z"
    assert _observed_at_utc("not-a-timestamp", "1308:UT:SNTL") == "not-a-timestamp"


def test_snotel_parse_observations_skips_empty_and_computes_density() -> None:
    resort = _make_resort()
    client = SnotelClient()
    assert client.parse_observations(resort.stations, []) == []

    raw = [
        {
            "stationTriplet": "1308:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [{"date": "2026-12-29 12:00", "value": 40.0}],
                },
                {
                    "stationElement": {"elementCode": "WTEQ"},
                    "values": [{"date": "2026-12-29 12:00", "value": 10.0}],
                },
                {
                    "stationElement": {"elementCode": "TOBS"},
                    "values": [{"date": "2026-12-29 12:00", "value": 14.0}],
                },
            ],
        }
    ]
    obs = client.parse_observations(resort.stations, raw)
    assert len(obs) == 1
    assert obs[0].station_id == "1308:UT:SNTL"
    assert obs[0].snow_depth_cm == pytest.approx(101.6, abs=0.1)
    assert obs[0].swe_mm == pytest.approx(254.0, abs=0.1)
    assert obs[0].temp_c == pytest.approx(-10.0, abs=0.1)
    assert obs[0].density_pct == pytest.approx(25.0, abs=0.1)


def test_nws_parse_wind_kph_units_and_ranges() -> None:
    assert _parse_wind_kph("") == 0.0
    assert _parse_wind_kph("calm") == 0.0
    assert _parse_wind_kph("10 to 20 mph") == pytest.approx(24.1, abs=0.1)
    assert _parse_wind_kph("30 km/h") == 30.0
    assert _parse_wind_kph("20 kts") == pytest.approx(37.0, abs=0.1)
    assert _parse_wind_kph("10 m/s") == 36.0


@pytest.mark.asyncio
async def test_nws_client_non_us_and_grid_shortcut() -> None:
    ca_resort = _make_resort(country="CA")
    us_resort = _make_resort(country="US", nws_grid_id="SLC/100,175")
    client = NwsClient()
    assert await client.resolve_grid_hourly_url(ca_resort) is None
    assert await client.fetch_hourly_baseline(ca_resort) == []
    assert (
        await client.resolve_grid_hourly_url(us_resort)
        == "https://api.weather.gov/gridpoints/SLC/100,175/forecast/hourly"
    )


@pytest.mark.asyncio
async def test_get_json_retries_and_error_handling() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if request.url.path == "/flaky":
            if attempts == 1:
                return httpx.Response(503, text="unavailable")
            return httpx.Response(200, json={"ok": True})
        if request.url.path == "/bad-json":
            return httpx.Response(200, text="<html>not json</html>")
        return httpx.Response(404, text="missing")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport, base_url="https://example.test") as client:
        with pytest.raises(ValueError, match="retries"):
            await get_json(client, "https://example.test/flaky", retries=-1)

        data = await get_json(client, "https://example.test/flaky", retries=1, backoff_s=0.0)
        assert data == {"ok": True}
        assert attempts == 2

        with pytest.raises(ValueError, match="example.test"):
            await get_json(client, "https://example.test/bad-json", retries=0)

        with pytest.raises(httpx.HTTPStatusError):
            await get_json(client, "https://example.test/missing", retries=1, backoff_s=0.0)
