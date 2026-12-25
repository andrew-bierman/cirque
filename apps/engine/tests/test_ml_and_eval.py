"""Tests for chronological ML training, JSON weight parity, PowderBench eval, and mocked ingest."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import numpy as np
import pytest

from cirque_engine.eval.backtest import run_chronological_backtest
from cirque_engine.eval.metrics import (
    bias_error,
    brier_score_threshold,
    crps_gaussian,
    crps_quantiles,
    mae,
    rmse,
    skill_score,
)
from cirque_engine.forecast import generate_resort_forecast
from cirque_engine.ingest.nws import NwsClient
from cirque_engine.ingest.open_meteo import OpenMeteoClient, is_in_conus, read_openmeteo_om_s3
from cirque_engine.ingest.snotel import SnotelClient
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    blend_model_precip,
    calibrate_snow_quantiles,
    default_bias_blend_config,
    fit_bias_blend_config,
)
from cirque_engine.ml.features import FEATURE_NAMES, StormFeatureInput, extract_feature_matrix
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.train import (
    SYNTHETIC_DATA_SOURCE,
    chronological_split,
    generate_wasatch_benchmark_dataset,
    train_pipeline,
)
from cirque_engine.resorts import get_resort
from cirque_engine.schemas import AccuracyScorecard, ForecastResponse


def test_chronological_split_zero_leakage() -> None:
    records = generate_wasatch_benchmark_dataset(seasons=(2021, 2022, 2023), events_per_season=40)
    # Shuffle records first to prove splitter sorts chronologically before partitioning
    shuffled = list(reversed(records))
    split = chronological_split(shuffled, train_frac=0.6, val_frac=0.2)

    max_train = max(r.timestamp for r in split.train)
    min_val = min(r.timestamp for r in split.val)
    max_val = max(r.timestamp for r in split.val)
    min_test = min(r.timestamp for r in split.test)

    assert max_train < min_val
    assert max_val < min_test
    assert len(split.train) + len(split.val) + len(split.test) == len(records)


def test_slr_json_tree_export_matches_native_estimators() -> None:
    records = generate_wasatch_benchmark_dataset(seasons=(2022, 2023), events_per_season=80)
    X = extract_feature_matrix([r.features for r in records])
    y = np.array([r.observed_slr for r in records], dtype=np.float64)

    model = SlrEnsembleModel().fit(X, y)
    assert model._rf_estimator is not None
    assert model._lgbm_estimator is not None

    rf_native = model._rf_estimator.predict(X[:25])
    lgbm_native = model._lgbm_estimator.predict(X[:25])
    expected_ml = np.clip(model.rf_weight * rf_native + model.lgbm_weight * lgbm_native, 0.0, 26.0)

    reloaded = SlrEnsembleModel.from_dict(model.to_dict())
    json_ml = reloaded.predict_raw_ml(X[:25])
    np.testing.assert_allclose(json_ml, expected_ml, atol=1e-3)


def test_slr_fallback_when_untrained() -> None:
    untrained = SlrEnsembleModel()
    sample = StormFeatureInput(
        temp_c=-10.0,
        rh_pct=90.0,
        wind_kph=14.0,
        precip_mm=2.5,
        lapse_rate=6.0,
        elevation_m=2945.0,
    )
    slr = untrained.predict_sample(sample)
    assert 12.0 <= slr <= 20.0


def test_bias_blend_and_quantile_ordering() -> None:
    cfg = default_bias_blend_config()
    p10_mm, p50_mm, p90_mm, weights = blend_model_precip(
        {"ecmwf_ifs": 4.2, "noaa_hrrr": 5.1, "noaa_gfs": 3.4},
        cfg,
        horizon_hours=24.0,
    )
    assert 0.0 <= p10_mm <= p50_mm <= p90_mm
    assert pytest.approx(sum(weights.values()), abs=1e-6) == 1.0

    s10, s50, s90 = calibrate_snow_quantiles(p10_mm, p50_mm, p90_mm, slr=14.0)
    assert 0.0 <= s10 <= s50 <= s90


def test_rich_physics_features_and_slr_val_tuning() -> None:
    assert len(FEATURE_NAMES) == 16
    assert FEATURE_NAMES[11:] == (
        "wet_bulb_c",
        "dgz_proximity",
        "wind_compaction",
        "dewpoint_depression_c",
        "kuchera_prior",
    )

    records = generate_wasatch_benchmark_dataset(seasons=(2021, 2022, 2023), events_per_season=40)
    split = chronological_split(records, train_frac=0.6, val_frac=0.2)
    X_train = extract_feature_matrix([r.features for r in split.train])
    assert X_train.shape == (len(split.train), 16)
    y_train = np.array([r.observed_slr for r in split.train], dtype=np.float64)

    model = SlrEnsembleModel().fit(X_train, y_train)
    assert model.version == "slr-rf-lgbm-v2"
    val_y = np.array([r.observed_slr for r in split.val], dtype=np.float64)
    model.tune_blend_weights([r.features for r in split.val], val_y)
    assert model.rf_weight + model.lgbm_weight == pytest.approx(1.0, abs=1e-3)
    assert 0.0 <= model.physics_blend_weight <= 0.50


def test_horizon_stacking_and_bias_config_backcompat() -> None:
    records = generate_wasatch_benchmark_dataset(seasons=(2022, 2023), events_per_season=80)
    mids = ("ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs")
    precips = {m: np.array([r.model_precips_mm[m] for r in records]) for m in mids}
    obs_p = np.array([r.observed_precip_mm for r in records])
    horizons = np.array([r.horizon_hours for r in records])

    cfg = fit_bias_blend_config(precips, obs_p, horizons=horizons)
    assert set(cfg.horizon_weights.keys()) == {"short", "mid", "extended"}
    for bucket_w in cfg.horizon_weights.values():
        assert all(w >= 0.0 for w in bucket_w.values())
        assert sum(bucket_w.values()) == pytest.approx(1.0, abs=1e-4)

    # Roundtrip v2 config
    reloaded = BiasBlendConfig.from_dict(cfg.to_dict())
    assert set(reloaded.horizon_weights.keys()) == {"short", "mid", "extended"}

    # Legacy v1 config without horizonWeights or snowCalibration still loads cleanly
    legacy_dict = cfg.to_dict()
    legacy_dict.pop("horizonWeights", None)
    legacy_dict.pop("snowCalibration", None)
    legacy_cfg = BiasBlendConfig.from_dict(legacy_dict)
    assert legacy_cfg.horizon_weights == {}
    assert legacy_cfg.snow_calibration_scale == 1.0
    assert legacy_cfg.snow_calibration_offset == 0.0


def test_train_pipeline_and_chronological_backtest(tmp_path: Path) -> None:
    # Note: pytest's tmp_path honors TMPDIR env var when run via our test command
    weights_path = tmp_path / "model_weights.json"
    res = train_pipeline(weights_out=weights_path)
    assert weights_path.exists()
    raw = json.loads(weights_path.read_text(encoding="utf-8"))
    assert raw["schemaVersion"] == 1
    assert "slrModel" in raw and "biasBlend" in raw
    # Weights trained without a CSV must be labelled synthetic so they are never shipped as real.
    assert raw["dataSource"] == SYNTHETIC_DATA_SOURCE
    assert res.test_slr_mae < 2.5

    scorecard = run_chronological_backtest(weights_out=weights_path)
    assert isinstance(scorecard, AccuracyScorecard)
    assert scorecard.powder_bench_compatible is True
    cirque_metric = next(m for m in scorecard.models if m.model_id == "cirque_ml_v1")
    gfs_metric = next(m for m in scorecard.models if m.model_id == "noaa_gfs")
    assert cirque_metric.mae_cm < gfs_metric.mae_cm
    assert cirque_metric.skill_score_vs_raw > 0.0


def test_eval_metrics() -> None:
    y_true = np.array([10.0, 20.0, 5.0, 18.0])
    y_pred = np.array([11.0, 18.0, 6.0, 16.0])
    assert mae(y_true, y_pred) == 1.5
    assert rmse(y_true, y_pred) > 1.5
    assert bias_error(y_true, y_pred) == -0.5
    assert 0.0 <= brier_score_threshold(y_true, [0.1, 0.9, 0.05, 0.85], 15.0) <= 0.1
    assert crps_gaussian(y_true, y_pred, [2.0, 2.0, 2.0, 2.0]) > 0.0
    assert crps_quantiles(y_true, y_pred - 2.0, y_pred, y_pred + 2.0) > 0.0
    assert skill_score(2.0, 4.0) == 0.5


@pytest.mark.asyncio
async def test_mocked_ingest_clients_and_om_helper() -> None:
    assert is_in_conus(40.5885, -111.638) is True
    assert is_in_conus(45.9237, 6.8694) is False

    # Mock Open-Meteo
    def om_handler(request: httpx.Request) -> httpx.Response:
        now = datetime(2026, 12, 10, 0, 0, tzinfo=UTC)
        times = [(now + timedelta(hours=i)).isoformat() for i in range(4)]
        return httpx.Response(
            200,
            json={
                "elevation": 2600.0,
                "hourly": {
                    "time": times,
                    "temperature_2m": [-7.0, -7.5, -8.0, -7.2],
                    "relative_humidity_2m": [90, 92, 91, 88],
                    "apparent_temperature": [-12.0, -12.8, -13.1, -11.9],
                    "precipitation": [1.5, 2.0, 1.2, 0.4],
                    "snowfall": [2.0, 2.8, 1.7, 0.5],
                    "precipitation_probability": [90, 95, 85, 60],
                    "cloud_cover": [98, 100, 95, 80],
                    "visibility": [800, 600, 950, 2200],
                    "wind_speed_10m": [18, 22, 20, 15],
                    "wind_gusts_10m": [28, 35, 31, 24],
                    "wind_direction_10m": [300, 305, 310, 295],
                    "freezing_level_height": [1750, 1700, 1680, 1780],
                    "temperature_500hPa": [-26.0, -27.0, -26.5, -25.0],
                },
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(om_handler)) as om_http:
        om = OpenMeteoClient(client=om_http)
        runs = await om.fetch_multi_model(40.5885, -111.638, timezone="America/Denver")
        assert len(runs) == 5
        assert runs[0].hourly[1].precip_mm == 2.0

    # Mock SNOTEL AWDB
    alta = get_resort("alta")

    def snotel_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {
                    "stationTriplet": "1308:UT:SNTL",
                    "data": [
                        {
                            "stationElement": {"elementCode": "SNWD"},
                            "values": [
                                {"date": "2026-12-07 05:00", "value": 44.0},
                                {"date": "2026-12-09 05:00", "value": 49.0},
                                {"date": "2026-12-10 05:00", "value": 55.0},
                            ],
                        },
                        {
                            "stationElement": {"elementCode": "WTEQ"},
                            "values": [{"date": "2026-12-10 05:00", "value": 12.0}],
                        },
                        {
                            "stationElement": {"elementCode": "TOBS"},
                            "values": [{"date": "2026-12-10 05:00", "value": 18.5}],
                        },
                    ],
                }
            ],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(snotel_handler)) as sn_http:
        snotel = SnotelClient(client=sn_http)
        obs = await snotel.fetch_resort_observations(alta)
        assert len(obs.stations) == 1
        assert obs.stations[0].snow_depth_cm > 130.0
        assert obs.stations[0].temp_c < -5.0

    # Mock NWS api.weather.gov
    def nws_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "properties": {
                    "periods": [
                        {
                            "startTime": "2026-12-10T06:00:00-07:00",
                            "temperature": 19,
                            "temperatureUnit": "F",
                            "windSpeed": "10 to 15 mph",
                            "probabilityOfPrecipitation": {"value": 85},
                            "shortForecast": "Heavy Snow",
                        }
                    ]
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(nws_handler)) as nws_http:
        nws = NwsClient(client=nws_http)
        pts = await nws.fetch_hourly_baseline(alta)
        assert len(pts) == 1
        assert pts[0].temp_c < -5.0
        assert pts[0].precip_prob_pct == 85.0

    # Graceful ImportError when optional omfiles package is not installed
    with pytest.raises(ImportError, match="omfiles"):
        read_openmeteo_om_s3("s3://openmeteo/data/ecmwf_ifs025/2026/12/10/0000Z/temperature_2m.om")


@pytest.mark.asyncio
async def test_offline_forecast_generation(tmp_path: Path) -> None:
    weights_path = tmp_path / "model_weights.json"
    train_pipeline(weights_out=weights_path)

    alta = get_resort("alta")
    fc = await generate_resort_forecast(alta, offline=True, weights_path=weights_path)
    assert isinstance(fc, ForecastResponse)
    assert fc.resort_slug == "alta"
    assert len(fc.bands.mid.hourly) == 360
    assert len(fc.bands.mid.daily) >= 14
    assert fc.provenance.cache_status == "fallback"
