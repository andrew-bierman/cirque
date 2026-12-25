"""End-to-end: synthetic frame -> features -> train -> export -> reload -> predict.

Offline, CPU-only, single-threaded, fixed seeds. Asserts determinism across two runs with the
same seed, monotone quantiles, finite outputs, exact export/reload parity, and that exported
edge weights satisfy the structural checks ``packages/weather-core/src/edge-ml.ts`` applies.
"""

from __future__ import annotations

import csv
import json
import math
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from cirque_engine.ml.bias_blend import blend_model_precip, calibrate_snow_quantiles
from cirque_engine.ml.features import FEATURE_NAMES, extract_feature_matrix
from cirque_engine.ml.joint_quantile import (
    MAX_EDGE_MODEL_BYTES,
    EdgeModelV3,
    JointQuantileFeatures,
    export_edge_model_v3,
    predict_joint_quantile_snow,
    validate_edge_model_payload,
)
from cirque_engine.ml.train import (
    REAL_TEST_START,
    REAL_VAL_START,
    adjusted_feature_input,
    load_weights_artifact,
    train_pipeline,
)

MODEL_IDS = ("ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs")


def _write_synthetic_frame(path: Path, n: int = 150, seed: int = 3) -> Path:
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
        *(f"{mid}_precip_mm" for mid in MODEL_IDS),
    ]
    start = datetime(2022, 11, 1, 6, 0, tzinfo=UTC)
    bias = dict(zip(MODEL_IDS, (0.92, 0.96, 0.94, 0.86), strict=True))
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for idx in range(n):
            precip = float(rng.uniform(4.0, 28.0))
            temp_c = float(rng.uniform(-15.0, -2.0))
            slr = float(np.clip(9.0 - 0.55 * temp_c + rng.normal(0.0, 1.0), 4.0, 22.0))
            writer.writerow(
                {
                    "date": (start + timedelta(days=6 * idx)).isoformat(),
                    "temp_c": f"{temp_c:.2f}",
                    "rh_pct": f"{rng.uniform(75.0, 97.0):.1f}",
                    "wind_kph": f"{rng.uniform(6.0, 45.0):.1f}",
                    "precip_mm": f"{precip:.2f}",
                    "observed_precip_mm": f"{precip:.2f}",
                    "observed_slr": f"{slr:.2f}",
                    "observed_snow_cm": f"{precip * slr / 10.0:.2f}",
                    "horizon_hours": str((24, 48, 72)[idx % 3]),
                    **{
                        f"{mid}_precip_mm": f"{max(0.0, precip * b + rng.normal(0, 1.6)):.2f}"
                        for mid, b in bias.items()
                    },
                }
            )
    return path


def _without_timestamp(path: Path) -> dict[str, Any]:
    artifact = json.loads(path.read_text(encoding="utf-8"))
    artifact.pop("generatedAt")
    return artifact


def test_train_export_reload_predict_is_deterministic_and_leak_free(tmp_path: Path) -> None:
    frame = _write_synthetic_frame(tmp_path / "storms.csv")
    out_a = tmp_path / "a" / "weights.json"
    out_b = tmp_path / "b" / "weights.json"

    res_a = train_pipeline(data_csv=frame, weights_out=out_a, random_state=7)
    res_b = train_pipeline(data_csv=frame, weights_out=out_b, random_state=7)

    # Same data + same seed -> byte-identical weights (apart from the wall-clock stamp).
    artifact = _without_timestamp(out_a)
    assert artifact == _without_timestamp(out_b)
    assert (res_a.val_slr_mae, res_a.test_slr_mae, res_a.test_snow_mae_cm) == (
        res_b.val_slr_mae,
        res_b.test_slr_mae,
        res_b.test_snow_mae_cm,
    )
    assert artifact["schemaVersion"] == 1
    assert artifact["dataSource"] == "csv:storms.csv"
    assert artifact["randomState"] == 7
    assert artifact["slrModel"]["features"] == list(FEATURE_NAMES)
    assert [p.name for p in out_a.parent.iterdir()] == ["weights.json"]  # no temp files left

    # The seed is actually threaded into the estimators.
    res_c = train_pipeline(data_csv=frame, weights_out=None, random_state=8)
    assert res_c.slr_model.rf_trees != res_a.slr_model.rf_trees

    # Strict temporal split: nothing at or after the validation boundary reaches training, and
    # nothing from the test season reaches blend-weight / calibration tuning.
    split = res_a.split
    assert len(split.train) + len(split.val) + len(split.test) == 150
    assert all(r.timestamp < REAL_VAL_START for r in split.train)
    assert all(REAL_VAL_START <= r.timestamp < REAL_TEST_START for r in split.val)
    assert all(r.timestamp >= REAL_TEST_START for r in split.test)
    assert artifact["trainingRange"]["trainEnd"] < artifact["trainingRange"]["valStart"]
    assert artifact["trainingRange"]["valEnd"] < artifact["trainingRange"]["testStart"]

    # Reload from disk and predict: identical to the in-memory model.
    slr_model, bias_cfg = load_weights_artifact(out_a)
    assert slr_model.is_trained
    assert bias_cfg.to_dict() == res_a.bias_config.to_dict()
    test_features = [r.features for r in split.test]
    X_test = extract_feature_matrix(test_features)
    np.testing.assert_array_equal(
        slr_model.predict_raw_ml(X_test), res_a.slr_model.predict_raw_ml(X_test)
    )
    slr_pred = slr_model.predict_batch(test_features)
    np.testing.assert_array_equal(slr_pred, res_a.slr_model.predict_batch(test_features))
    assert np.all(np.isfinite(slr_pred)) and np.all((slr_pred >= 0.0) & (slr_pred <= 25.0))

    for rec in split.test:
        p10_mm, p50_mm, p90_mm, weights = blend_model_precip(
            rec.model_precips_mm, bias_cfg, horizon_hours=float(rec.horizon_hours)
        )
        assert 0.0 <= p10_mm <= p50_mm <= p90_mm
        assert math.isclose(sum(weights.values()), 1.0, abs_tol=1e-9)
        slr = slr_model.predict_sample(adjusted_feature_input(rec.features, p50_mm))
        snow = calibrate_snow_quantiles(p10_mm, p50_mm, p90_mm, slr=slr, config=bias_cfg)
        assert all(math.isfinite(v) for v in snow)
        assert 0.0 <= snow[0] <= snow[1] <= snow[2]

    for metric in (res_a.val_slr_mae, res_a.test_slr_mae, res_a.test_snow_mae_cm):
        assert math.isfinite(metric)
    assert res_a.test_snow_rmse_cm >= res_a.test_snow_mae_cm >= 0.0


def _joint_frame(
    n: int, seed: int
) -> tuple[list[JointQuantileFeatures], list[float], list[float]]:
    rng = np.random.default_rng(seed)
    feats: list[JointQuantileFeatures] = []
    swe: list[float] = []
    slr: list[float] = []
    for _ in range(n):
        base = float(rng.uniform(0.0, 30.0))
        spread = float(rng.uniform(0.5, 6.0))
        temp_c = float(rng.uniform(-18.0, 1.0))
        dgz = float(rng.uniform(0.0, 1.0))
        wind = float(rng.uniform(0.0, 70.0))
        align = float(rng.uniform(-1.0, 1.0))
        feats.append(
            JointQuantileFeatures(
                nwp_p10_swe_mm=max(0.0, base - spread),
                nwp_p50_swe_mm=base,
                nwp_p90_swe_mm=base + 1.3 * spread,
                nwp_model_spread_mm=spread,
                temp_c=temp_c,
                temp_700mb_c=temp_c - 4.5,
                dgz_fraction=dgz,
                ridge_wind_kph=wind,
                windward_alignment=align,
                elevation_anomaly_m=float(rng.uniform(-200.0, 500.0)),
                slope_deg=float(rng.uniform(5.0, 40.0)),
                aspect_deg=float(rng.uniform(0.0, 360.0)),
                lake_effect_signal=float(rng.uniform(0.0, 0.9)),
            )
        )
        swe.append(max(0.0, base * (1.0 + 0.15 * align) + float(rng.normal(0.0, 1.5))))
        slr.append(float(np.clip(11.0 + 4.0 * dgz - 0.08 * wind + rng.normal(0.0, 0.9), 4, 22)))
    return feats, swe, slr


def test_edge_model_fit_export_reload_matches_ts_reader_contract(tmp_path: Path) -> None:
    feats, swe, slr = _joint_frame(n=160, seed=21)
    train_feats, holdout = feats[:120], feats[120:]

    def fit(seed: int) -> EdgeModelV3:
        return EdgeModelV3().fit(
            train_feats, swe[:120], slr[:120], n_estimators=8, random_state=seed
        )

    model = fit(42)
    assert model.is_trained
    assert fit(42).to_dict() == model.to_dict()  # deterministic for a fixed seed
    assert fit(43).to_dict() != model.to_dict()

    out = export_edge_model_v3(tmp_path / "edge_model_v3.json", model)
    raw_bytes = out.read_bytes()
    assert len(raw_bytes) <= MAX_EDGE_MODEL_BYTES
    assert export_edge_model_v3(tmp_path / "again.json", fit(42)).read_bytes() == raw_bytes
    assert sorted(p.name for p in tmp_path.iterdir()) == ["again.json", "edge_model_v3.json"]

    # Structural contract of CirqueEdgeModelWeightsSchema (edge-ml.ts): a non-empty version
    # string, strictly positive finite SWE/SLR base scalars, non-negative finite boosts.
    payload = json.loads(raw_bytes)
    validate_edge_model_payload(payload)
    assert isinstance(payload["version"], str) and payload["version"]
    for key in ("sweBiasSlope", "sweSpreadScale", "slrBase"):
        assert isinstance(payload[key], float) and math.isfinite(payload[key]) and payload[key] > 0
    for key in ("slrDgzBoost", "slrWindPenalty", "slrLakeEffectBoost", "windwardOrographicGain"):
        assert isinstance(payload[key], float) and math.isfinite(payload[key])
        assert payload[key] >= 0
    assert "NaN" not in raw_bytes.decode("ascii") and "Infinity" not in raw_bytes.decode("ascii")
    assert set(payload["sweTrees"]) == set(payload["slrTrees"]) == {"p10", "p50", "p90"}

    reloaded = EdgeModelV3.from_json_file(out)
    assert reloaded.to_dict() == model.to_dict()
    for sample in holdout:
        pred = predict_joint_quantile_snow(sample, weights=reloaded)
        assert pred == predict_joint_quantile_snow(sample, weights=model)
        assert all(math.isfinite(v) for v in pred.values())
        assert 0.0 <= pred["swe_p10_mm"] <= pred["swe_p50_mm"] <= pred["swe_p90_mm"]
        assert 0.0 <= pred["slr_p10"] <= pred["slr_p50"] <= pred["slr_p90"] <= 26.0
        assert 0.0 <= pred["snow_p10_cm"] <= pred["snow_p50_cm"] <= pred["snow_p90_cm"]
