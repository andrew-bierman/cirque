"""Regression tests for upstream request parameters."""

from __future__ import annotations

from datetime import UTC, date, datetime

import httpx
import pytest

from cirque_engine.ingest.historical import WASATCH_STATIONS, HistoricalDataClient
from cirque_engine.ingest.open_meteo import OpenMeteoClient


@pytest.mark.asyncio
async def test_us_forecasts_request_model_ids_open_meteo_serves(
    caplog: pytest.LogCaptureFixture,
) -> None:
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(request.url.params["models"])
        return httpx.Response(400, json={"error": True, "reason": "nope"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        runs = await OpenMeteoClient(client=client, retries=0).fetch_multi_model(
            latitude=40.5885, longitude=-111.638, country="US"
        )

    assert runs == []
    assert set(requested) == {
        "ecmwf_ifs025",
        "ecmwf_aifs025_single",
        "ncep_hrrr_conus",
        "ncep_nbm_conus",
        "gfs_seamless",
    }
    # A dropped model must be visible, not silent
    assert "ncep_hrrr_conus" in caplog.text


@pytest.mark.asyncio
async def test_in_progress_season_does_not_request_future_dates() -> None:
    today = datetime.now(UTC).date()
    season = today.year + 1
    end_dates: list[date] = []

    def handler(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        raw = params.get("end_date") or params.get("endDate")
        assert raw is not None
        end_dates.append(date.fromisoformat(raw[:10]))
        return httpx.Response(200, json=[] if "endDate" in params else {})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await HistoricalDataClient(client=client).fetch_storm_rows(
            stations=WASATCH_STATIONS[:1], start_season=season, end_season=season
        )

    assert end_dates and max(end_dates) <= today
