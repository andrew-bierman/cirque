"""Artifact integrity, extreme meteorological boundary, and malformed payload tests."""

from __future__ import annotations

import json
import math
from datetime import datetime
from pathlib import Path
from typing import Any

from cirque_engine.ingest.open_meteo import MODEL_CATALOG, _parse_hourly_payload
from cirque_engine.ingest.snotel import SnotelClient
from cirque_engine.ml.bias_blend import BiasBlendConfig, calibrate_snow_quantiles
from cirque_engine.ml.features import StormFeatureInput
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.train import default_weights_path
from cirque_engine.physics.elevation import (
    downscale_temperature_c,
    effective_lapse_rate_c_per_km,
    freezing_and_snow_line_m,
    orographic_precip_factor,
    scale_ridge_wind,
    wet_bulb_temp_c,
)
from cirque_engine.schemas import StationRef

ENGINE_ROOT = Path(__file__).resolve().parents[1]


def _assert_all_json_numbers_finite(obj: Any, path: str = "$") -> None:
    if isinstance(obj, float):
        assert math.isfinite(obj), f"Non-finite float at {path}: {obj}"
    elif isinstance(obj, dict):
        for key, value in obj.items():
            _assert_all_json_numbers_finite(value, f"{path}.{key}")
    elif isinstance(obj, list):
        for idx, value in enumerate(obj):
            _assert_all_json_numbers_finite(value, f"{path}[{idx}]")


def test_model_weights_artifact_integrity() -> None:
    weights_path = default_weights_path()
    assert weights_path.exists(), f"Missing artifact: {weights_path}"

    raw = json.loads(weights_path.read_text(encoding="utf-8"))
    assert raw["schemaVersion"] == 1
    datetime.fromisoformat(raw["generatedAt"].replace("Z", "+00:00"))
    _assert_all_json_numbers_finite(raw)

    tr = raw["trainingRange"]
    train_start = datetime.fromisoformat(tr["trainStart"])
    train_end = datetime.fromisoformat(tr["trainEnd"])
    val_start = datetime.fromisoformat(tr["valStart"])
    val_end = datetime.fromisoformat(tr["valEnd"])
    test_start = datetime.fromisoformat(tr["testStart"])
    test_end = datetime.fromisoformat(tr["testEnd"])
    assert train_start <= train_end < val_start <= val_end < test_start <= test_end
    assert tr["trainCount"] > 0 and tr["valCount"] > 0 and tr["testCount"] > 0

    slr_model = SlrEnsembleModel.from_dict(raw["slrModel"])
    bias_cfg = BiasBlendConfig.from_dict(raw["biasBlend"])

    sample_slr = slr_model.predict_sample(
        StormFeatureInput(
            temp_c=-10.0,
            rh_pct=88.0,
            wind_kph=18.0,
            precip_mm=20.0,
            lapse_rate=6.2,
            elevation_m=2950.0,
            aspect_deg=330.0,
            slope_deg=24.0,
        )
    )
    assert math.isfinite(sample_slr)
    assert 4.0 <= sample_slr <= 24.0

    p10, p50, p90 = calibrate_snow_quantiles(
        p10_mm=8.0, p50_mm=15.0, p90_mm=26.0, slr=sample_slr, config=bias_cfg
    )
    assert 0.0 <= p10 <= p50 <= p90


def test_scientific_benchmark_artifacts_valid_json() -> None:
    bench_paths = sorted((ENGINE_ROOT / "experiments").glob("scientific_benchmark_*.json"))
    assert len(bench_paths) >= 5
    for path in bench_paths:
        data = json.loads(path.read_text(encoding="utf-8"))
        assert isinstance(data, dict), f"{path.name} must be a JSON object"
        assert "generated_at" in data, f"{path.name} missing generated_at"
        _assert_all_json_numbers_finite(data, path.name)


def test_extreme_meteorological_inputs_in_physics_and_slr() -> None:
    for temp_c in (-60.0, -14.0, 0.0, 45.0):
        for rh_pct in (0.0, 5.0, 50.0, 100.0, 150.0):
            tw = wet_bulb_temp_c(temp_c, rh_pct)
            lapse = effective_lapse_rate_c_per_km(rh_pct, precip_mm=0.0)
            downscaled = downscale_temperature_c(temp_c, 500.0, 4000.0, rh_pct=rh_pct)
            frz_m, snow_m = freezing_and_snow_line_m(temp_c, rh_pct, 2500.0)
            assert math.isfinite(tw)
            assert 4.0 <= lapse <= 9.0
            assert math.isfinite(downscaled)
            assert frz_m >= 0.0 and snow_m >= 0.0 and snow_m <= frz_m

    for ref_elev, target_elev in ((-500.0, 8848.0), (4000.0, 0.0), (2500.0, 2500.0)):
        for wind_kph in (0.0, 250.0):
            oro = orographic_precip_factor(
                ref_elev,
                target_elev,
                wind_kph=wind_kph,
                wind_dir_deg=270.0,
                aspect_deg=270.0,
                slope_deg=90.0,
            )
            w, g = scale_ridge_wind(
                wind_kph,
                wind_kph * 1.4,
                ref_elev,
                target_elev,
                slope_deg=90.0,
                band_key="summit",
            )
            assert 0.75 <= oro <= 1.85
            assert math.isfinite(w) and math.isfinite(g) and w >= 0.0 and g >= w


def test_open_meteo_empty_and_malformed_payloads() -> None:
    spec = MODEL_CATALOG["ecmwf_ifs025"]

    empty_run = _parse_hourly_payload(
        spec,
        {},
        fallback_elevation_m=2600.0,
        initialized_at="2026-12-19T00:00:00Z",
    )
    assert empty_run.elevation_m == 2600.0
    assert empty_run.hourly == []

    malformed_payload: dict[str, Any] = {
        "elevation": None,
        "hourly": {
            "time": ["2026-12-19T00:00", "2026-12-19T01:00"],
            "temperature_2m": [None, -12.5],
            "relative_humidity_2m": [None],
            "precipitation": [-5.0, None],
            "snowfall": [-2.0, 3.5],
            "precipitation_probability": [-10.0, 150.0],
            "cloud_cover": [-5.0, 200.0],
            "visibility": [-100.0, None],
            "wind_speed_10m": [-15.0, 40.0],
            "wind_gusts_10m": [5.0, 20.0],
            "wind_direction_10m": [-90.0, 720.0],
        },
    }
    parsed = _parse_hourly_payload(
        spec,
        malformed_payload,
        fallback_elevation_m=2600.0,
        initialized_at="2026-12-19T00:00:00Z",
    )
    assert parsed.elevation_m == 2600.0
    assert len(parsed.hourly) == 2
    p0, p1 = parsed.hourly
    assert p0.precip_mm == 0.0
    assert p0.raw_snowfall_cm == 0.0
    assert p0.precip_prob_pct == 0.0 and p1.precip_prob_pct == 100.0
    assert p0.cloud_cover_pct == 0.0 and p1.cloud_cover_pct == 100.0
    assert p0.visibility_m == 0.0
    assert p0.wind_kph == 0.0 and p0.wind_gust_kph >= p0.wind_kph
    assert p1.wind_gust_kph >= p1.wind_kph
    assert 0.0 <= p0.wind_dir_deg < 360.0 and 0.0 <= p1.wind_dir_deg < 360.0


def test_snotel_empty_and_malformed_payloads() -> None:
    client = SnotelClient()
    stations = [
        StationRef(
            station_id="301:UT:SNTL",
            name="Alta",
            network="SNOTEL",
            latitude=40.59,
            longitude=-111.64,
            elevation_m=2660.0,
        ),
        StationRef(
            station_id="MESO-1",
            name="Valley",
            network="MESOWEST",
            latitude=40.6,
            longitude=-111.8,
            elevation_m=1800.0,
        ),
    ]

    assert client.parse_observations(stations, []) == []
    assert (
        client.parse_observations(stations, [{"stationTriplet": "999:XX:SNTL", "data": []}])
        == []
    )

    malformed = [
        {
            "stationTriplet": "301:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [
                        {"date": None, "value": 50},
                        {"date": "2026-12-19 00:00", "value": -4.0},
                    ],
                },
                {
                    "stationElement": {"elementCode": "WTEQ"},
                    "values": [{"date": "2026-12-19 00:00", "value": -1.5}],
                },
                {
                    "stationElement": {"elementCode": "TOBS"},
                    "values": [{"date": "2026-12-19 00:00", "value": 14.0}],
                },
            ],
        }
    ]
    obs = client.parse_observations(stations, malformed)
    assert len(obs) == 1
    assert obs[0].snow_depth_cm == 0.0
    assert obs[0].swe_mm == 0.0
    assert obs[0].temp_c == -10.0


def test_open_meteo_preserves_zero_values_and_skips_null_post_horizon() -> None:
    spec = MODEL_CATALOG["hrrr_conus"]
    payload: dict[str, Any] = {
        "elevation": 0.0,
        "hourly": {
            "time": ["2026-12-19T00:00", "2026-12-19T01:00"],
            "temperature_2m": [0.0, None],
            "relative_humidity_2m": [0.0, None],
            "apparent_temperature": [0.0, None],
            "precipitation": [0.0, None],
            "snowfall": [0.0, None],
            "precipitation_probability": [0.0, None],
            "cloud_cover": [0.0, None],
            "visibility": [0.0, None],
            "wind_speed_10m": [0.0, None],
            "wind_gusts_10m": [0.0, None],
            "wind_direction_10m": [0.0, None],
            "freezing_level_height": [None, None],
            "temperature_500hPa": [None, None],
        },
    }
    parsed = _parse_hourly_payload(
        spec,
        payload,
        fallback_elevation_m=2600.0,
        initialized_at="2026-12-19T00:00:00Z",
    )
    assert parsed.elevation_m == 0.0
    assert len(parsed.hourly) == 1
    pt = parsed.hourly[0]
    assert pt.temp_c == 0.0
    assert pt.rh_pct == 0.0
    assert pt.cloud_cover_pct == 0.0
    assert pt.visibility_m == 0.0
    assert pt.wind_dir_deg == 0.0


def test_build_band_forecast_preserves_full_horizon_and_circular_wind() -> None:
    from cirque_engine.forecast import _build_band_forecast
    from cirque_engine.ingest.open_meteo import OpenMeteoHourlyPoint, OpenMeteoModelRun
    from cirque_engine.schemas import ElevationBand

    band = ElevationBand(
        key="mid",
        label="Mid",
        elevation_m=2500.0,
        elevation_ft=8202,
        aspect_deg=0.0,
        slope_deg=0.0,
    )
    hrrr = OpenMeteoModelRun(
        model_id="noaa_hrrr",
        open_meteo_id="hrrr_conus",
        display_name="NOAA HRRR",
        provider="NOAA",
        resolution_km=3.0,
        elevation_m=2500.0,
        initialized_at="2026-12-19T00:00:00Z",
        hourly=[
            OpenMeteoHourlyPoint(
                time="2026-12-19T00:00",
                temp_c=-5.0,
                rh_pct=80.0,
                apparent_temp_c=-8.0,
                precip_mm=1.0,
                raw_snowfall_cm=1.0,
                precip_prob_pct=50.0,
                cloud_cover_pct=80.0,
                visibility_m=5000.0,
                wind_kph=15.0,
                wind_gust_kph=25.0,
                wind_dir_deg=350.0,
                freezing_level_m=2000.0,
                temp_500hpa_c=-25.0,
            )
        ],
    )
    ecmwf = OpenMeteoModelRun(
        model_id="ecmwf_ifs",
        open_meteo_id="ecmwf_ifs025",
        display_name="ECMWF IFS",
        provider="ECMWF",
        resolution_km=9.0,
        elevation_m=2500.0,
        initialized_at="2026-12-19T00:00:00Z",
        hourly=[
            OpenMeteoHourlyPoint(
                time="2026-12-19T00:00",
                temp_c=-5.0,
                rh_pct=80.0,
                apparent_temp_c=-8.0,
                precip_mm=1.0,
                raw_snowfall_cm=1.0,
                precip_prob_pct=50.0,
                cloud_cover_pct=80.0,
                visibility_m=5000.0,
                wind_kph=15.0,
                wind_gust_kph=25.0,
                wind_dir_deg=10.0,
                freezing_level_m=2000.0,
                temp_500hpa_c=-25.0,
            ),
            OpenMeteoHourlyPoint(
                time="2026-12-19T01:00",
                temp_c=-6.0,
                rh_pct=82.0,
                apparent_temp_c=-9.0,
                precip_mm=0.5,
                raw_snowfall_cm=0.5,
                precip_prob_pct=40.0,
                cloud_cover_pct=70.0,
                visibility_m=8000.0,
                wind_kph=12.0,
                wind_gust_kph=20.0,
                wind_dir_deg=270.0,
                freezing_level_m=1900.0,
                temp_500hpa_c=-26.0,
            ),
        ],
    )
    fc = _build_band_forecast(band, [hrrr, ecmwf], SlrEnsembleModel(), BiasBlendConfig(), 90.0)
    assert len(fc.hourly) == 2
    assert fc.hourly[0].wind_dir_deg == 0.0
    assert fc.hourly[1].wind_dir_deg == 270.0


def test_snotel_timestamp_deltas_and_negative_glitch_clamp() -> None:
    client = SnotelClient()
    stations = [
        StationRef(
            station_id="301:UT:SNTL",
            name="Alta",
            network="SNOTEL",
            latitude=40.59,
            longitude=-111.64,
            elevation_m=2660.0,
        ),
    ]
    # Sparse timestamps (72h ago = 10", 24h ago = -99.9" ultrasonic glitch, now = 20")
    payload = [
        {
            "stationTriplet": "301:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [
                        {"date": "2026-12-16 00:00", "value": 10.0},
                        {"date": "2026-12-18 00:00", "value": -99.9},
                        {"date": "2026-12-19 00:00", "value": 20.0},
                    ],
                },
                {
                    "stationElement": {"elementCode": "WTEQ"},
                    "values": [{"date": "2026-12-19 00:00", "value": 5.0}],
                },
            ],
        }
    ]
    obs = client.parse_observations(stations, payload)
    assert len(obs) == 1
    # -99.9" ultrasonic glitch at 24h is filtered out (< -5.0), leaving no reading within 24h window
    assert obs[0].snow_24h_cm == 0.0
    # 72h delta compares against 2026-12-16 00:00 (10"), so 20" - 10" = 25.4 cm
    assert obs[0].snow_72h_cm == 25.4


def test_nws_null_temperature_and_versioned_user_agent() -> None:
    import asyncio

    import httpx

    from cirque_engine import __version__
    from cirque_engine.ingest.nws import DEFAULT_USER_AGENT, NwsClient
    from cirque_engine.resorts import get_resort

    assert __version__ in DEFAULT_USER_AGENT

    def _handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "properties": {
                    "periods": [
                        {
                            "startTime": "2026-12-19T00:00:00-07:00",
                            "temperature": None,
                            "temperatureUnit": "F",
                            "windSpeed": "10 mph",
                            "probabilityOfPrecipitation": {"value": None},
                            "shortForecast": "Snow",
                        }
                    ]
                }
            },
        )

    client = NwsClient(client=httpx.AsyncClient(transport=httpx.MockTransport(_handler)))
    pts = asyncio.run(client.fetch_hourly_baseline(get_resort("alta")))
    assert len(pts) == 1
    assert pts[0].temp_c == 0.0
