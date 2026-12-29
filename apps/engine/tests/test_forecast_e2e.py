"""Offline end-to-end tests for the Python forecast path, CLI, and ingest degradation.

All upstream services (Open-Meteo, USDA AWDB SNOTEL, api.weather.gov) are replaced with
``httpx.MockTransport`` handlers; nothing here touches the network.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from typer.testing import CliRunner

import cirque_engine.cli as cli_module
import cirque_engine.forecast as forecast_module
from cirque_engine.cli import app
from cirque_engine.forecast import (
    WeightsLoadError,
    anchor_runs_to_now,
    generate_resort_forecast,
    load_ml_artifacts,
)
from cirque_engine.ingest import _http as ingest_http
from cirque_engine.ingest.historical import (
    HistoricalStation,
    build_storm_rows,
    fetch_and_write_historical_storms,
)
from cirque_engine.ingest.open_meteo import (
    HOURLY_VARIABLES,
    MODEL_CATALOG,
    OpenMeteoClient,
    _parse_hourly_payload,
)
from cirque_engine.ingest.snotel import SnotelClient
from cirque_engine.ml.bias_blend import default_bias_blend_config
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.resorts import default_resorts_path, get_resort
from cirque_engine.schemas import ForecastResponse, Resort, SnowRange, StationRef

DENVER = ZoneInfo("America/Denver")
NOW = datetime(2026, 1, 10, 6, 10, tzinfo=DENVER)
MIDNIGHT = datetime(2026, 1, 10, 0, 0)
N_HOURS = 72
CONUS_MODELS = ["ecmwf_ifs", "ecmwf_aifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"]

Handler = Callable[[httpx.Request], httpx.Response]


@pytest.fixture(autouse=True)
def _no_retry_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ingest_http, "DEFAULT_BACKOFF_S", 0.0)


@pytest.fixture
def alta() -> Resort:
    return get_resort("alta")


def _open_meteo_payload(model: str) -> dict[str, Any]:
    """72 hourly points from local midnight, with a 1 mm/h snow band over hours 6-29."""
    scale = {"ncep_hrrr_conus": 1.1, "gfs_seamless": 0.8}.get(model, 1.0)
    times = [(MIDNIGHT + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(N_HOURS)]
    wet = [6 <= h < 30 for h in range(N_HOURS)]
    series: dict[str, list[Any]] = {
        "time": times,
        "temperature_2m": [-8.0] * N_HOURS,
        "relative_humidity_2m": [90.0] * N_HOURS,
        "apparent_temperature": [-13.0] * N_HOURS,
        "precipitation": [round(1.0 * scale, 2) if w else 0.0 for w in wet],
        "snowfall": [round(1.2 * scale, 2) if w else 0.0 for w in wet],
        "precipitation_probability": [90.0 if w else 10.0 for w in wet],
        "cloud_cover": [100.0 if w else 30.0 for w in wet],
        "visibility": [800.0 if w else 20000.0 for w in wet],
        "wind_speed_10m": [20.0] * N_HOURS,
        "wind_gusts_10m": [32.0] * N_HOURS,
        "wind_direction_10m": [300.0] * N_HOURS,
        "freezing_level_height": [1500.0] * N_HOURS,
        "temperature_500hPa": [-28.0] * N_HOURS,
    }
    assert set(series) == {"time", *HOURLY_VARIABLES}
    return {"elevation": 2600.0, "hourly": series}


def _snotel_payload(resort: Resort) -> list[dict[str, Any]]:
    hours = [f"2026-01-{7 + h // 24:02d} {h % 24:02d}:00" for h in range(73)]
    return [
        {
            "stationTriplet": ref.station_id,
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [{"date": d, "value": 60.0 + i * 0.1} for i, d in enumerate(hours)],
                },
                {
                    "stationElement": {"elementCode": "WTEQ"},
                    "values": [{"date": d, "value": 15.0} for d in hours],
                },
                {
                    "stationElement": {"elementCode": "TOBS"},
                    "values": [{"date": d, "value": 14.0} for d in hours],
                },
            ],
        }
        for ref in resort.stations
        if ref.network == "SNOTEL"
    ]


def _nws_payload() -> dict[str, Any]:
    return {
        "properties": {
            "periods": [
                {
                    "startTime": "2026-01-10T06:00:00-07:00",
                    "temperature": 18,
                    "temperatureUnit": "F",
                    "windSpeed": "10 to 15 mph",
                    "probabilityOfPrecipitation": {"value": 80},
                    "shortForecast": "Snow",
                }
            ]
        }
    }


class Upstream:
    """Routable fake of every upstream host, recording the requests it served."""

    def __init__(self, resort: Resort, open_meteo: Handler | None = None) -> None:
        self.resort = resort
        self.open_meteo = open_meteo
        self.requests: list[httpx.Request] = []

    def hosts(self) -> Counter[str]:
        return Counter(r.url.host for r in self.requests)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        host = request.url.host
        if host == "api.open-meteo.com":
            if self.open_meteo is not None:
                return self.open_meteo(request)
            return httpx.Response(200, json=_open_meteo_payload(request.url.params["models"]))
        if host == "wcc.sc.egov.usda.gov":
            return httpx.Response(200, json=_snotel_payload(self.resort))
        if host == "api.weather.gov":
            return httpx.Response(200, json=_nws_payload())
        return httpx.Response(404, json={"error": f"unexpected host {host}"})


@pytest.fixture
def mock_upstream(
    monkeypatch: pytest.MonkeyPatch, alta: Resort
) -> Callable[[Handler | None], Upstream]:
    """Route every ``httpx.AsyncClient`` the engine creates through a fake upstream."""
    real_async_client = httpx.AsyncClient

    def _install(open_meteo: Handler | None = None) -> Upstream:
        upstream = Upstream(alta, open_meteo)

        def _factory(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
            kwargs["transport"] = httpx.MockTransport(upstream)
            return real_async_client(*args, **kwargs)

        monkeypatch.setattr(httpx, "AsyncClient", _factory)
        return upstream

    return _install


def _fixture_forecast() -> dict[str, Any]:
    path = default_resorts_path().parent / "forecast-alta.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _assert_valid_forecast(fc: ForecastResponse) -> dict[str, Any]:
    """Schema round-trip plus the physical invariants every forecast must satisfy."""
    payload = fc.model_dump_json(by_alias=True)
    dumped = json.loads(payload, parse_constant=lambda tok: pytest.fail(f"non-finite {tok}"))
    assert ForecastResponse.model_validate_json(payload) == fc

    def _monotone(rng: SnowRange) -> None:
        assert 0.0 <= rng.p10_cm <= rng.p50_cm <= rng.p90_cm

    for band in (fc.bands.base, fc.bands.mid, fc.bands.summit):
        assert band.hourly and band.daily
        for hp in band.hourly:
            assert 0.0 <= hp.snow_p10_cm <= hp.snowfall_cm <= hp.snow_p90_cm
            assert hp.precip_mm >= 0.0 and hp.slr >= 0.0
            assert all(
                math.isfinite(v) for v in (hp.temp_c, hp.wind_kph, hp.snow_line_m, hp.slr)
            )
        for window in (band.snow_24h, band.snow_48h, band.snow_7d):
            _monotone(window)
        for day in band.daily:
            _monotone(day.snow)
            assert day.temp_min_c <= day.temp_max_c
        # Longer accumulation windows can only contain more snow.
        assert band.snow_24h.p50_cm <= band.snow_48h.p50_cm <= band.snow_7d.p50_cm
        assert [h.time for h in band.hourly] == sorted(h.time for h in band.hourly)
    assert abs(sum(m.weight for m in fc.models) - 1.0) < 0.01
    return dumped


# --------------------------------------------------------------------------------------
# Live path with mocked ingest
# --------------------------------------------------------------------------------------


async def test_live_forecast_end_to_end_with_mocked_ingest(
    alta: Resort, mock_upstream: Callable[..., Upstream]
) -> None:
    upstream = mock_upstream()
    fc = await generate_resort_forecast(alta, now=NOW)
    dumped = _assert_valid_forecast(fc)

    # Provenance reflects what was actually ingested.
    assert fc.provenance.cache_status == "live"
    assert fc.provenance.models_used == CONUS_MODELS
    assert fc.provenance.data_sources == ["Open-Meteo", "USDA NRCS SNOTEL", "NOAA NWS"]
    assert fc.provenance.generated_at == "2026-01-10T13:10:00Z"
    assert upstream.hosts() == {
        "api.open-meteo.com": 5,
        "wcc.sc.egov.usda.gov": 1,
        "api.weather.gov": 1,
    }
    om_request = next(r for r in upstream.requests if r.url.host == "api.open-meteo.com")
    params = om_request.url.params
    assert params["timezone"] == "America/Denver"
    assert params["wind_speed_unit"] == "kmh" and params["precipitation_unit"] == "mm"
    assert params["hourly"].split(",") == list(HOURLY_VARIABLES)

    # Day boundary: Open-Meteo hands back hours from local midnight; hour 0 of the forecast
    # must be the current local hour (06:00), not six hours in the past.
    mid = fc.bands.mid
    assert mid.hourly[0].time == "2026-01-10T06:00"
    assert len(mid.hourly) == N_HOURS - 6
    assert [d.date for d in mid.daily] == ["2026-01-10", "2026-01-11", "2026-01-12"]
    assert mid.daily[0].day_name == "Sat"

    # The 24 wet hours (06:00 -> 05:00 next day) are exactly the next-24h window.
    assert all(h.snowfall_cm > 0.0 for h in mid.hourly[:24])
    assert all(h.snowfall_cm == 0.0 and h.precip_mm == 0.0 for h in mid.hourly[24:])
    assert mid.snow_24h.p50_cm > 5.0
    assert mid.snow_24h == mid.snow_48h == mid.snow_7d
    assert mid.snow_24h.p50_cm == pytest.approx(sum(h.snowfall_cm for h in mid.hourly), abs=0.05)
    # Overnight = local hours < 07:00 or >= 19:00 within the next 24h (12 of the wet hours).
    assert 0.0 < mid.snow_overnight_cm < mid.snow_24h.p50_cm
    assert mid.daily[0].snow.p50_cm + mid.daily[1].snow.p50_cm == pytest.approx(
        mid.snow_24h.p50_cm, abs=0.11
    )
    # Unit sanity: cm of snow = mm of water * SLR / 10 for a cold, saturated column.
    wet = mid.hourly[0]
    assert 5.0 <= wet.slr <= 25.0
    assert wet.snowfall_cm == pytest.approx(wet.precip_mm * wet.slr / 10.0, rel=0.35)
    # Orographic/lapse-rate downscaling orders the bands.
    assert fc.bands.summit.current_temp_c < fc.bands.base.current_temp_c

    # Output matches the packages/contracts fixture shape key-for-key (camelCase aliases).
    fixture = _fixture_forecast()
    assert set(dumped) == set(fixture)
    assert set(dumped["provenance"]) == set(fixture["provenance"])
    assert set(dumped["briefing"]) == set(fixture["briefing"])
    assert set(dumped["models"][0]) == set(fixture["models"][0])
    assert set(dumped["bands"]["mid"]) == set(fixture["bands"]["mid"])
    assert set(dumped["bands"]["mid"]["hourly"][0]) == set(fixture["bands"]["mid"]["hourly"][0])
    assert set(dumped["bands"]["mid"]["daily"][0]) == set(fixture["bands"]["mid"]["daily"][0])

    # Deterministic: same inputs and clock -> identical forecast content.
    again = await generate_resort_forecast(alta, now=NOW)
    assert again.bands == fc.bands and again.briefing == fc.briefing


def test_anchor_runs_to_now_handles_timezones_and_stale_series(alta: Resort) -> None:
    spec = MODEL_CATALOG["ecmwf_ifs025"]
    run = _parse_hourly_payload(spec, _open_meteo_payload("ecmwf_ifs025"), 2600.0, "init")
    assert len(run.hourly) == N_HOURS

    (anchored,) = anchor_runs_to_now([run], "America/Denver", NOW)
    assert anchored.hourly[0].time == "2026-01-10T06:00"
    # 30-minute grace: at 06:40 the 06:00 hour is no longer "current".
    (later,) = anchor_runs_to_now([run], "America/Denver", NOW + timedelta(minutes=30))
    assert later.hourly[0].time == "2026-01-10T07:00"
    # The same instant expressed in UTC anchors identically.
    (utc,) = anchor_runs_to_now([run], "America/Denver", NOW.astimezone(ZoneInfo("UTC")))
    assert utc.hourly[0].time == "2026-01-10T06:00"
    # Fewer than 24 future hours left (stale payload): keep the series rather than empty it.
    stale = anchor_runs_to_now([run], "America/Denver", NOW + timedelta(hours=60))
    assert stale == [run]


def test_open_meteo_parser_drops_unusable_timestamps_and_error_payloads() -> None:
    spec = MODEL_CATALOG["gfs_seamless"]
    payload = {
        "hourly": {
            "time": ["2026-01-10T00:00", "2026-01-10", "not-a-time", None, 17, "2026-01-10T01:00"],
            "temperature_2m": [-5.0] * 6,
            "precipitation": [0.4] * 6,
        }
    }
    run = _parse_hourly_payload(spec, payload, 2000.0, "init")
    # Date-only, garbage, null and numeric entries would crash hour-of-day slicing later.
    assert [p.time for p in run.hourly] == ["2026-01-10T00:00", "2026-01-10T01:00"]

    with pytest.raises(ValueError, match="error payload"):
        _parse_hourly_payload(spec, {"error": True, "reason": "bad model"}, 2000.0, "init")
    with pytest.raises(ValueError, match="must be a list"):
        _parse_hourly_payload(spec, {"hourly": {"time": "2026-01-10T00:00"}}, 2000.0, "init")


# --------------------------------------------------------------------------------------
# Degraded upstreams
# --------------------------------------------------------------------------------------


def _raise_timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("simulated timeout", request=request)


@pytest.mark.parametrize(
    ("label", "handler", "expected_calls"),
    [
        ("http_500", lambda r: httpx.Response(500, text="boom"), 10),  # 5 models x (1 + 1 retry)
        ("timeout", _raise_timeout, 10),
        ("malformed_json", lambda r: httpx.Response(200, content=b"{not json"), 5),
        ("empty_hours", lambda r: httpx.Response(200, json={"hourly": {"time": []}}), 5),
        ("wrong_shape", lambda r: httpx.Response(200, json=["unexpected"]), 5),
    ],
)
async def test_open_meteo_failure_falls_back_to_flagged_synthetic_runs(
    alta: Resort,
    mock_upstream: Callable[..., Upstream],
    label: str,
    handler: Handler,
    expected_calls: int,
) -> None:
    upstream = mock_upstream(handler)
    fc = await generate_resort_forecast(alta, now=NOW)
    _assert_valid_forecast(fc)
    # Documented fallback: never a traceback, always explicitly flagged as not-real data.
    assert fc.provenance.cache_status == "fallback", label
    assert fc.provenance.data_sources == ["Cirque Offline NWP Fallback"]
    assert upstream.hosts()["api.open-meteo.com"] == expected_calls
    assert len(fc.bands.mid.hourly) == 360


async def test_partial_open_meteo_outage_keeps_healthy_models_live(
    alta: Resort, mock_upstream: Callable[..., Upstream]
) -> None:
    def _only_gfs(request: httpx.Request) -> httpx.Response:
        model = request.url.params["models"]
        if model == "gfs_seamless":
            return httpx.Response(200, json=_open_meteo_payload(model))
        return httpx.Response(503, text="unavailable")

    mock_upstream(_only_gfs)
    fc = await generate_resort_forecast(alta, now=NOW)
    _assert_valid_forecast(fc)
    assert fc.provenance.cache_status == "live"
    assert fc.provenance.models_used == ["noaa_gfs"]
    assert [m.weight for m in fc.models] == [1.0]


async def test_get_json_retries_transient_errors_only() -> None:
    calls: list[int] = []

    def _flaky(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) < 3:
            return httpx.Response(503, text="try later")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(_flaky)) as client:
        assert await ingest_http.get_json(client, "https://example.test/x", retries=3) == {
            "ok": True
        }
        assert len(calls) == 3

        calls.clear()
        with pytest.raises(httpx.HTTPStatusError):  # retries exhausted -> the real status
            await ingest_http.get_json(client, "https://example.test/x", retries=1)
        assert len(calls) == 2

    not_found: list[int] = []

    def _missing(request: httpx.Request) -> httpx.Response:
        not_found.append(1)
        return httpx.Response(404, text="nope")

    async with httpx.AsyncClient(transport=httpx.MockTransport(_missing)) as client:
        with pytest.raises(httpx.HTTPStatusError):
            await ingest_http.get_json(client, "https://example.test/x", retries=3)
    assert len(not_found) == 1  # client errors are not retried

    html = httpx.MockTransport(lambda r: httpx.Response(200, text="<html>maintenance</html>"))
    async with httpx.AsyncClient(transport=html) as client:
        with pytest.raises(ValueError, match="example.test returned a non-JSON response"):
            await ingest_http.get_json(client, "https://example.test/x")


async def test_open_meteo_client_retry_count_is_configurable() -> None:
    seen: list[str] = []

    def _always_502(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.params["models"])
        return httpx.Response(502)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_always_502)) as http:
        runs = await OpenMeteoClient(client=http, retries=0).fetch_multi_model(40.6, -111.6)
    assert runs == [] and len(seen) == len(set(seen))  # one attempt per model, no retries


# --------------------------------------------------------------------------------------
# SNOTEL sentinels and the historical dataset builder
# --------------------------------------------------------------------------------------


def test_snotel_missing_temperature_sentinel_is_not_reported_as_a_reading() -> None:
    ref = StationRef(
        network="SNOTEL",
        station_id="1308:UT:SNTL",
        name="Atwater",
        elevation_m=2667.0,
        latitude=40.59,
        longitude=-111.64,
    )
    payload = [
        {
            "stationTriplet": "1308:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [
                        {"date": "2026-01-09 06:00", "value": 50.0},
                        {"date": "2026-01-10 06:00", "value": 56.0},
                    ],
                },
                {
                    "stationElement": {"elementCode": "TOBS"},
                    "values": [
                        {"date": "2026-01-10 05:00", "value": 14.0},
                        {"date": "2026-01-10 06:00", "value": -99.9},  # AWDB "missing"
                        {"date": "2026-01-10 07:00", "value": ""},
                        {"date": "2026-01-10 08:00", "value": 9999.0},
                    ],
                },
                "not-a-dict",
            ],
        },
        "not-a-station",
    ]
    (obs,) = SnotelClient().parse_observations([ref], payload)  # type: ignore[arg-type]
    # Latest *valid* reading is 14 F = -10.0 C; the -99.9 F sentinel would have been -73.3 C.
    assert obs.temp_c == -10.0
    assert obs.snow_depth_cm == pytest.approx(56.0 * 2.54, abs=0.05)  # inches -> cm
    assert obs.snow_24h_cm == pytest.approx(6.0 * 2.54, abs=0.05)


@pytest.mark.parametrize(
    ("station_id", "raw", "expected"),
    [
        ("1308:UT:SNTL", "2026-01-10 06:00", "2026-01-10T14:00:00Z"),
        ("1308:UT:SNTL", "2026-07-10 20:00", "2026-07-11T04:00:00Z"),  # no DST at stations
        ("1001:AK:SNTL", "2026-01-10 06:00", "2026-01-10T15:00:00Z"),
        ("1308:UT:SNTL", "2026-01-10T06:00:00Z", "2026-01-10T06:00:00Z"),
    ],
)
def test_snotel_observed_at_is_utc_not_unlabelled_station_time(
    station_id: str, raw: str, expected: str
) -> None:
    ref = StationRef(
        network="SNOTEL",
        station_id=station_id,
        name="Station",
        elevation_m=2667.0,
        latitude=40.59,
        longitude=-111.64,
    )
    payload = [
        {
            "stationTriplet": station_id,
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [{"date": raw, "value": 50.0}],
                }
            ],
        }
    ]
    (obs,) = SnotelClient().parse_observations([ref], payload)
    assert obs.observed_at == expected


STATION = HistoricalStation(
    station_id="1308:UT:SNTL",
    name="Atwater",
    resort_slug="alta",
    latitude=40.591,
    longitude=-111.637,
    elevation_m=2667.0,
    aspect_deg=340.0,
    slope_deg=24.0,
)
STORM_DAYS = ["2024-12-01", "2024-12-02", "2024-12-03"]


def _daily_snotel(snwd_in: list[Any], wteq_in: list[Any]) -> list[dict[str, Any]]:
    def _vals(series: list[Any]) -> list[dict[str, Any]]:
        return [{"date": d, "value": v} for d, v in zip(STORM_DAYS, series, strict=True)]

    return [
        {
            "stationTriplet": STATION.station_id,
            "data": [
                {"stationElement": {"elementCode": "SNWD"}, "values": _vals(snwd_in)},
                {"stationElement": {"elementCode": "WTEQ"}, "values": _vals(wteq_in)},
                {"stationElement": {"elementCode": "TOBS"}, "values": _vals([20.0, 18.0, 15.0])},
            ],
        }
    ]


def _archive(precip: list[Any] | None = None) -> dict[str, Any]:
    return {
        "daily": {
            "time": STORM_DAYS,
            "temperature_2m_mean": [-6.0, -8.0, "n/a"],
            "relative_humidity_2m_mean": [85, None, 90],
            "wind_speed_10m_max": [20, 25, 30],
            "precipitation_sum": precip if precip is not None else [0.0, 12.0, 15.0],
            "snowfall_sum": [0.0, 14.0, 18.0],
        }
    }


def test_storm_rows_unit_conversion_and_sentinel_days_are_skipped() -> None:
    # Day 2: +6 in depth (15.24 cm) on +0.5 in SWE (12.7 mm) -> SLR 12.0.
    rows = build_storm_rows(
        [STATION],
        _daily_snotel([40.0, 46.0, 52.0], [10.0, 10.5, 11.0]),
        {STATION.station_id: _archive()},
        start_season=2025,
        end_season=2025,
    )
    # Day 3 has a non-numeric ERA5 temperature and is skipped rather than crashing.
    assert [r["date"] for r in rows] == ["2024-12-02T12:00:00Z"]
    (row,) = rows
    assert row["observed_snow_cm"] == 15.24
    assert row["observed_precip_mm"] == 12.7
    assert row["observed_slr"] == 12.0
    assert row["season"] == 2025
    assert row["rh_pct"] == 80.0  # null RH -> neutral default, not a crash

    # AWDB "missing" sentinels on the previous day must not become a fake storm: unfiltered,
    # this produced a 370.59 cm / 520.45 mm row with SLR 7.12, inside the SLR QC bounds.
    sentinel = build_storm_rows(
        [STATION],
        _daily_snotel([-99.9, 46.0, 52.0], [-9.99, 10.5, 11.0]),
        {STATION.station_id: _archive()},
        start_season=2025,
        end_season=2025,
    )
    assert sentinel == []


async def test_historical_fetch_never_clobbers_the_cached_csv(tmp_path: Path) -> None:
    target = tmp_path / "cache" / "wasatch_real_storms.csv"
    target.parent.mkdir()
    target.write_text("date,season\nprevious,2024\n", encoding="utf-8")

    def _empty_upstream(request: httpx.Request) -> httpx.Response:
        if "wcc.sc.egov.usda.gov" in str(request.url):
            return httpx.Response(200, json=[])
        return httpx.Response(200, json=_archive())

    async with httpx.AsyncClient(transport=httpx.MockTransport(_empty_upstream)) as client:
        with pytest.raises(ValueError, match="0 storm rows"):
            await fetch_and_write_historical_storms(
                target, start_season=2025, end_season=2025, stations=[STATION], client=client
            )
    assert target.read_text(encoding="utf-8") == "date,season\nprevious,2024\n"

    # Transient 503 on the SNOTEL request is retried, then the CSV is replaced atomically.
    attempts: Counter[str] = Counter()

    def _flaky_upstream(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        attempts[host] += 1
        if host == "wcc.sc.egov.usda.gov":
            if attempts[host] == 1:
                return httpx.Response(503)
            return httpx.Response(200, json=_daily_snotel([40.0, 46.0, 52.0], [10.0, 10.5, 11.0]))
        return httpx.Response(200, json=_archive())

    async with httpx.AsyncClient(transport=httpx.MockTransport(_flaky_upstream)) as client:
        path, count = await fetch_and_write_historical_storms(
            target, start_season=2025, end_season=2025, stations=[STATION], client=client
        )
    assert (path, count) == (target, 1)
    assert attempts["wcc.sc.egov.usda.gov"] == 2
    assert "2024-12-02T12:00:00Z" in target.read_text(encoding="utf-8")
    assert [p.name for p in target.parent.iterdir()] == [target.name]  # no temp file left

    # A non-list AWDB body (e.g. an error object) is a loud failure, not "no stations".
    bad = httpx.MockTransport(lambda r: httpx.Response(200, json={"message": "rate limited"}))
    async with httpx.AsyncClient(transport=bad) as client:
        with pytest.raises(ValueError, match="must be a JSON list"):
            await fetch_and_write_historical_storms(
                target, start_season=2025, end_season=2025, stations=[STATION], client=client
            )


# --------------------------------------------------------------------------------------
# Weights artifact loading
# --------------------------------------------------------------------------------------


def _valid_weights() -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "slrModel": SlrEnsembleModel().to_dict(),
        "biasBlend": default_bias_blend_config().to_dict(),
    }


def test_load_ml_artifacts_validates_and_documents_fallbacks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    good = tmp_path / "weights.json"
    good.write_text(json.dumps(_valid_weights()), encoding="utf-8")
    slr_model, bias_cfg = load_ml_artifacts(good)
    assert slr_model.version == SlrEnsembleModel().version
    assert set(bias_cfg.models) == set(default_bias_blend_config().models)

    # The shipped artifact loads through the same validation.
    shipped_model, shipped_cfg = load_ml_artifacts()
    assert shipped_model.version and shipped_cfg.models

    # Explicit path that does not exist: an error, never a silent downgrade to priors.
    with pytest.raises(FileNotFoundError, match="typo.json"):
        load_ml_artifacts(tmp_path / "typo.json")

    # Default artifact absent: documented fallback to physics priors.
    monkeypatch.setattr(forecast_module, "default_weights_path", lambda: tmp_path / "absent.json")
    prior_model, prior_cfg = load_ml_artifacts()
    assert prior_model.to_dict() == SlrEnsembleModel().to_dict()
    assert prior_cfg.to_dict() == default_bias_blend_config().to_dict()

    cases: dict[str, tuple[str, str]] = {
        "truncated": ('{"schemaVersion": 1, "slrModel": {', "not readable JSON"),
        "binary": ("\x00\x01 not json", "not readable JSON"),
        "list_root": ("[1, 2, 3]", "must contain a JSON object"),
        "wrong_file": ('{"mlp": {"layers": []}}', "neither 'slrModel' nor 'biasBlend'"),
        "future_schema": (json.dumps({**_valid_weights(), "schemaVersion": 99}), "schemaVersion"),
        "bad_section": (
            json.dumps({**_valid_weights(), "biasBlend": [1]}),
            "must be a JSON object",
        ),
        "nan_value": (
            json.dumps({**_valid_weights(), "biasBlend": {"spreadScale": float("nan")}}),
            r"non-finite number at \$\.biasBlend\.spreadScale",
        ),
        "bad_trees": (
            json.dumps({**_valid_weights(), "slrModel": {"rfTrees": "oops"}}),
            "is invalid",
        ),
    }
    for name, (text, message) in cases.items():
        path = tmp_path / f"{name}.json"
        path.write_text(text, encoding="utf-8")
        with pytest.raises(WeightsLoadError, match=message) as excinfo:
            load_ml_artifacts(path)
        assert str(path) in str(excinfo.value), name  # the error names the offending file

    with pytest.raises(WeightsLoadError, match="not a file"):
        load_ml_artifacts(tmp_path)


async def test_corrupt_weights_fail_before_any_network_call(
    alta: Resort, mock_upstream: Callable[..., Upstream], tmp_path: Path
) -> None:
    upstream = mock_upstream()
    bad = tmp_path / "weights.json"
    bad.write_text("{", encoding="utf-8")
    with pytest.raises(WeightsLoadError):
        await generate_resort_forecast(alta, weights_path=bad, now=NOW)
    assert upstream.requests == []


# --------------------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------------------


def _fail_all_open_meteo(request: httpx.Request) -> httpx.Response:
    return httpx.Response(500, text="upstream down")


def test_cli_forecast_offline_emits_schema_valid_json(tmp_path: Path) -> None:
    runner = CliRunner()
    result = runner.invoke(app, ["forecast", "alta", "--offline"])
    assert result.exit_code == 0, result.output
    fc = ForecastResponse.model_validate_json(result.stdout)
    _assert_valid_forecast(fc)
    assert fc.resort_slug == "alta" and fc.provenance.cache_status == "fallback"
    assert fc.timezone == "America/Denver"
    # Offline runs start at the current local hour and carry the resort UTC offset.
    assert fc.bands.mid.hourly[0].time.endswith(("-07:00", "-06:00"))
    assert len(fc.bands.mid.hourly) == 360

    out_file = tmp_path / "nested" / "alta.json"
    written = runner.invoke(app, ["forecast", "alta", "--offline", "-o", str(out_file)])
    assert written.exit_code == 0, written.output
    assert ForecastResponse.model_validate_json(out_file.read_text(encoding="utf-8"))


def test_cli_forecast_errors_are_one_line_messages_not_tracebacks(tmp_path: Path) -> None:
    runner = CliRunner()

    unknown = runner.invoke(app, ["forecast", "no-such-resort", "--offline"])
    assert unknown.exit_code == 1
    assert isinstance(unknown.exception, SystemExit)  # clean exit, not an uncaught KeyError
    assert "Unknown resort slug 'no-such-resort'" in unknown.output
    assert "alta" in unknown.output and "Traceback" not in unknown.output

    missing = runner.invoke(
        app, ["forecast", "alta", "--offline", "--weights", str(tmp_path / "missing.json")]
    )
    assert missing.exit_code == 1 and isinstance(missing.exception, SystemExit)
    assert "Model weights file not found" in missing.output

    corrupt = tmp_path / "corrupt.json"
    corrupt.write_text('{"slrModel": ', encoding="utf-8")
    broken = runner.invoke(app, ["forecast", "alta", "--offline", "--weights", str(corrupt)])
    assert broken.exit_code == 1 and isinstance(broken.exception, SystemExit)
    assert "not readable JSON" in broken.output and str(corrupt) in broken.output
    assert broken.stdout == ""  # nothing that looks like a forecast reaches stdout


def test_cli_forecast_warns_when_live_ingest_degrades(
    mock_upstream: Callable[..., Upstream],
) -> None:
    mock_upstream(_fail_all_open_meteo)
    result = CliRunner().invoke(app, ["forecast", "alta"])
    assert result.exit_code == 0, result.output
    assert "synthetic offline fallback" in result.stderr
    fc = ForecastResponse.model_validate_json(result.stdout)
    assert fc.provenance.cache_status == "fallback"


def test_cli_publish_and_export_refuse_to_ship_synthetic_fallbacks(
    mock_upstream: Callable[..., Upstream],
    monkeypatch: pytest.MonkeyPatch,
    alta: Resort,
    tmp_path: Path,
) -> None:
    mock_upstream(_fail_all_open_meteo)
    monkeypatch.setattr(cli_module, "list_resorts", lambda *a, **k: [alta])

    def _no_sync_http(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("publish must not open an HTTP client for fallback forecasts")

    monkeypatch.setattr(httpx, "Client", _no_sync_http)
    runner = CliRunner()

    out_dir = tmp_path / "publish"
    pushed = runner.invoke(
        app,
        ["publish", "--resort", "alta", "--out-dir", str(out_dir),
         "--endpoint", "https://ingest.example.test"],
    )  # fmt: skip
    assert pushed.exit_code == 1 and isinstance(pushed.exception, SystemExit)
    assert "refusing to POST synthetic fallback forecasts" in pushed.output
    assert "alta" in pushed.output

    submission = tmp_path / "submission.jsonl"
    exported = runner.invoke(app, ["export-powderbench", "-o", str(submission)])
    assert exported.exit_code == 1 and isinstance(exported.exception, SystemExit)
    assert "refusing to export synthetic fallback forecasts" in exported.output
    assert not submission.exists()

    # Explicit --offline is an informed choice and still works end to end.
    offline = runner.invoke(app, ["export-powderbench", "--offline", "-o", str(submission)])
    assert offline.exit_code == 0, offline.output
    rows = [json.loads(line) for line in submission.read_text(encoding="utf-8").splitlines()]
    assert len(rows) == 7 and {r["resort_slug"] for r in rows} == {"alta"}
    assert [r["horizon_hours"] for r in rows] == [24, 48, 72, 96, 120, 144, 168]
    assert all(0.0 <= r["snow_p10_cm"] <= r["snow_p50_cm"] <= r["snow_p90_cm"] for r in rows)


def test_cli_fetch_history_reports_upstream_failure_cleanly(
    mock_upstream: Callable[..., Upstream], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Every host answers, but with nothing usable for the historical builder.
    monkeypatch.setattr(
        Upstream, "__call__", lambda self, request: httpx.Response(200, json=[])
    )
    mock_upstream()
    target = tmp_path / "storms.csv"
    result = CliRunner().invoke(
        app, ["fetch-history", "-o", str(target), "--start-season", "2025", "--end-season", "2025"]
    )
    assert result.exit_code == 1 and isinstance(result.exception, SystemExit)
    assert "fetch-history failed" in result.output
    assert not target.exists()
