"""Tests for global regional high-resolution NWP model routing and resort catalog loading."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from cirque_engine.forecast import generate_resort_forecast
from cirque_engine.ingest.open_meteo import (
    MODEL_CATALOG,
    MODEL_SPECS,
    OpenMeteoClient,
    select_models_for_resort,
)
from cirque_engine.resorts import get_resort, load_resorts


def test_regional_model_specs_registered() -> None:
    assert MODEL_SPECS is MODEL_CATALOG

    expected = {
        "gem_seamless": ("MSC", 2.5),
        "icon_eu": ("DWD", 7.0),
        "meteofrance_seamless": ("Météo-France", 2.5),
        "jma_seamless": ("JMA", 5.0),
    }
    for om_id, (provider, resolution_km) in expected.items():
        spec = MODEL_SPECS[om_id]
        assert spec.open_meteo_id == om_id
        assert spec.provider == provider
        assert spec.resolution_km == resolution_km
        assert spec.display_name


@pytest.mark.parametrize(
    ("slug", "expected_ids"),
    [
        (
            "alta",
            [
                "ecmwf_ifs025",
                "ecmwf_aifs025_single",
                "ncep_hrrr_conus",
                "ncep_nbm_conus",
                "gfs_seamless",
            ],
        ),
        (
            "whistler-blackcomb",
            [
                "ecmwf_ifs025",
                "ecmwf_aifs025_single",
                "gem_seamless",
                "gfs_seamless",
                "icon_seamless",
            ],
        ),
        (
            "chamonix",
            [
                "ecmwf_ifs025",
                "ecmwf_aifs025_single",
                "icon_eu",
                "meteofrance_seamless",
                "gfs_seamless",
            ],
        ),
        (
            "niseko",
            [
                "ecmwf_ifs025",
                "ecmwf_aifs025_single",
                "jma_seamless",
                "gfs_seamless",
                "icon_seamless",
            ],
        ),
        ("portillo", ["ecmwf_ifs025", "ecmwf_aifs025_single", "icon_seamless", "gfs_seamless"]),
    ],
)
def test_select_models_for_key_resorts(slug: str, expected_ids: list[str]) -> None:
    resort = get_resort(slug)
    selected = select_models_for_resort(resort.latitude, resort.longitude, country=resort.country)
    assert [spec.open_meteo_id for spec in selected] == expected_ids


def test_select_models_edge_cases() -> None:
    # CONUS bbox fallback when country is omitted
    conus_bbox = select_models_for_resort(40.5885, -111.638)
    assert [s.open_meteo_id for s in conus_bbox] == [
        "ecmwf_ifs025",
        "ecmwf_aifs025_single",
        "ncep_hrrr_conus",
        "ncep_nbm_conus",
        "gfs_seamless",
    ]

    # Canadian resort inside CONUS lat/lon bounding box still routes to Canada (MSC GEM)
    southern_ca = select_models_for_resort(49.46, -115.09, country="CA")
    assert [s.open_meteo_id for s in southern_ca] == [
        "ecmwf_ifs025",
        "ecmwf_aifs025_single",
        "gem_seamless",
        "gfs_seamless",
        "icon_seamless",
    ]

    # European country codes
    for country in ("FR", "CH", "AT", "IT", "NO", "SE", "DE", "AD", "ES", "FI", "GB"):
        eu = select_models_for_resort(46.0, 7.5, country=country)
        assert [s.open_meteo_id for s in eu] == [
            "ecmwf_ifs025",
            "ecmwf_aifs025_single",
            "icon_eu",
            "meteofrance_seamless",
            "gfs_seamless",
        ]

    # Southern Hemisphere / Rest of World
    for country in ("CL", "AR", "NZ", "AU"):
        row = select_models_for_resort(-36.4, 148.4, country=country)
        assert [s.open_meteo_id for s in row] == [
            "ecmwf_ifs025",
            "ecmwf_aifs025_single",
            "icon_seamless",
            "gfs_seamless",
        ]


def test_all_32_resorts_load_and_route_cleanly() -> None:
    resorts = load_resorts()
    assert len(resorts) == 32
    for resort in resorts:
        specs = select_models_for_resort(resort.latitude, resort.longitude, country=resort.country)
        assert len(specs) >= 4
        assert specs[0].open_meteo_id == "ecmwf_ifs025"


@pytest.mark.asyncio
async def test_fetch_multi_model_and_offline_forecast_use_regional_routing() -> None:
    requested_models: list[str] = []

    def om_handler(request: httpx.Request) -> httpx.Response:
        requested_models.append(request.url.params["models"])
        now = datetime(2026, 12, 10, 0, 0, tzinfo=UTC)
        times = [(now + timedelta(hours=i)).isoformat() for i in range(4)]
        return httpx.Response(
            200,
            json={
                "elevation": 2100.0,
                "hourly": {
                    "time": times,
                    "temperature_2m": [-5.0, -5.5, -6.0, -5.2],
                    "relative_humidity_2m": [88, 90, 89, 85],
                    "apparent_temperature": [-10.0, -10.5, -11.0, -9.8],
                    "precipitation": [1.0, 1.5, 0.8, 0.2],
                    "snowfall": [1.2, 1.8, 1.0, 0.2],
                    "precipitation_probability": [85, 90, 75, 45],
                    "cloud_cover": [95, 98, 90, 70],
                    "visibility": [1200, 900, 1500, 4000],
                    "wind_speed_10m": [16, 20, 18, 14],
                    "wind_gusts_10m": [25, 32, 28, 22],
                    "wind_direction_10m": [280, 290, 285, 275],
                    "freezing_level_height": [1500, 1450, 1420, 1550],
                    "temperature_500hPa": [-25.0, -25.5, -25.2, -24.5],
                },
            },
        )

    chamonix = get_resort("chamonix")
    async with httpx.AsyncClient(transport=httpx.MockTransport(om_handler)) as om_http:
        om = OpenMeteoClient(client=om_http)
        runs = await om.fetch_multi_model(
            chamonix.latitude,
            chamonix.longitude,
            timezone=chamonix.timezone,
            country=chamonix.country,
        )

    assert requested_models == [
        "ecmwf_ifs025",
        "ecmwf_aifs025_single",
        "icon_eu",
        "meteofrance_seamless",
        "gfs_seamless",
    ]
    assert [r.open_meteo_id for r in runs] == requested_models

    whistler = get_resort("whistler-blackcomb")
    fc = await generate_resort_forecast(whistler, offline=True)
    assert "msc_gem" in fc.provenance.models_used
    assert "noaa_hrrr" not in fc.provenance.models_used


@pytest.mark.parametrize(
    ("lat", "lon"),
    [(60.97, -149.10), (19.82, -155.47)],
    ids=["alaska", "hawaii"],
)
def test_us_resorts_outside_conus_do_not_use_conus_only_models(lat: float, lon: float) -> None:
    # HRRR/NBM CONUS grids have no data there; weather-core requires the CONUS box for US routing
    ids = [s.open_meteo_id for s in select_models_for_resort(lat, lon, country="US")]
    assert "ncep_hrrr_conus" not in ids
    assert "ncep_nbm_conus" not in ids
    assert ids == [s.open_meteo_id for s in select_models_for_resort(lat, lon, country="CL")]


def test_us_resort_inside_conus_still_uses_conus_models() -> None:
    ids = [s.open_meteo_id for s in select_models_for_resort(40.5885, -111.638, country="US")]
    assert "ncep_hrrr_conus" in ids
    assert "ncep_nbm_conus" in ids
