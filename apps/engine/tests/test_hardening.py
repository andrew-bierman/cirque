"""Regression tests for engine hardening (issue #409)."""

from __future__ import annotations

import csv
import json
import math
import warnings
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pytest
from typer.testing import CliRunner

from cirque_engine import __version__
from cirque_engine.cli import app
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
from cirque_engine.eval.powderbench import PowderBenchRecord, build_powderbench_scorecard
from cirque_engine.forecast import _build_band_forecast
from cirque_engine.ingest.nws import DEFAULT_USER_AGENT, NwsClient, _parse_wind_kph
from cirque_engine.ingest.open_meteo import (
    MODEL_CATALOG,
    OpenMeteoClient,
    OpenMeteoHourlyPoint,
    OpenMeteoModelRun,
    _parse_hourly_payload,
)
from cirque_engine.ingest.snotel import SnotelClient
from cirque_engine.ml.bias_blend import default_bias_blend_config, fit_bias_blend_config
from cirque_engine.ml.joint_quantile import (
    SLR_FEATURE_NAMES,
    SWE_FEATURE_NAMES,
    EdgeModelV3,
    JointQuantileFeatures,
    apply_conformal_quantile_calibration,
    export_edge_model_v3,
    fit_conformal_quantile_offset,
)
from cirque_engine.ml.scientific_eval import (
    apply_mondrian_conformal,
    block_bootstrap_ci,
    evaluate_swe_and_qc,
    extract_14_feature_matrix,
    fit_mondrian_conformal,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel, _eval_flat_tree
from cirque_engine.ml.tracking import (
    DatasetManifest,
    ExperimentRun,
    save_dataset_manifest,
    save_experiment_run,
)
from cirque_engine.ml.train import default_weights_path, train_and_export, train_pipeline
from cirque_engine.physics.elevation import (
    freezing_and_snow_line_m,
    orographic_precip_factor,
    scale_ridge_wind,
    wet_bulb_temp_c,
)
from cirque_engine.physics.snow_quality import kuchera_slr
from cirque_engine.resorts import get_resort
from cirque_engine.schemas import ElevationBand, StationRef

# ---------------------------------------------------------------------------
# 1. Open-Meteo falsy-zero, horizon alignment, & circular wind mean
# ---------------------------------------------------------------------------


def test_open_meteo_preserves_valid_zeros_skips_null_horizon_and_rejects_non_finite() -> None:
    spec = MODEL_CATALOG["ecmwf_ifs025"]
    payload: dict[str, Any] = {
        "elevation": 0.0,
        "hourly": {
            "time": [
                "2026-12-10T00:00",
                "2026-12-10T01:00",
                "2026-12-10T02:00",
            ],
            "temperature_2m": [0.0, None, -4.0],
            "relative_humidity_2m": [0.0, 60.0, float("nan")],
            "apparent_temperature": [0.0, None, float("inf")],
            "precipitation": [0.0, None, 1.5],
            "snowfall": [0.0, None, 1.8],
            "precipitation_probability": [0.0, None, 80.0],
            "cloud_cover": [0.0, None, float("nan")],
            "visibility": [0.0, None, float("inf")],
            "wind_speed_10m": [0.0, None, 12.0],
            "wind_gusts_10m": [0.0, None, 20.0],
            "wind_direction_10m": [0.0, None, float("nan")],
            "freezing_level_height": [0.0, None, float("inf")],
            "temperature_500hPa": [0.0, None, float("nan")],
        },
    }

    run = _parse_hourly_payload(
        spec=spec,
        payload=payload,
        fallback_elevation_m=2000.0,
        initialized_at="2026-12-10T00:00:00Z",
    )
    assert run.elevation_m == 0.0
    # Timestep 1 has both temperature_2m and precipitation == None -> skipped
    assert len(run.hourly) == 2
    assert [pt.time for pt in run.hourly] == ["2026-12-10T00:00", "2026-12-10T02:00"]

    p0 = run.hourly[0]
    assert p0.temp_c == 0.0
    assert p0.rh_pct == 0.0
    assert p0.apparent_temp_c == 0.0
    assert p0.precip_mm == 0.0
    assert p0.cloud_cover_pct == 0.0
    assert p0.visibility_m == 0.0
    assert p0.wind_kph == 0.0
    assert p0.wind_dir_deg == 0.0
    assert p0.freezing_level_m == 0.0
    assert p0.temp_500hpa_c == 0.0

    # Non-finite values fall back cleanly to finite defaults / None
    p2 = run.hourly[1]
    assert p2.rh_pct == 75.0
    assert p2.apparent_temp_c == -4.0
    assert p2.cloud_cover_pct == 50.0
    assert p2.visibility_m == 10000.0
    assert p2.wind_dir_deg == 270.0
    assert p2.freezing_level_m is None
    assert p2.temp_500hpa_c is None


@pytest.mark.asyncio
async def test_open_meteo_client_preserves_zero_fallback_elevation() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "hourly": {
                    "time": ["2026-12-10T00:00"],
                    "temperature_2m": [-2.0],
                    "precipitation": [0.5],
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        om = OpenMeteoClient(client=client)
        run = await om.fetch_model(
            latitude=40.0,
            longitude=-111.0,
            spec=MODEL_CATALOG["ecmwf_ifs025"],
            elevation_m=0.0,
        )
    assert run.elevation_m == 0.0


@pytest.mark.asyncio
async def test_open_meteo_malformed_payload_does_not_abort_healthy_models() -> None:
    spec = MODEL_CATALOG["ecmwf_ifs025"]
    with pytest.raises(ValueError, match="JSON object"):
        _parse_hourly_payload(
            spec=spec,
            payload=["unexpected-list"],  # type: ignore[arg-type]
            fallback_elevation_m=2500.0,
            initialized_at="2026-12-10T00:00:00Z",
        )

    def handler(request: httpx.Request) -> httpx.Response:
        model = request.url.params.get("models")
        if model == "ecmwf_aifs025_single":
            return httpx.Response(200, json=["malformed", "list"])
        if model == "ncep_hrrr_conus":
            return httpx.Response(200, text="not-valid-json")
        return httpx.Response(
            200,
            json={
                "elevation": 2600.0,
                "hourly": {
                    "time": ["2026-12-10T00:00"],
                    "temperature_2m": [-5.0],
                    "precipitation": [1.0],
                },
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        runs = await OpenMeteoClient(client=client).fetch_multi_model(
            latitude=40.5885,
            longitude=-111.638,
            country="US",
        )
    returned_ids = {r.open_meteo_id for r in runs}
    assert returned_ids == {"ecmwf_ifs025", "ncep_nbm_conus", "gfs_seamless"}


def _make_hourly_series(
    start: datetime,
    hours: int,
    *,
    wind_dir_deg: float,
    precip_mm: float = 1.0,
) -> list[OpenMeteoHourlyPoint]:
    return [
        OpenMeteoHourlyPoint(
            time=(start + timedelta(hours=h)).isoformat(),
            temp_c=-6.0,
            rh_pct=88.0,
            apparent_temp_c=-10.0,
            precip_mm=precip_mm,
            raw_snowfall_cm=precip_mm * 1.2,
            precip_prob_pct=70.0,
            cloud_cover_pct=85.0,
            visibility_m=2000.0,
            wind_kph=18.0,
            wind_gust_kph=28.0,
            wind_dir_deg=wind_dir_deg,
            freezing_level_m=1800.0,
            temp_500hpa_c=-26.0,
        )
        for h in range(hours)
    ]


def test_build_band_forecast_aligns_horizons_ignores_empty_and_uses_circular_wind_mean() -> None:
    start = datetime(2026, 12, 10, 0, 0, tzinfo=UTC)
    band = ElevationBand(
        key="mid",
        label="Mid",
        elevation_m=2900.0,
        elevation_ft=9514.0,
        aspect_deg=0.0,
        slope_deg=0.0,
    )
    short_run = OpenMeteoModelRun(
        model_id="noaa_hrrr",
        open_meteo_id="hrrr_conus",
        display_name="NOAA HRRR",
        provider="NOAA",
        resolution_km=3.0,
        elevation_m=2600.0,
        initialized_at="2026-12-10T00:00:00Z",
        hourly=_make_hourly_series(start, 48, wind_dir_deg=350.0),
    )
    long_run = OpenMeteoModelRun(
        model_id="ecmwf_ifs",
        open_meteo_id="ecmwf_ifs025",
        display_name="ECMWF IFS",
        provider="ECMWF",
        resolution_km=9.0,
        elevation_m=2600.0,
        initialized_at="2026-12-10T00:00:00Z",
        hourly=_make_hourly_series(start, 360, wind_dir_deg=10.0),
    )
    empty_run = OpenMeteoModelRun(
        model_id="noaa_gfs",
        open_meteo_id="gfs_seamless",
        display_name="NOAA GFS",
        provider="NOAA",
        resolution_km=13.0,
        elevation_m=2600.0,
        initialized_at="2026-12-10T00:00:00Z",
        hourly=[],
    )

    fc = _build_band_forecast(
        band=band,
        runs=[empty_run, short_run, long_run],
        slr_model=SlrEnsembleModel(),
        bias_cfg=default_bias_blend_config(),
        agreement_pct=85.0,
    )
    # 48h regional model must not truncate 15-day (360h) global forecast
    assert len(fc.hourly) == 360
    # Circular mean of 350 deg and 10 deg is 0 deg (North), not arithmetic 180 deg (South)
    assert fc.hourly[0].wind_dir_deg == 0.0
    assert fc.hourly[47].wind_dir_deg == 0.0
    # After 48h, only ECMWF IFS (10 deg) remains
    assert fc.hourly[48].wind_dir_deg == 10.0

    with pytest.raises(ValueError, match="no hourly model points"):
        _build_band_forecast(
            band=band,
            runs=[empty_run],
            slr_model=SlrEnsembleModel(),
            bias_cfg=default_bias_blend_config(),
            agreement_pct=85.0,
        )


def test_elevation_physics_preserves_zero_slope_and_zero_freezing_level() -> None:
    flat_oro = orographic_precip_factor(
        ref_elevation_m=2600.0,
        target_elevation_m=2600.0,
        wind_kph=40.0,
        wind_dir_deg=330.0,
        aspect_deg=330.0,
        slope_deg=0.0,
    )
    sloped_oro = orographic_precip_factor(
        ref_elevation_m=2600.0,
        target_elevation_m=2600.0,
        wind_kph=40.0,
        wind_dir_deg=330.0,
        aspect_deg=330.0,
        slope_deg=20.0,
    )
    assert flat_oro == 1.0
    assert sloped_oro > flat_oro

    w_flat, _ = scale_ridge_wind(30.0, 45.0, 2600.0, 2600.0, slope_deg=0.0, band_key="mid")
    w_sloped, _ = scale_ridge_wind(30.0, 45.0, 2600.0, 2600.0, slope_deg=20.0, band_key="mid")
    assert w_flat < w_sloped

    frz_with_zero, _ = freezing_and_snow_line_m(
        temp_c=6.0,
        rh_pct=80.0,
        ref_elevation_m=1000.0,
        nwp_freezing_level_m=0.0,
    )
    frz_without_nwp, _ = freezing_and_snow_line_m(
        temp_c=6.0,
        rh_pct=80.0,
        ref_elevation_m=1000.0,
        nwp_freezing_level_m=None,
    )
    assert frz_with_zero < frz_without_nwp


# ---------------------------------------------------------------------------
# 2. Prevent silent overwrites of model_weights.json / --weights & allow_nan=False
# ---------------------------------------------------------------------------


def test_train_pipeline_and_backtest_do_not_write_default_weights_when_none() -> None:
    default_path = default_weights_path()
    before_bytes = default_path.read_bytes() if default_path.exists() else None

    res = train_pipeline(weights_out=None)
    assert res.weights_path is None

    run_chronological_backtest(weights_out=None)

    after_bytes = default_path.read_bytes() if default_path.exists() else None
    assert after_bytes == before_bytes


def test_train_and_export_writes_default_path_while_cli_evaluate_does_not(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import cirque_engine.ml.train as train_mod

    fake_default = tmp_path / "default_model_weights.json"
    monkeypatch.setattr(train_mod, "default_weights_path", lambda: fake_default)

    res = train_and_export()
    assert res.weights_path == fake_default
    assert fake_default.exists()

    before_bytes = fake_default.read_bytes()
    runner = CliRunner()
    eval_out = tmp_path / "scorecard.json"
    eval_res = runner.invoke(app, ["evaluate", "--output", str(eval_out)])
    assert eval_res.exit_code == 0, eval_res.output
    assert eval_out.exists()
    assert fake_default.read_bytes() == before_bytes


def test_cli_publish_never_overwrites_caller_weights(tmp_path: Path) -> None:
    default_path = default_weights_path()
    before_default = default_path.read_bytes() if default_path.exists() else None

    caller_weights = tmp_path / "caller_weights.json"
    sentinel_payload = {
        "schemaVersion": 1,
        "sentinel": "do-not-overwrite",
        "slrModel": SlrEnsembleModel().to_dict(),
        "biasBlend": default_bias_blend_config().to_dict(),
    }
    caller_bytes = json.dumps(sentinel_payload, indent=2).encode("utf-8")
    caller_weights.write_bytes(caller_bytes)

    runner = CliRunner()
    pub_dir = tmp_path / "publish_out"
    result = runner.invoke(
        app,
        [
            "publish",
            "--offline",
            "--resort",
            "alta",
            "--weights",
            str(caller_weights),
            "--out-dir",
            str(pub_dir),
        ],
    )
    assert result.exit_code == 0, result.output
    assert (pub_dir / "forecast-alta.json").exists()
    assert (pub_dir / "accuracy-scorecard.json").exists()
    assert caller_weights.read_bytes() == caller_bytes
    assert (default_path.read_bytes() if default_path.exists() else None) == before_default


def test_json_artifact_writers_enforce_allow_nan_false(tmp_path: Path) -> None:
    bad_model = EdgeModelV3(swe_bias_slope=float("nan"))
    with pytest.raises(ValueError, match="JSON compliant"):
        export_edge_model_v3(tmp_path / "edge.json", bad_model)

    bad_manifest = DatasetManifest(
        dataset_id="bad_ds",
        created_at_utc="2026-12-12T00:00:00Z",
        source="test",
        seasons=[2025],
        states=["UT"],
        station_count=1,
        row_count=1,
        r2_key="datasets/bad.parquet",
        size_bytes=1,
        sha256="0" * 64,
        columns=[float("nan")],  # type: ignore[list-item]
    )
    with pytest.raises(ValueError, match="JSON compliant"):
        save_dataset_manifest(bad_manifest, tmp_path / "datasets")

    bad_run = ExperimentRun(
        run_id="bad-run",
        created_at_utc="2026-12-12T00:00:00Z",
        git_sha="abc",
        hardware="cpu",
        dataset_id="ds",
        dataset_sha256="0" * 64,
        split={},
        hyperparameters={},
        models={"m": {"mae_cm": float("inf")}},
    )
    with pytest.raises(ValueError, match="JSON compliant"):
        save_experiment_run(bad_run, tmp_path / "runs")


# ---------------------------------------------------------------------------
# 3. Non-finite guards in physics & conformal, + _eval_flat_tree & from_dict
# ---------------------------------------------------------------------------


def test_physics_and_conformal_reject_non_finite_inputs() -> None:
    with pytest.raises(ValueError, match="finite"):
        wet_bulb_temp_c(float("nan"), 85.0)
    with pytest.raises(ValueError, match="finite"):
        wet_bulb_temp_c(-5.0, float("inf"))
    with pytest.raises(ValueError, match="finite"):
        freezing_and_snow_line_m(float("nan"), 80.0, 2000.0)
    with pytest.raises(ValueError, match="finite"):
        freezing_and_snow_line_m(-2.0, 80.0, 2000.0, nwp_freezing_level_m=float("nan"))
    with pytest.raises(ValueError, match="finite"):
        kuchera_slr(float("nan"), 85.0, 15.0)
    with pytest.raises(ValueError, match="finite"):
        kuchera_slr(-10.0, 85.0, float("nan"))
    with pytest.raises(ValueError, match="finite"):
        kuchera_slr(-10.0, 85.0, 15.0, temp_500hpa_proxy_c=float("-inf"))

    with pytest.raises(ValueError, match="finite"):
        fit_conformal_quantile_offset([1.0, float("nan")], [0.5, 0.5], [1.5, 1.5])
    with pytest.raises(ValueError, match="finite"):
        fit_conformal_quantile_offset([1.0], [0.5], [1.5], target_coverage=float("nan"))
    with pytest.raises(ValueError, match="finite"):
        apply_conformal_quantile_calibration(float("nan"), 5.0, 10.0, 1.0)
    with pytest.raises(ValueError, match="finite"):
        apply_conformal_quantile_calibration(1.0, 5.0, 10.0, float("inf"))


def test_edge_model_v3_fit_rejects_non_finite() -> None:
    feats = [
        JointQuantileFeatures(
            nwp_p10_swe_mm=5.0,
            nwp_p50_swe_mm=10.0,
            nwp_p90_swe_mm=15.0,
            nwp_model_spread_mm=2.0,
            temp_c=-8.0,
            temp_700mb_c=-12.0,
            dgz_fraction=0.5,
            ridge_wind_kph=20.0,
            windward_alignment=0.5,
            elevation_anomaly_m=100.0,
            slope_deg=20.0,
            aspect_deg=300.0,
            lake_effect_signal=0.1,
        )
        for _ in range(25)
    ]
    swe = [10.0] * 25
    slr = [12.0] * 25

    bad_swe = list(swe)
    bad_swe[3] = float("nan")
    with pytest.raises(ValueError, match="finite"):
        EdgeModelV3().fit(feats, bad_swe, slr)

    bad_feats = list(feats)
    bad_feats[0] = JointQuantileFeatures(
        nwp_p10_swe_mm=5.0,
        nwp_p50_swe_mm=10.0,
        nwp_p90_swe_mm=15.0,
        nwp_model_spread_mm=2.0,
        temp_c=float("nan"),
        temp_700mb_c=-12.0,
        dgz_fraction=0.5,
        ridge_wind_kph=20.0,
        windward_alignment=0.5,
        elevation_anomaly_m=100.0,
        slope_deg=20.0,
        aspect_deg=300.0,
        lake_effect_signal=0.1,
    )
    with pytest.raises(ValueError, match="finite"):
        EdgeModelV3().fit(bad_feats, swe, slr)

    # Clamped fields must also reject NaN and +-inf before max()/min() clamping
    clamped_fields = (
        "nwp_p10_swe_mm",
        "nwp_p50_swe_mm",
        "nwp_p90_swe_mm",
        "nwp_model_spread_mm",
        "dgz_fraction",
        "ridge_wind_kph",
        "windward_alignment",
        "slope_deg",
        "lake_effect_signal",
    )
    base_row: dict[str, float] = {
        "nwp_p10_swe_mm": 5.0,
        "nwp_p50_swe_mm": 10.0,
        "nwp_p90_swe_mm": 15.0,
        "nwp_model_spread_mm": 2.0,
        "temp_c": -8.0,
        "temp_700mb_c": -12.0,
        "dgz_fraction": 0.5,
        "ridge_wind_kph": 20.0,
        "windward_alignment": 0.5,
        "elevation_anomaly_m": 100.0,
        "slope_deg": 20.0,
        "aspect_deg": 300.0,
        "lake_effect_signal": 0.1,
    }
    for field_name in clamped_fields:
        for bad_val in (float("nan"), float("inf"), float("-inf")):
            bad_row = {**base_row, field_name: bad_val}
            with pytest.raises(ValueError, match="finite"):
                extract_14_feature_matrix([bad_row])

            bad_clamped_feats = list(feats)
            bad_clamped_feats[0] = JointQuantileFeatures(**bad_row)
            with pytest.raises(ValueError, match="finite"):
                EdgeModelV3().fit(bad_clamped_feats, swe, slr)


def test_eval_flat_tree_and_from_dict_hardening() -> None:
    x = np.zeros(4, dtype=np.float64)

    with pytest.raises(ValueError, match="empty"):
        _eval_flat_tree([], x)

    # Out-of-bounds feature index
    with pytest.raises(ValueError, match="Feature index"):
        _eval_flat_tree([{"f": 10, "t": 0.0, "l": 0, "r": 0, "v": 0.0}], x)

    # Out-of-bounds child index
    with pytest.raises(ValueError, match="child index"):
        _eval_flat_tree([{"f": 0, "t": 0.0, "l": 5, "r": 0, "v": 0.0}], x)

    # Cycle detection (must fail cleanly instead of infinite loop)
    cyclic_tree = [
        {"f": 0, "t": 1.0, "l": 1, "r": 1, "v": 0.0},
        {"f": 0, "t": 1.0, "l": 0, "r": 0, "v": 0.0},
    ]
    with pytest.raises(ValueError, match="Cycle"):
        _eval_flat_tree(cyclic_tree, x)

    # Non-finite leaf and non-finite feature value
    with pytest.raises(ValueError, match="finite"):
        _eval_flat_tree([{"f": -1, "t": 0.0, "l": -1, "r": -1, "v": float("nan")}], x)
    with pytest.raises(ValueError, match="finite"):
        _eval_flat_tree(
            [
                {"f": 0, "t": 0.0, "l": 1, "r": 1, "v": 0.0},
                {"f": -1, "t": 0.0, "l": -1, "r": -1, "v": 1.0},
            ],
            np.array([float("nan"), 0.0, 0.0, 0.0]),
        )

    # SlrEnsembleModel.from_dict validation
    with pytest.raises(ValueError, match="features"):
        SlrEnsembleModel.from_dict({"features": ["only_one"]})
    with pytest.raises(ValueError, match="finite"):
        SlrEnsembleModel.from_dict({"rfWeight": float("nan")})
    with pytest.raises(ValueError, match="cycle"):
        SlrEnsembleModel.from_dict({"rfTrees": [cyclic_tree]})

    # EdgeModelV3.from_dict validation
    with pytest.raises(ValueError, match="sweFeatures"):
        EdgeModelV3.from_dict({"sweFeatures": ["too_short"]})
    with pytest.raises(ValueError, match="slrFeatures"):
        EdgeModelV3.from_dict({"slrFeatures": ["too_short"]})
    with pytest.raises(ValueError, match="finite"):
        EdgeModelV3.from_dict({"sweBiasSlope": float("inf")})
    with pytest.raises(ValueError, match="feature index"):
        EdgeModelV3.from_dict(
            {
                "sweFeatures": list(SWE_FEATURE_NAMES),
                "slrFeatures": list(SLR_FEATURE_NAMES),
                "sweTrees": {"p50": [[{"f": 99, "t": 0.0, "l": 0, "r": 0, "v": 0.0}]]},
            }
        )
    with pytest.raises(ValueError, match="cycle"):
        EdgeModelV3.from_dict({"slrTrees": {"p50": [cyclic_tree]}})


# ---------------------------------------------------------------------------
# 4. Mondrian negative-offset p50 fix & eval edge cases
# ---------------------------------------------------------------------------


def test_apply_mondrian_conformal_negative_offset_preserves_p50() -> None:
    q = np.array([[5.0, 10.0, 15.0], [2.0, 6.0, 9.0]], dtype=np.float64)
    cond = np.array([4.0, 20.0], dtype=np.float64)
    mondrian = {
        "featureIndex": 2,
        "binEdges": [10.0],
        "lowerOffsetsCm": [-25.0, -25.0],
        "upperOffsetsCm": [-25.0, -25.0],
    }

    cal = apply_mondrian_conformal(q, cond, mondrian)
    np.testing.assert_allclose(cal[:, 1], [10.0, 6.0])
    np.testing.assert_allclose(cal[:, 0], [10.0, 6.0])
    np.testing.assert_allclose(cal[:, 2], [10.0, 6.0])
    assert np.all(cal[:, 0] <= cal[:, 1])
    assert np.all(cal[:, 1] <= cal[:, 2])


def test_scientific_eval_metrics_and_powderbench_edge_cases() -> None:
    # Empty extract_14_feature_matrix returns (0, 14) instead of crashing
    empty_mat = extract_14_feature_matrix([])
    assert empty_mat.shape == (0, 14)

    # evaluate_swe_and_qc with zero SWE emits no RuntimeWarning
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        qc = evaluate_swe_and_qc(
            obs_swe_mm=np.array([0.0, 10.0, 20.0]),
            nwp_p10_swe_mm=np.array([0.0, 8.0, 16.0]),
            nwp_p50_swe_mm=np.array([0.0, 10.0, 20.0]),
            nwp_p90_swe_mm=np.array([0.0, 12.0, 24.0]),
            obs_snow_cm=np.array([0.0, 12.0, 24.0]),
            obs_slr=np.array([10.0, 12.0, 12.0]),
            pred_snow_p50_cm=np.array([0.0, 11.5, 23.0]),
        )
    assert math.isfinite(qc["depth_and_slr_verification"]["edge_implied_slr_p50"])

    # Empty / non-finite / mismatched guards
    with pytest.raises(ValueError, match="empty"):
        fit_mondrian_conformal(np.empty((0, 3)), np.empty(0), np.empty(0), [10.0])
    with pytest.raises(ValueError, match="empty"):
        block_bootstrap_ci(np.empty(0), np.empty((0, 3)), np.empty(0))
    with pytest.raises(ValueError, match="empty"):
        evaluate_swe_and_qc(
            np.empty(0),
            np.empty(0),
            np.empty(0),
            np.empty(0),
            np.empty(0),
            np.empty(0),
            np.empty(0),
        )

    for fn in (mae, rmse, bias_error):
        with pytest.raises(ValueError, match="empty"):
            fn([], [])
        with pytest.raises(ValueError, match="finite"):
            fn([1.0, float("nan")], [1.0, 2.0])
        with pytest.raises(ValueError, match="equal length"):
            fn([1.0], [1.0, 2.0])

    with pytest.raises(ValueError, match="finite"):
        brier_score_threshold([10.0], [0.5], threshold_cm=float("nan"))
    with pytest.raises(ValueError, match="finite"):
        crps_gaussian([10.0], [10.0], [float("nan")])
    with pytest.raises(ValueError, match="finite"):
        crps_quantiles([10.0], [8.0], [float("inf")], [12.0])
    with pytest.raises(ValueError, match="finite"):
        skill_score(float("nan"), 2.0)

    # PowderBench handles sparse per-record NWP keys without KeyError
    sparse_records = [
        PowderBenchRecord(
            horizon_hours=24,
            observed_snow_cm=14.0,
            observed_slr=12.0,
            model_snow_cm={"cirque_ml_v1": 13.5, "ecmwf_ifs": 11.0, "noaa_hrrr": 12.0},
            model_slr={"cirque_ml_v1": 12.0, "ecmwf_ifs": 11.0, "noaa_hrrr": 11.5},
        ),
        PowderBenchRecord(
            horizon_hours=24,
            observed_snow_cm=18.0,
            observed_slr=13.0,
            model_snow_cm={"cirque_ml_v1": 17.5, "ecmwf_ifs": 15.0},
            model_slr={"cirque_ml_v1": 13.0, "ecmwf_ifs": 11.0},
        ),
    ]
    scorecard = build_powderbench_scorecard(sparse_records)
    assert len(scorecard.horizons) == 1

    with pytest.raises(ValueError, match="non-finite"):
        build_powderbench_scorecard(
            [
                PowderBenchRecord(
                    horizon_hours=24,
                    observed_snow_cm=float("nan"),
                    observed_slr=12.0,
                    model_snow_cm={"cirque_ml_v1": 10.0, "ecmwf_ifs": 10.0},
                    model_slr={"cirque_ml_v1": 12.0, "ecmwf_ifs": 11.0},
                )
            ]
        )


# ---------------------------------------------------------------------------
# 5. SNOTEL, NWS, & sparse CSV training
# ---------------------------------------------------------------------------


def test_snotel_timestamp_deltas_glitch_filtering_and_non_finite() -> None:
    station = StationRef(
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
                        {"date": "2026-12-07 05:00", "value": 44.0},
                        {"date": "2026-12-09 04:00", "value": 49.0},
                        {"date": "2026-12-09 05:00", "value": -99.9},  # ultrasonic glitch
                        {"date": "2026-12-09 06:00", "value": float("nan")},
                        {"date": "2026-12-10 05:00", "value": 55.0},
                    ],
                },
                {
                    "stationElement": {"elementCode": "WTEQ"},
                    "values": [{"date": "2026-12-10 05:00", "value": 12.0}],
                },
                {
                    "stationElement": {"elementCode": "TOBS"},
                    "values": [{"date": "2026-12-10 05:00", "value": -20.0}],  # cold valid temp
                },
            ],
        }
    ]
    obs = SnotelClient().parse_observations([station], payload)
    assert len(obs) == 1
    # 24h delta uses 2026-12-09 04:00 (49.0 in), skipping the -99.9 glitch at 05:00
    assert obs[0].snow_24h_cm == pytest.approx((55.0 - 49.0) * 2.54, abs=0.1)
    # 72h delta uses 2026-12-07 05:00 (44.0 in)
    assert obs[0].snow_72h_cm == pytest.approx((55.0 - 44.0) * 2.54, abs=0.1)
    # Negative temperatures are preserved (not filtered by SNWD glitch rule)
    assert obs[0].temp_c == pytest.approx((-20.0 - 32.0) * 5.0 / 9.0, abs=0.1)

    # Negative baseline (within [-5, 0]) is clamped to 0.0 so delta isn't inflated
    clamp_payload = [
        {
            "stationTriplet": "1308:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [
                        {"date": "2026-12-09 05:00", "value": -2.0},
                        {"date": "2026-12-10 05:00", "value": 5.0},
                    ],
                }
            ],
        }
    ]
    clamped = SnotelClient().parse_observations([station], clamp_payload)
    assert clamped[0].snow_24h_cm == pytest.approx(5.0 * 2.54, abs=0.1)

    # Parseable timestamps with no prior timestamp < latest_dt return 0.0 (no raw-index fallback)
    duplicate_ts_payload = [
        {
            "stationTriplet": "1308:UT:SNTL",
            "data": [
                {
                    "stationElement": {"elementCode": "SNWD"},
                    "values": [
                        {"date": "2026-12-10 05:00", "value": 10.0},
                        {"date": "2026-12-10 05:00", "value": 25.0},
                    ],
                }
            ],
        }
    ]
    dup_obs = SnotelClient().parse_observations([station], duplicate_ts_payload)
    assert dup_obs[0].snow_24h_cm == 0.0
    assert dup_obs[0].snow_72h_cm == 0.0


@pytest.mark.asyncio
async def test_nws_null_temperature_wind_units_and_user_agent() -> None:
    assert f"cirque-engine/{__version__}" in DEFAULT_USER_AGENT
    assert _parse_wind_kph("10 to 20 kt") == pytest.approx(15.0 * 1.852, abs=0.1)
    assert _parse_wind_kph("25 km/h") == 25.0
    assert _parse_wind_kph("10 to 15 mph") == pytest.approx(12.5 * 1.60934, abs=0.1)
    assert _parse_wind_kph("10 m/s") == 36.0
    assert _parse_wind_kph("Calm") == 0.0

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "properties": {
                    "periods": [
                        {
                            "startTime": "2026-12-10T06:00:00-07:00",
                            "temperature": None,
                            "temperatureUnit": None,
                            "windSpeed": "15 kt",
                            "probabilityOfPrecipitation": {"value": None},
                            "shortForecast": "Snow Showers",
                        }
                    ]
                }
            },
        )

    alta = get_resort("alta")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        pts = await NwsClient(client=client).fetch_hourly_baseline(alta)
    assert len(pts) == 1
    assert pts[0].temp_c == 0.0
    assert pts[0].wind_kph == pytest.approx(15.0 * 1.852, abs=0.1)
    assert pts[0].precip_prob_pct == 0.0


@pytest.mark.asyncio
async def test_nws_malformed_precip_probability_does_not_discard_the_baseline() -> None:
    periods = [
        {"startTime": "2026-01-10T06:00:00-07:00", "temperature": 14, "temperatureUnit": "F",
         "windSpeed": "10 mph", "probabilityOfPrecipitation": {"value": 70}},
        # Seen as a bare number / string in cached and proxied responses.
        {"startTime": "2026-01-10T07:00:00-07:00", "temperature": 14, "temperatureUnit": "F",
         "windSpeed": "10 mph", "probabilityOfPrecipitation": 80},
        {"startTime": "2026-01-10T08:00:00-07:00", "temperature": 14, "temperatureUnit": "F",
         "windSpeed": "10 mph", "probabilityOfPrecipitation": "n/a"},
        {"startTime": "2026-01-10T09:00:00-07:00", "temperature": 14, "temperatureUnit": "F",
         "windSpeed": "10 mph", "probabilityOfPrecipitation": [55]},
    ]  # fmt: skip
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, json={"properties": {"periods": periods}})
    )
    async with httpx.AsyncClient(transport=transport) as client:
        pts = await NwsClient(client=client).fetch_hourly_baseline(get_resort("alta"))
    assert [p.precip_prob_pct for p in pts] == [70.0, 80.0, 0.0, 0.0]
    assert [p.temp_c for p in pts] == [-10.0] * 4


def test_train_pipeline_sparse_csv_model_keys(tmp_path: Path) -> None:
    csv_path = tmp_path / "sparse_storms.csv"
    fieldnames = [
        "date",
        "temp_c",
        "rh_pct",
        "wind_kph",
        "precip_mm",
        "observed_precip_mm",
        "observed_slr",
        "observed_snow_cm",
        "ecmwf_ifs_precip_mm",
        "noaa_hrrr_precip_mm",
        "noaa_nbm_precip_mm",
        "noaa_gfs_precip_mm",
        "ecmwf_aifs_precip_mm",
        "dwd_icon_precip_mm",
    ]
    start = datetime(2022, 11, 1, 6, 0, tzinfo=UTC)
    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for idx in range(60):
            ts = start + timedelta(days=idx * 2)
            precip = 8.0 + (idx % 10) * 1.5
            slr = 10.0 + (idx % 6)
            writer.writerow(
                {
                    "date": ts.isoformat(),
                    "temp_c": f"{-4.0 - (idx % 8):.1f}",
                    "rh_pct": "88.0",
                    "wind_kph": f"{15.0 + (idx % 5) * 3.0:.1f}",
                    "precip_mm": f"{precip:.2f}",
                    "observed_precip_mm": f"{precip:.2f}",
                    "observed_slr": f"{slr:.2f}",
                    "observed_snow_cm": f"{(precip * slr) / 10.0:.2f}",
                    "ecmwf_ifs_precip_mm": f"{precip * 0.92:.2f}",
                    "noaa_hrrr_precip_mm": f"{precip * 0.96:.2f}",
                    "noaa_nbm_precip_mm": f"{precip * 0.94:.2f}",
                    "noaa_gfs_precip_mm": f"{precip * 0.86:.2f}",
                    # Row 0 lacks ecmwf_aifs; odd rows have it; even rows have dwd_icon
                    "ecmwf_aifs_precip_mm": f"{precip * 0.90:.2f}" if idx % 2 == 1 else "",
                    "dwd_icon_precip_mm": f"{precip * 0.91:.2f}" if idx % 2 == 0 else "",
                }
            )

    res = train_pipeline(data_csv=csv_path, weights_out=None)
    assert res.weights_path is None
    assert "ecmwf_aifs" in res.bias_config.models
    assert "dwd_icon" in res.bias_config.models
    assert res.bias_config.horizon_weights, "horizon_weights should be populated on sparse CSVs"
    assert "short" in res.bias_config.horizon_weights
    assert sum(res.bias_config.horizon_weights["short"].values()) == pytest.approx(1.0, abs=1e-4)
    assert math.isfinite(res.bias_config.spread_scale)
    assert math.isfinite(res.test_snow_mae_cm)
    assert math.isfinite(res.test_slr_mae)

    # Direct fit_bias_blend_config check: sparse optional models must not collapse spread_scale
    rng = np.random.default_rng(123)
    n = 90
    obs = rng.uniform(5.0, 25.0, size=n)
    sparse_aifs = np.where(np.arange(n) % 2 == 0, obs * 0.90 + rng.normal(0.0, 2.0, size=n), np.nan)
    sparse_icon = np.where(np.arange(n) % 2 == 1, obs * 0.92 + rng.normal(0.0, 2.0, size=n), np.nan)
    cfg = fit_bias_blend_config(
        model_precips={
            "ecmwf_ifs": obs * 0.95 + rng.normal(0.0, 2.5, size=n),
            "noaa_hrrr": obs * 0.98 + rng.normal(0.0, 2.2, size=n),
            "ecmwf_aifs": sparse_aifs,
            "dwd_icon": sparse_icon,
        },
        observed_precip_mm=obs,
        horizons=np.array([24, 48, 72] * (n // 3), dtype=np.float64),
    )
    assert set(cfg.horizon_weights.keys()) == {"short", "mid", "extended"}
    assert cfg.spread_scale != 1.05
    assert 0.75 <= cfg.spread_scale <= 2.5
