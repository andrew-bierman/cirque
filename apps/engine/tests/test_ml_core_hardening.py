"""Hardening tests for the core ML package: validation, round trips, determinism, tracking.

Everything here is offline and CPU-only: tiny seeded synthetic fixtures, single-threaded fits.
"""

from __future__ import annotations

import csv
import json
import math
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    apply_precip_bias_correction,
    blend_model_precip,
    calibrate_snow_on_validation,
    default_bias_blend_config,
    fit_bias_blend_config,
)
from cirque_engine.ml.features import (
    FEATURE_NAMES,
    StormFeatureInput,
    extract_feature_matrix,
    extract_feature_vector,
)
from cirque_engine.ml.joint_quantile import (
    SLR_FEATURE_NAMES,
    SWE_FEATURE_NAMES,
    EdgeModelV3,
    JointQuantileFeatures,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    predict_joint_quantile_snow,
    validate_edge_model_payload,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel, read_weights_json
from cirque_engine.ml.tracking import (
    ExperimentRun,
    atomic_write_text,
    render_leaderboard_markdown,
    save_experiment_run,
)
from cirque_engine.ml.train import (
    chronological_split,
    default_weights_path,
    generate_wasatch_benchmark_dataset,
    load_storm_csv,
    load_weights_artifact,
    train_pipeline,
    validate_weights_artifact,
)

SHIPPED_WEIGHTS = Path(__file__).resolve().parents[1] / "artifacts" / "model_weights.json"


def _storm(**overrides: Any) -> StormFeatureInput:
    base: dict[str, Any] = {
        "temp_c": -8.0,
        "rh_pct": 88.0,
        "wind_kph": 18.0,
        "precip_mm": 12.0,
        "lapse_rate": 6.2,
        "elevation_m": 2900.0,
    }
    base.update(overrides)
    return StormFeatureInput(**base)


def _slr_training_set(n: int = 80, seed: int = 11) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    samples = [
        _storm(
            temp_c=float(rng.uniform(-16.0, -1.0)),
            rh_pct=float(rng.uniform(70.0, 98.0)),
            wind_kph=float(rng.uniform(5.0, 50.0)),
            precip_mm=float(rng.uniform(2.0, 30.0)),
        )
        for _ in range(n)
    ]
    X = extract_feature_matrix(samples)
    y = np.clip(X[:, FEATURE_NAMES.index("kuchera_prior")] + rng.normal(0.0, 0.8, size=n), 2, 24)
    return X, y


def _joint_features(rng: np.random.Generator) -> JointQuantileFeatures:
    base = float(rng.uniform(4.0, 30.0))
    spread = float(rng.uniform(1.0, 6.0))
    temp_c = float(rng.uniform(-16.0, -2.0))
    return JointQuantileFeatures(
        nwp_p10_swe_mm=max(0.0, base - spread),
        nwp_p50_swe_mm=base,
        nwp_p90_swe_mm=base + 1.3 * spread,
        nwp_model_spread_mm=spread,
        temp_c=temp_c,
        temp_700mb_c=temp_c - 4.5,
        dgz_fraction=float(rng.uniform(0.1, 0.95)),
        ridge_wind_kph=float(rng.uniform(5.0, 60.0)),
        windward_alignment=float(rng.uniform(-0.8, 0.95)),
        elevation_anomaly_m=float(rng.uniform(-150.0, 450.0)),
        slope_deg=float(rng.uniform(10.0, 38.0)),
        aspect_deg=float(rng.uniform(0.0, 360.0)),
        lake_effect_signal=float(rng.uniform(0.0, 0.8)),
    )


def _joint_training_set(
    n: int = 90, seed: int = 5
) -> tuple[list[JointQuantileFeatures], list[float], list[float]]:
    rng = np.random.default_rng(seed)
    feats = [_joint_features(rng) for _ in range(n)]
    swe = [
        max(0.0, f.nwp_p50_swe_mm * (1.0 + 0.15 * f.windward_alignment) + float(rng.normal(0, 1.5)))
        for f in feats
    ]
    slr = [
        float(
            np.clip(
                11.0 + 4.0 * f.dgz_fraction - 0.08 * f.ridge_wind_kph + rng.normal(0, 0.9), 4, 22
            )
        )
        for f in feats
    ]
    return feats, swe, slr


def _write_storm_csv(path: Path, n: int = 150, seed: int = 3, **cell_overrides: str) -> Path:
    """Seeded synthetic storm CSV spanning the 2023-10 / 2024-10 seasonal split boundaries."""
    rng = np.random.default_rng(seed)
    fieldnames = [
        "date",
        "temp_c",
        "rh_pct",
        "wind_kph",
        "precip_mm",
        "observed_precip_mm",
        "observed_slr",
        "observed_snow_cm",
        "horizon_hours",
        "ecmwf_ifs_precip_mm",
        "noaa_hrrr_precip_mm",
        "noaa_nbm_precip_mm",
        "noaa_gfs_precip_mm",
    ]
    start = datetime(2022, 11, 1, 6, 0, tzinfo=UTC)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for idx in range(n):
            precip = float(rng.uniform(4.0, 28.0))
            temp_c = float(rng.uniform(-15.0, -2.0))
            slr = float(np.clip(9.0 - 0.55 * temp_c + rng.normal(0.0, 1.0), 4.0, 22.0))
            row = {
                "date": (start + timedelta(days=6 * idx)).isoformat(),
                "temp_c": f"{temp_c:.2f}",
                "rh_pct": f"{rng.uniform(75.0, 97.0):.1f}",
                "wind_kph": f"{rng.uniform(6.0, 45.0):.1f}",
                "precip_mm": f"{precip:.2f}",
                "observed_precip_mm": f"{precip:.2f}",
                "observed_slr": f"{slr:.2f}",
                "observed_snow_cm": f"{precip * slr / 10.0:.2f}",
                "horizon_hours": str((24, 48, 72)[idx % 3]),
                "ecmwf_ifs_precip_mm": f"{max(0.0, precip * 0.92 + rng.normal(0, 1.5)):.2f}",
                "noaa_hrrr_precip_mm": f"{max(0.0, precip * 0.96 + rng.normal(0, 1.4)):.2f}",
                "noaa_nbm_precip_mm": f"{max(0.0, precip * 0.94 + rng.normal(0, 1.6)):.2f}",
                "noaa_gfs_precip_mm": f"{max(0.0, precip * 0.86 + rng.normal(0, 2.2)):.2f}",
            }
            if idx == 4:
                row.update(cell_overrides)
            writer.writerow(row)
    return path


def _temp_files(directory: Path) -> list[Path]:
    return [p for p in directory.iterdir() if p.name.endswith(".tmp")]


# ---------------------------------------------------------------------------
# features.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("precip_mm", float("nan")),
        ("lapse_rate", float("inf")),
        ("elevation_m", float("nan")),
        ("aspect_deg", float("inf")),
        ("slope_deg", float("nan")),
        ("storm_intensity", float("nan")),
        ("temp_500hpa_proxy", float("-inf")),
        ("precip_mm", None),
    ],
)
def test_feature_vector_rejects_non_finite_inputs_by_name(field: str, value: Any) -> None:
    with pytest.raises(ValueError, match=field):
        extract_feature_vector(_storm(**{field: value}))


def test_feature_vector_edge_inputs_stay_finite_and_ordered() -> None:
    # Zero precip, saturated/over-range humidity, calm wind, and absurd temperatures.
    for sample in (
        _storm(precip_mm=0.0, wind_kph=0.0),
        _storm(rh_pct=150.0),
        _storm(rh_pct=0.0),
        _storm(temp_c=-90.0),
        _storm(temp_c=1e160),  # used to raise OverflowError from (t / 4.5) ** 2
    ):
        vec = extract_feature_vector(sample)
        assert vec.shape == (len(FEATURE_NAMES),)
        assert np.all(np.isfinite(vec))

    vec = extract_feature_vector(_storm(precip_mm=0.0))
    assert vec[FEATURE_NAMES.index("precip_mm")] == 0.0
    assert vec[FEATURE_NAMES.index("storm_intensity")] == 0.0
    # Column order is the contract between training and the serialized trees.
    assert vec[FEATURE_NAMES.index("temp_c")] == -8.0
    assert vec[FEATURE_NAMES.index("elevation_m")] == 2900.0


# ---------------------------------------------------------------------------
# bias_blend.py
# ---------------------------------------------------------------------------


def test_blend_ignores_missing_model_instead_of_counting_it_as_dry() -> None:
    cfg = default_bias_blend_config()
    clean = blend_model_precip({"ecmwf_ifs": 10.0, "noaa_gfs": 12.0}, cfg, horizon_hours=24.0)
    with_nan = blend_model_precip(
        {"ecmwf_ifs": 10.0, "noaa_gfs": 12.0, "noaa_hrrr": float("nan")}, cfg, horizon_hours=24.0
    )
    # Before the fix max(0.0, nan) == 0.0 pulled the consensus toward zero.
    assert with_nan[:3] == clean[:3]
    assert "noaa_hrrr" not in with_nan[3]
    assert sum(with_nan[3].values()) == pytest.approx(1.0)

    assert blend_model_precip({"noaa_hrrr": float("nan")}, cfg) == (0.0, 0.0, 0.0, {})
    with pytest.raises(ValueError, match="noaa_hrrr"):
        apply_precip_bias_correction("noaa_hrrr", float("nan"), cfg)
    with pytest.raises(ValueError, match="horizon_hours"):
        blend_model_precip({"ecmwf_ifs": 10.0}, cfg, horizon_hours=float("nan"))


@pytest.mark.parametrize(
    ("mutate", "match"),
    [
        (lambda d: d["models"]["ecmwf_ifs"].update(scale=float("nan")), "scale"),
        (lambda d: d["models"]["ecmwf_ifs"].update(baseWeight=-0.1), "baseWeight"),
        (lambda d: d["models"].update(ecmwf_ifs=[1.0, 0.0]), "ecmwf_ifs"),
        (lambda d: d.update(models=["ecmwf_ifs"]), "models"),
        (lambda d: d.update(spreadScale="wide"), "spreadScale"),
        (lambda d: d.update(horizonWeights={"short": [0.5, 0.5]}), "horizonWeights"),
        (lambda d: d.update(horizonWeights={"short": {"ecmwf_ifs": float("inf")}}), "horizonW"),
        (lambda d: d["snowCalibration"].update(offsetCm=None), "offsetCm"),
        (lambda d: d.update(quantileZ10=2.0), "quantileZ10"),
    ],
)
def test_bias_blend_from_dict_rejects_malformed_payloads(mutate: Any, match: str) -> None:
    payload = default_bias_blend_config().to_dict()
    mutate(payload)
    with pytest.raises(ValueError, match=match):
        BiasBlendConfig.from_dict(payload)


def test_bias_blend_from_dict_rejects_non_mapping_and_round_trips() -> None:
    with pytest.raises(ValueError, match="mapping"):
        BiasBlendConfig.from_dict([])  # type: ignore[arg-type]
    cfg = default_bias_blend_config()
    assert BiasBlendConfig.from_dict(cfg.to_dict()).to_dict() == cfg.to_dict()
    assert BiasBlendConfig.from_dict({}).to_dict() == BiasBlendConfig().to_dict()


def test_bias_fit_and_calibration_reject_bad_shapes_and_empty_inputs() -> None:
    obs = np.linspace(2.0, 20.0, 30)
    with pytest.raises(ValueError, match="at least one model"):
        fit_bias_blend_config({}, obs)
    with pytest.raises(ValueError, match="shape"):
        fit_bias_blend_config({"ecmwf_ifs": obs[:-1]}, obs)
    with pytest.raises(ValueError, match="horizons"):
        fit_bias_blend_config({"ecmwf_ifs": obs}, obs, horizons=np.full(5, 24.0))
    with pytest.raises(ValueError, match="no finite"):
        fit_bias_blend_config({"ecmwf_ifs": obs}, np.full(30, np.nan))

    cfg = default_bias_blend_config()
    good = {
        "val_p50_mm": obs,
        "val_inter_model_std_mm": np.full(30, 1.5),
        "val_slr": np.full(30, 12.0),
        "val_horizons_h": np.full(30, 24.0),
        "obs_snow_cm": obs * 1.2,
    }
    assert math.isfinite(calibrate_snow_on_validation(cfg, **good).snow_calibration_scale)
    bad_nan = dict(good, obs_snow_cm=np.where(np.arange(30) == 3, np.nan, obs))
    with pytest.raises(ValueError, match="obs_snow_cm"):
        calibrate_snow_on_validation(cfg, **bad_nan)
    with pytest.raises(ValueError, match="val_slr"):
        calibrate_snow_on_validation(cfg, **dict(good, val_slr=np.full(29, 12.0)))


# ---------------------------------------------------------------------------
# slr_model.py: degenerate training inputs, feature-order contract, weights files
# ---------------------------------------------------------------------------


def test_slr_fit_rejects_degenerate_training_inputs() -> None:
    X, y = _slr_training_set(n=40)
    model = SlrEnsembleModel()
    with pytest.raises(ValueError, match="at least 10"):
        model.fit(np.empty((0, len(FEATURE_NAMES))), np.empty(0))
    with pytest.raises(ValueError, match="at least 10"):
        model.fit(X[:1], y[:1])
    with pytest.raises(ValueError, match="2D"):
        model.fit(X[:, 0], y)
    with pytest.raises(ValueError, match="feature columns"):
        model.fit(X[:, :5], y)
    with pytest.raises(ValueError, match="rows"):
        model.fit(X, y[:-1])
    with pytest.raises(ValueError, match="constant"):
        model.fit(X, np.full(len(y), 12.0))
    with pytest.raises(ValueError, match="constant"):
        model.fit(np.tile(X[0], (len(y), 1)), y)
    with pytest.raises(ValueError, match="finite"):
        model.fit(np.where(np.arange(X.size).reshape(X.shape) == 7, np.nan, X), y)
    assert not model.is_trained


def test_slr_predict_and_tuning_validate_shapes() -> None:
    X, y = _slr_training_set(n=40)
    model = SlrEnsembleModel().fit(X, y, n_estimators_rf=4, n_estimators_lgbm=4)
    with pytest.raises(ValueError, match="feature columns"):
        model.predict_raw_ml(X[:, :-1])
    with pytest.raises(ValueError, match="feature columns"):
        model.predict_raw_ml(X[0])
    samples = [_storm(temp_c=-3.0 - i) for i in range(12)]
    with pytest.raises(ValueError, match="val_y"):
        model.tune_blend_weights(samples, np.full(11, 12.0))
    with pytest.raises(ValueError, match="finite"):
        model.tune_blend_weights(samples, np.array([12.0] * 11 + [np.nan]))


def test_weights_with_reordered_feature_names_are_refused() -> None:
    X, y = _slr_training_set(n=40)
    payload = SlrEnsembleModel().fit(X, y, n_estimators_rf=3, n_estimators_lgbm=3).to_dict()
    swapped = list(payload["features"])
    swapped[0], swapped[1] = swapped[1], swapped[0]
    # Same length, different column order: used to load and silently mis-route every split.
    with pytest.raises(ValueError, match="feature order"):
        SlrEnsembleModel.from_dict({**payload, "features": swapped})

    swe_swapped = list(SWE_FEATURE_NAMES)
    swe_swapped[4], swe_swapped[5] = swe_swapped[5], swe_swapped[4]
    with pytest.raises(ValueError, match="sweFeatures"):
        EdgeModelV3.from_dict({"sweFeatures": swe_swapped})
    slr_renamed = [*SLR_FEATURE_NAMES[:-1], "something_else"]
    with pytest.raises(ValueError, match="slrFeatures"):
        EdgeModelV3.from_dict({"slrFeatures": slr_renamed})


def test_half_loaded_models_are_refused_instead_of_silently_falling_back() -> None:
    X, y = _slr_training_set(n=40)
    payload = SlrEnsembleModel().fit(X, y, n_estimators_rf=3, n_estimators_lgbm=3).to_dict()
    with pytest.raises(ValueError, match="incomplete"):
        SlrEnsembleModel.from_dict({**payload, "lgbmTrees": []})
    with pytest.raises(ValueError, match="rfWeight"):
        SlrEnsembleModel.from_dict({**payload, "rfWeight": 1.7})
    # Both forests empty stays a valid physics-only fallback.
    assert not SlrEnsembleModel.from_dict({**payload, "rfTrees": [], "lgbmTrees": []}).is_trained

    feats, swe, slr = _joint_training_set()
    edge = EdgeModelV3().fit(feats, swe, slr, n_estimators=3).to_dict()
    partial = {**edge, "slrTrees": {"p50": edge["slrTrees"]["p50"]}}
    with pytest.raises(ValueError, match="incomplete"):
        EdgeModelV3.from_dict(partial)
    with pytest.raises(ValueError, match="mlp"):
        EdgeModelV3.from_dict({**edge, "mlp": [1, 2, 3]})


@pytest.mark.parametrize(
    ("text", "match"),
    [
        ("{not json", "not valid JSON"),
        ("[1, 2, 3]", "JSON object"),
        ('{"schemaVersion": 2, "slrModel": {}, "biasBlend": {}}', "schemaVersion"),
        ('{"schemaVersion": 1, "slrModel": {"rfWeight": NaN}, "biasBlend": {}}', "not valid JSON"),
        ('{"schemaVersion": 1, "biasBlend": {}}', "slrModel"),
        ('{"schemaVersion": 1, "slrModel": {}, "biasBlend": {"models": 3}}', "models"),
    ],
)
def test_weights_file_load_errors_are_clear(tmp_path: Path, text: str, match: str) -> None:
    bad = tmp_path / "weights.json"
    bad.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError, match=match) as excinfo:
        load_weights_artifact(bad)
    assert "weights.json" in str(excinfo.value)

    with pytest.raises(FileNotFoundError):
        load_weights_artifact(tmp_path / "absent.json")


def test_shipped_model_weights_still_load_and_predict() -> None:
    """Backward compatibility: the committed artifact must pass the stricter loaders."""
    raw = read_weights_json(SHIPPED_WEIGHTS)
    assert raw["slrModel"]["features"] == list(FEATURE_NAMES)
    slr_model, bias_cfg = load_weights_artifact(SHIPPED_WEIGHTS)
    assert slr_model.is_trained
    assert SlrEnsembleModel.from_weights_file(SHIPPED_WEIGHTS).to_dict() == slr_model.to_dict()
    assert bias_cfg.to_dict() == raw["biasBlend"]

    slr = slr_model.predict_sample(_storm(temp_c=-10.0, precip_mm=20.0))
    assert 4.0 <= slr <= 24.0
    p10, p50, p90, weights = blend_model_precip(
        {"ecmwf_ifs": 14.0, "noaa_hrrr": 16.0, "noaa_gfs": 11.0}, bias_cfg, horizon_hours=48.0
    )
    assert 0.0 <= p10 <= p50 <= p90
    assert sum(weights.values()) == pytest.approx(1.0)


def test_default_weights_path_env_override(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("CIRQUE_WEIGHTS_PATH", raising=False)
    assert default_weights_path() == SHIPPED_WEIGHTS
    monkeypatch.setenv("CIRQUE_WEIGHTS_PATH", str(tmp_path / "w.json"))
    assert default_weights_path() == tmp_path / "w.json"
    monkeypatch.setenv("CIRQUE_WEIGHTS_PATH", "")
    assert default_weights_path() == SHIPPED_WEIGHTS


# ---------------------------------------------------------------------------
# train.py: splits, CSV loading, no silent synthetic fallback
# ---------------------------------------------------------------------------


def test_chronological_split_validates_arguments() -> None:
    records = generate_wasatch_benchmark_dataset(seasons=(2022,), events_per_season=30)
    with pytest.raises(ValueError, match="train_frac"):
        chronological_split(records, train_frac=0.9, val_frac=0.2)
    with pytest.raises(ValueError, match="val_start"):
        chronological_split(
            records,
            val_start=datetime(2022, 3, 1, tzinfo=UTC),
            test_start=datetime(2022, 1, 1, tzinfo=UTC),
        )
    with pytest.raises(ValueError, match="timezone"):
        chronological_split(
            records, val_start=datetime(2022, 1, 1), test_start=datetime(2022, 3, 1)
        )
    # All-identical timestamps cannot be split without leakage.
    same_ts = [records[0]] * 25
    with pytest.raises(ValueError, match="empty partition"):
        chronological_split(same_ts)

    split = chronological_split(records, train_frac=0.6, val_frac=0.2)
    train_ts = {r.timestamp for r in split.train}
    assert train_ts.isdisjoint({r.timestamp for r in split.val + split.test})
    assert max(train_ts) < min(r.timestamp for r in split.val)


def test_load_storm_csv_names_the_bad_cell(tmp_path: Path) -> None:
    good = load_storm_csv(_write_storm_csv(tmp_path / "good.csv", n=30))
    assert len(good) == 30
    assert all(math.isfinite(v) for r in good for v in r.model_precips_mm.values())

    nan_path = _write_storm_csv(tmp_path / "nan.csv", n=30, observed_slr="nan")
    with pytest.raises(ValueError, match=r"line 6: 'observed_slr' must be finite"):
        load_storm_csv(nan_path)
    text_path = _write_storm_csv(tmp_path / "text.csv", n=30, temp_c="cold")
    with pytest.raises(ValueError, match=r"line 6: 'temp_c' is not a number"):
        load_storm_csv(text_path)
    blank_path = _write_storm_csv(tmp_path / "blank.csv", n=30, precip_mm="")
    with pytest.raises(ValueError, match="missing value for 'precip_mm'"):
        load_storm_csv(blank_path)
    date_path = _write_storm_csv(tmp_path / "date.csv", n=30, date="yesterday")
    with pytest.raises(ValueError, match="ISO timestamp"):
        load_storm_csv(date_path)

    header_only = tmp_path / "header.csv"
    header_only.write_text("date,temp_c,precip_mm,observed_slr\n", encoding="utf-8")
    with pytest.raises(ValueError, match="no data rows"):
        load_storm_csv(header_only)
    missing_col = tmp_path / "cols.csv"
    missing_col.write_text("date,temp_c\n2024-01-01,-5\n", encoding="utf-8")
    with pytest.raises(ValueError, match="observed_slr"):
        load_storm_csv(missing_col)
    with pytest.raises(FileNotFoundError):
        load_storm_csv(tmp_path / "absent.csv")


def test_train_pipeline_never_silently_substitutes_synthetic_data(tmp_path: Path) -> None:
    out = tmp_path / "weights.json"
    # A requested-but-missing real CSV used to fall through to the synthetic benchmark.
    with pytest.raises(FileNotFoundError, match="real_csv"):
        train_pipeline(real_csv=tmp_path / "missing_real.csv", weights_out=out)
    with pytest.raises(FileNotFoundError, match="data_csv"):
        train_pipeline(data_csv=tmp_path / "missing.csv", weights_out=out)
    assert not out.exists()


def test_validate_weights_artifact_requires_both_blocks() -> None:
    with pytest.raises(ValueError, match="JSON object"):
        validate_weights_artifact([])
    with pytest.raises(ValueError, match="schemaVersion"):
        validate_weights_artifact({"slrModel": {}, "biasBlend": {}})
    with pytest.raises(ValueError, match="biasBlend"):
        validate_weights_artifact({"schemaVersion": 1, "slrModel": {}})
    # bool is an int subclass; True must not pass as schemaVersion 1.
    with pytest.raises(ValueError, match="schemaVersion"):
        validate_weights_artifact({"schemaVersion": True, "slrModel": {}, "biasBlend": {}})


# ---------------------------------------------------------------------------
# joint_quantile.py: export validation, atomicity, NaN guards
# ---------------------------------------------------------------------------


def _valid_mlp() -> dict[str, Any]:
    return {
        "inputMean": [0.0] * 14,
        "inputStd": [1.0] * 14,
        "conformalOffsetCm": 0.5,
        "layers": [
            {
                "weight": [[0.01] * 14 for _ in range(4)],
                "bias": [0.0] * 4,
                "lnWeight": [1.0] * 4,
                "lnBias": [0.0] * 4,
            },
            {"weight": [[0.1] * 4 for _ in range(3)], "bias": [0.0] * 3},
        ],
        "mondrianConformal": {
            "featureIndex": 1,
            "binEdges": [5.0, 15.0],
            "lowerOffsetsCm": [0.1, 0.2, 0.3],
            "upperOffsetsCm": [0.4, 0.5, 0.6],
            "binCounts": [10, 20, 30],
            "alpha": 0.2,
        },
    }


def _mlp_with(path: tuple[Any, ...], value: Any) -> dict[str, Any]:
    mlp = _valid_mlp()
    node: Any = mlp
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = value
    return mlp


@pytest.mark.parametrize(
    ("mlp", "match"),
    [
        (_mlp_with(("inputMean",), [0.0] * 13), "inputMean"),
        (_mlp_with(("inputStd",), [1.0] * 13 + [-1.0]), "inputStd"),
        (_mlp_with(("conformalOffsetCm",), None), "conformalOffsetCm"),
        (_mlp_with(("layers",), _valid_mlp()["layers"][:1]), "at least 2"),
        # Shape mismatches pass the zod schema but make the TS forward pass emit NaN.
        (_mlp_with(("layers", 0, "weight"), [[0.01] * 13 for _ in range(4)]), "weight"),
        (_mlp_with(("layers", 0, "bias"), [0.0] * 5), "rows"),
        (_mlp_with(("layers", 0, "lnWeight"), [1.0] * 3), "lnWeight"),
        (_mlp_with(("layers", 1, "weight"), [[0.1] * 4 for _ in range(2)]), "rows"),
        (_mlp_with(("layers", 1, "weight", 0, 0), float("nan")), "JSON compliant"),
        (_mlp_with(("mondrianConformal", "featureIndex"), 14), "featureIndex"),
        (_mlp_with(("mondrianConformal", "lowerOffsetsCm"), []), "lowerOffsetsCm"),
        (_mlp_with(("mondrianConformal", "alpha"), 0.0), "alpha"),
    ],
)
def test_export_rejects_mlp_the_edge_reader_would_drop(
    tmp_path: Path, mlp: dict[str, Any], match: str
) -> None:
    out = tmp_path / "edge.json"
    with pytest.raises(ValueError, match=match):
        export_edge_model_v3(out, EdgeModelV3(mlp=mlp))
    assert not out.exists()


def test_export_rejects_two_output_mlp_head(tmp_path: Path) -> None:
    mlp = _valid_mlp()
    mlp["layers"][1] = {"weight": [[0.1] * 4 for _ in range(2)], "bias": [0.0] * 2}
    with pytest.raises(ValueError, match="p10/p50/p90"):
        export_edge_model_v3(tmp_path / "edge.json", EdgeModelV3(mlp=mlp))


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        ({"swe_bias_slope": 0.0}, "sweBiasSlope"),
        ({"slr_base": -1.0}, "slrBase"),
        ({"slr_dgz_boost": -0.5}, "slrDgzBoost"),
        ({"windward_orographic_gain": float("inf")}, "JSON compliant"),
        ({"version": ""}, "version"),
    ],
)
def test_export_rejects_scalars_the_edge_schema_rejects(
    tmp_path: Path, kwargs: dict[str, Any], match: str
) -> None:
    with pytest.raises(ValueError, match=match):
        export_edge_model_v3(tmp_path / "edge.json", EdgeModelV3(**kwargs))
    assert list(tmp_path.iterdir()) == []


def test_failed_export_leaves_existing_weights_untouched(tmp_path: Path) -> None:
    out = tmp_path / "edge.json"
    export_edge_model_v3(out, EdgeModelV3(mlp=_valid_mlp()))
    before = out.read_bytes()
    validate_edge_model_payload(json.loads(before))

    with pytest.raises(ValueError, match="exceeds"):
        export_edge_model_v3(out, EdgeModelV3(mlp=_valid_mlp()), max_bytes=32)
    with pytest.raises(ValueError, match="sweSpreadScale"):
        export_edge_model_v3(out, EdgeModelV3(swe_spread_scale=-1.0))
    feats, swe, slr = _joint_training_set()
    half = EdgeModelV3().fit(feats, swe, slr, n_estimators=3)
    half.slr_trees.pop("p90")
    with pytest.raises(ValueError, match="cannot be reloaded"):
        export_edge_model_v3(out, half)

    assert out.read_bytes() == before
    assert _temp_files(tmp_path) == []


def test_atomic_write_cleans_up_and_preserves_target_on_failure(tmp_path: Path) -> None:
    target = tmp_path / "nested" / "record.json"
    atomic_write_text(target, "first")
    assert target.read_text(encoding="utf-8") == "first"
    with pytest.raises(UnicodeEncodeError):
        atomic_write_text(target, "bad \ud800 surrogate")
    assert target.read_text(encoding="utf-8") == "first"
    assert _temp_files(target.parent) == []


def test_edge_fit_rejects_degenerate_training_inputs() -> None:
    feats, swe, slr = _joint_training_set(n=30)
    with pytest.raises(ValueError, match="at least 20"):
        EdgeModelV3().fit([], [], [])
    with pytest.raises(ValueError, match="at least 20"):
        EdgeModelV3().fit(feats[:1], swe[:1], slr[:1])
    with pytest.raises(ValueError, match="lengths must match"):
        EdgeModelV3().fit(feats, swe[:-1], slr)
    with pytest.raises(ValueError, match="observed_slr is constant"):
        EdgeModelV3().fit(feats, swe, [12.0] * len(feats))
    # Negative SWE clips to zero, so an all-negative target is constant after clipping.
    with pytest.raises(ValueError, match="observed_swe_mm is constant"):
        EdgeModelV3().fit(feats, [-1.0 - i for i in range(len(feats))], slr)
    with pytest.raises(ValueError, match="all constant"):
        EdgeModelV3().fit([feats[0]] * len(feats), swe, slr)
    with pytest.raises(ValueError, match="n_estimators"):
        EdgeModelV3().fit(feats, swe, slr, n_estimators=0)


def test_joint_prediction_and_skill_reject_non_finite_inputs() -> None:
    feat = _joint_features(np.random.default_rng(1))
    as_dict = {name: getattr(feat, name) for name in feat.__dataclass_fields__}
    # NaN used to be clamped by max(0.0, nan) into a confident all-zero forecast.
    for field in ("nwp_p50_swe_mm", "temp_c", "ridge_wind_kph", "aspect_deg"):
        with pytest.raises(ValueError, match=field):
            predict_joint_quantile_snow({**as_dict, field: float("nan")})
    with pytest.raises(ValueError, match="nwp_p90_swe_mm"):
        predict_joint_quantile_snow({**as_dict, "nwp_p90_swe_mm": float("inf")})

    good = {"observed_snow_cm": 10.0, "snow_p10_cm": 5.0, "snow_p50_cm": 9.0, "snow_p90_cm": 14.0}
    assert math.isfinite(evaluate_probabilistic_skill([good])["crps_cm"])
    with pytest.raises(ValueError, match="record 1"):
        evaluate_probabilistic_skill([good, {**good, "observed_snow_cm": float("nan")}])
    with pytest.raises(ValueError, match="p90"):
        evaluate_probabilistic_skill([{**good, "snow_p90_cm": float("inf")}])


# ---------------------------------------------------------------------------
# tracking.py
# ---------------------------------------------------------------------------


def _run(run_id: str = "run-20261224-000000-test", **overrides: Any) -> ExperimentRun:
    fields: dict[str, Any] = {
        "run_id": run_id,
        "created_at_utc": "2026-12-24T00:00:00Z",
        "git_sha": "abc1234",
        "hardware": "cpu",
        "dataset_id": "ds",
        "dataset_sha256": "0" * 64,
        "split": {"holdout_season": 2025},
        "hyperparameters": {"n_estimators": 8},
        "models": {"Cirque EdgeModelV3 (LGBM+Conformal)": {"mae_cm": 3.5, "crps_cm": 2.5}},
    }
    fields.update(overrides)
    return ExperimentRun(**fields)


def test_run_record_serializes_numpy_types(tmp_path: Path) -> None:
    run = _run(
        split={"n_train": np.int64(120), "seasons": np.array([2023, 2024])},
        hyperparameters={"lr": np.float32(0.25), "flag": np.bool_(True), "out": tmp_path},
        models={"m": {"mae_cm": np.float64(3.25), "coverage_80pct": np.float32(0.5)}},
        artifact_size_bytes=np.int64(4096),
    )
    saved = json.loads(save_experiment_run(run, tmp_path / "runs").read_text(encoding="utf-8"))
    assert saved["split"] == {"n_train": 120, "seasons": [2023, 2024]}
    assert saved["hyperparameters"] == {"lr": 0.25, "flag": True, "out": str(tmp_path)}
    assert saved["models"]["m"] == {"mae_cm": 3.25, "coverage_80pct": 0.5}
    assert saved["artifact_size_bytes"] == 4096

    with pytest.raises(ValueError, match="JSON compliant"):
        save_experiment_run(_run("nan-run", models={"m": {"mae_cm": np.float32("nan")}}), tmp_path)
    with pytest.raises(TypeError, match="not JSON serializable"):
        save_experiment_run(_run("obj-run", split={"bad": object()}), tmp_path)
    assert not (tmp_path / "nan-run.json").exists()
    assert _temp_files(tmp_path) == []


@pytest.mark.parametrize("run_id", ["../escape", "a/b", "", ".hidden", "..", "x\x00y", 7])
def test_run_id_cannot_escape_runs_dir(tmp_path: Path, run_id: Any) -> None:
    runs_dir = tmp_path / "runs"
    with pytest.raises(ValueError, match="run_id"):
        save_experiment_run(_run(run_id), runs_dir)
    assert not (tmp_path / "escape.json").exists()


def test_run_record_collisions_are_not_silently_overwritten(tmp_path: Path) -> None:
    first = _run()
    path = save_experiment_run(first, tmp_path)
    original = path.read_bytes()
    assert save_experiment_run(first, tmp_path) == path  # identical re-save is a no-op

    different = _run(git_sha="def5678")
    with pytest.raises(FileExistsError, match="already exists"):
        save_experiment_run(different, tmp_path)
    assert path.read_bytes() == original

    save_experiment_run(different, tmp_path, overwrite=True)
    assert json.loads(path.read_text(encoding="utf-8"))["git_sha"] == "def5678"
    assert _temp_files(tmp_path) == []


def test_leaderboard_tolerates_sparse_metrics_and_names_corrupt_records(tmp_path: Path) -> None:
    runs_dir = tmp_path / "runs"
    save_experiment_run(_run("run-a"), runs_dir)
    save_experiment_run(
        _run(
            "run-b",
            created_at_utc="2026-12-25T00:00:00Z",
            models={"Cirque EdgeModelV3 (LGBM+Conformal)": {"mae_cm": None, "crps_cm": "n/a"}},
        ),
        runs_dir,
    )
    (runs_dir / "run-c.json").write_text('{"run_id": "run-c", "models": null}', encoding="utf-8")

    text = render_leaderboard_markdown(runs_dir, tmp_path / "board.md").read_text(encoding="utf-8")
    assert text.index("run-b") < text.index("run-a")  # newest first
    assert "3.50 cm" in text and "run-c" in text
    assert render_leaderboard_markdown(runs_dir, tmp_path / "board.md").read_text(
        encoding="utf-8"
    ) == text

    (runs_dir / "run-d.json").write_text("{truncated", encoding="utf-8")
    with pytest.raises(ValueError, match="run-d.json"):
        render_leaderboard_markdown(runs_dir, tmp_path / "board.md")
    (runs_dir / "run-d.json").write_text("[1, 2]", encoding="utf-8")
    with pytest.raises(ValueError, match="JSON object"):
        render_leaderboard_markdown(runs_dir, tmp_path / "board.md")


# ---------------------------------------------------------------------------
# Round trip: export -> load -> predict is exact
# ---------------------------------------------------------------------------


def test_slr_weights_round_trip_predicts_identically(tmp_path: Path) -> None:
    X, y = _slr_training_set(n=80)
    model = SlrEnsembleModel().fit(X, y, n_estimators_rf=6, n_estimators_lgbm=8)
    path = tmp_path / "slr.json"
    path.write_text(json.dumps(model.to_dict(), allow_nan=False), encoding="utf-8")

    reloaded = SlrEnsembleModel.from_weights_file(path)
    assert reloaded.to_dict() == model.to_dict()
    np.testing.assert_array_equal(reloaded.predict_raw_ml(X), model.predict_raw_ml(X))
    # The portable trees must agree with the native estimators they were exported from.
    assert model._rf_estimator is not None and model._lgbm_estimator is not None
    native = np.clip(
        model.rf_weight * model._rf_estimator.predict(X)
        + model.lgbm_weight * model._lgbm_estimator.predict(X),
        0.0,
        26.0,
    )
    np.testing.assert_allclose(reloaded.predict_raw_ml(X), native, atol=1e-4)
