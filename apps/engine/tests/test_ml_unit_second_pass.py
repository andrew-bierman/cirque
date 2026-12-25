"""Second-pass unit tests for the core ML package.

Each test pins one defect found in the second audit (silent NaN -> 0 coercion, sentinel
handling, quantile crossing, conformal rank errors, Python/edge validator drift, export size)
or checks a metric formula against a hand-computed / numerically integrated reference.
Everything is offline, CPU-only and uses tiny deterministic fixtures.
"""

from __future__ import annotations

import csv
import json
import math
import warnings
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from scipy.stats import norm, ttest_1samp

from cirque_engine.ml import scientific_eval as se
from cirque_engine.ml import train as train_mod
from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    ModelBiasParams,
    blend_model_precip,
    calibrate_snow_quantiles,
    default_bias_blend_config,
    fit_bias_blend_config,
)
from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    export_edge_model_v3,
    extract_slr_feature_vector,
    fit_conformal_quantile_offset,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel, read_weights_json
from cirque_engine.ml.tracking import (
    ExperimentRun,
    render_leaderboard_markdown,
    save_experiment_run,
)
from cirque_engine.ml.train import load_storm_csv, train_pipeline

# ---------------------------------------------------------------------------
# bias_blend.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kwargs",
    [
        {"p10_mm": float("nan"), "p50_mm": float("nan"), "p90_mm": float("nan"), "slr": 12.0},
        {"p10_mm": 2.0, "p50_mm": float("nan"), "p90_mm": 9.0, "slr": 12.0},
        {"p10_mm": 2.0, "p50_mm": 5.0, "p90_mm": float("inf"), "slr": 12.0},
        {"p10_mm": 2.0, "p50_mm": 5.0, "p90_mm": 9.0, "slr": float("nan")},
        {"p10_mm": 2.0, "p50_mm": 5.0, "p90_mm": 9.0, "slr": 12.0, "slr_rel_uncertainty": math.nan},
    ],
)
def test_calibrate_snow_quantiles_refuses_non_finite_inputs(kwargs: dict[str, float]) -> None:
    # max(0.0, nan) is 0.0, so a missing precip/SLR used to come back as a confident
    # (0.0, 0.0, 0.0) cm forecast.
    with pytest.raises(ValueError, match="finite"):
        calibrate_snow_quantiles(**kwargs)


def test_calibrate_snow_quantiles_hand_computed_and_dry_cases() -> None:
    # raw p50 = 5 mm * 12 / 10 = 6 cm; p10 = 2 * 12 * 0.88 / 10 = 2.112; p90 = 9 * 12 * 1.12 / 10.
    assert calibrate_snow_quantiles(2.0, 5.0, 9.0, 12.0) == (2.11, 6.0, 12.1)
    cfg = BiasBlendConfig(snow_calibration_scale=1.1, snow_calibration_offset=0.5)
    assert calibrate_snow_quantiles(2.0, 5.0, 9.0, 12.0, config=cfg) == (2.82, 7.1, 13.81)
    assert calibrate_snow_quantiles(0.0, 0.0, 0.0, 12.0) == (0.0, 0.0, 0.0)
    assert calibrate_snow_quantiles(2.0, 5.0, 9.0, 0.0) == (0.0, 0.0, 0.0)


def test_blend_quantiles_never_cross_even_with_a_positive_z10() -> None:
    base = default_bias_blend_config()
    cfg = BiasBlendConfig(models=base.models, quantile_z10=0.8, quantile_z90=1.2816)
    p10, p50, p90, _ = blend_model_precip({"ecmwf_ifs": 8.0, "noaa_hrrr": 14.0}, cfg)
    assert 0.0 <= p10 <= p50 <= p90
    # A serialized config with a lower quantile above the median is refused outright.
    with pytest.raises(ValueError, match="quantileZ10"):
        BiasBlendConfig.from_dict({"quantileZ10": 0.8, "quantileZ90": 1.2816})
    with pytest.raises(ValueError, match="quantileZ90"):
        BiasBlendConfig.from_dict({"quantileZ10": -1.5, "quantileZ90": -0.5})


@pytest.mark.parametrize("sentinel", [-99.9, -9999.0])
def test_blend_treats_negative_sentinel_as_missing_not_as_dry(sentinel: float) -> None:
    cfg = default_bias_blend_config()
    clean = blend_model_precip({"noaa_hrrr": 10.0}, cfg)
    got = blend_model_precip({"ecmwf_ifs": sentinel, "noaa_hrrr": 10.0}, cfg)
    # The sentinel model used to count as a 0 mm forecast and halve the consensus.
    assert got[:3] == clean[:3]
    assert set(got[3]) == {"noaa_hrrr"}
    # Numerical noise just below zero is still an ordinary dry forecast.
    noisy = blend_model_precip({"ecmwf_ifs": -0.01, "noaa_hrrr": 10.0}, cfg)
    assert set(noisy[3]) == {"ecmwf_ifs", "noaa_hrrr"} and noisy[1] < clean[1]


def test_bias_fit_ignores_sentinel_rows_in_forecasts_and_observations() -> None:
    rng = np.random.default_rng(4)
    obs = rng.uniform(4.0, 30.0, size=60)
    pred = obs * 0.9
    clean = fit_bias_blend_config({"noaa_hrrr": pred}, obs)

    pred_s = np.concatenate([pred, np.full(8, -99.9)])
    obs_s = np.concatenate([obs, np.full(8, 20.0)])
    with_pred_sentinel = fit_bias_blend_config({"noaa_hrrr": pred_s}, obs_s)
    assert with_pred_sentinel.models["noaa_hrrr"] == clean.models["noaa_hrrr"]

    pred_o = np.concatenate([pred, np.full(8, 20.0)])
    obs_o = np.concatenate([obs, np.full(8, -99.9)])
    with_obs_sentinel = fit_bias_blend_config({"noaa_hrrr": pred_o}, obs_o)
    assert with_obs_sentinel.models["noaa_hrrr"] == clean.models["noaa_hrrr"]
    # Hand check of the shrunk ratio: n=60 -> shrink 0.8; ratio 1/0.9.
    expected_scale = 0.8 * (1.0 / 0.9) + 0.2
    assert clean.models["noaa_hrrr"].scale == pytest.approx(expected_scale, abs=1e-9)


# ---------------------------------------------------------------------------
# Conformal calibration
# ---------------------------------------------------------------------------


def _mondrian_scores_fixture(n: int) -> tuple[np.ndarray, np.ndarray]:
    """Upper scores y - q90 are exactly 1..n; lower scores q10 - y are -1..-n."""
    return np.zeros((n, 3)), np.arange(1.0, n + 1.0)


@pytest.mark.parametrize(("n", "upper", "lower"), [(25, 24.0, -2.0), (100, 91.0, -10.0)])
def test_mondrian_offset_is_the_exact_conformal_order_statistic(
    n: int, upper: float, lower: float
) -> None:
    q, obs = _mondrian_scores_fixture(n)
    fit = se.fit_mondrian_conformal(q, obs, np.zeros(n), [], alpha=0.20, min_bin_samples=1)
    # k = ceil((n + 1) * 0.9): the 24th of 25 scores (np.quantile(..., "higher") returned the
    # 25th, i.e. the single largest residual) and the 91st of 100 (it returned the 92nd).
    assert fit["upperOffsetsCm"] == [upper]
    assert fit["lowerOffsetsCm"] == [lower]


def test_mondrian_bin_too_small_for_its_level_falls_back_to_global() -> None:
    # alpha=0.05 needs the 0.975 order statistic, which does not exist below n=39. A 30-row bin
    # passes min_bin_samples=25 but could only ever return its own maximum.
    n_small, n_big = 30, 400
    q = np.zeros((n_small + n_big, 3))
    obs = np.concatenate([np.linspace(50.0, 80.0, n_small), np.linspace(0.1, 10.0, n_big)])
    cond = np.concatenate([np.full(n_small, 1.0), np.full(n_big, 100.0)])
    fit = se.fit_mondrian_conformal(q, obs, cond, [50.0], alpha=0.05, min_bin_samples=25)
    all_scores = np.sort(obs)
    k_global = math.ceil((len(obs) + 1) * 0.975)
    global_hi = round(float(all_scores[k_global - 1]), 4)
    assert fit["binCounts"] == [n_small, n_big]
    assert fit["upperOffsetsCm"][0] == global_hi
    big_scores = np.sort(obs[n_small:])
    assert fit["upperOffsetsCm"][1] == round(
        float(big_scores[math.ceil((n_big + 1) * 0.975) - 1]), 4
    )


def test_conformal_fits_warn_when_n_cannot_support_the_requested_coverage() -> None:
    # ceil(0.8 * (3 + 1)) = 4 > 3: the finite-sample quantile is +inf, so the max score that is
    # returned does not carry the coverage guarantee. Callers must be told.
    with pytest.warns(RuntimeWarning, match="too few"):
        assert fit_conformal_quantile_offset([1.0, 2.0, 3.0], [0.0] * 3, [0.0] * 3, 0.80) == 3.0
    q, obs = _mondrian_scores_fixture(5)
    with pytest.warns(RuntimeWarning, match="too few"):
        se.fit_mondrian_conformal(q, obs, np.zeros(5), [], alpha=0.20, min_bin_samples=1)

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        # n=4 is the smallest calibration set for 80% coverage: rank ceil(0.8 * 5) = 4.
        assert fit_conformal_quantile_offset([4.0, 1.0, 3.0, 2.0], [0.0] * 4, [0.0] * 4) == 4.0
        # n=9 scores 1..9 at 80%: rank ceil(8.0) = 8.
        nine = np.arange(1.0, 10.0)
        assert fit_conformal_quantile_offset(nine, np.zeros(9), np.zeros(9), 0.80) == 8.0
        q9, obs9 = _mondrian_scores_fixture(9)
        fit = se.fit_mondrian_conformal(q9, obs9, np.zeros(9), [], alpha=0.20, min_bin_samples=1)
        assert fit["upperOffsetsCm"] == [9.0]  # ceil(10 * 0.9) = 9th of 9


def test_split_conformal_scores_hand_computed() -> None:
    # scores = max(p10 - y, y - p90): [-1, 2, 0.5, -0.5, 3]; 60% of n=5 -> rank ceil(3.6) = 4.
    y = [5.0, 12.0, 3.5, 6.5, 1.0]
    lo = [4.0, 4.0, 4.0, 4.0, 4.0]
    hi = [10.0, 10.0, 10.0, 6.0, 10.0]
    assert fit_conformal_quantile_offset(y, lo, hi, target_coverage=0.60) == 2.0


# ---------------------------------------------------------------------------
# Exported MLP: forward pass and export validation parity with edge-ml.ts
# ---------------------------------------------------------------------------


def _mlp(**layer0: Any) -> dict[str, Any]:
    return {
        "inputMean": [0.0] * 14,
        "inputStd": [1.0] * 14,
        "conformalOffsetCm": 0.0,
        "layers": [
            {"weight": np.eye(4, 14).tolist(), "bias": [0.1, 0.2, 0.3, 0.4], **layer0},
            {"weight": np.ones((3, 4)).tolist(), "bias": [0.2, 0.5, 0.8]},
        ],
    }


def test_exported_mlp_null_layernorm_params_mean_identity_not_nan() -> None:
    x = np.arange(28, dtype=np.float64).reshape(2, 14) / 10.0
    plain = se.evaluate_exported_mlp(x, _mlp())
    assert np.all(np.isfinite(plain))
    # JSON null used to become np.asarray(None) == nan and poison every quantile.
    nulls = se.evaluate_exported_mlp(x, _mlp(lnWeight=None, lnBias=None))
    np.testing.assert_array_equal(nulls, plain)
    ones = se.evaluate_exported_mlp(x, _mlp(lnWeight=[1.0] * 4, lnBias=[0.0] * 4))
    np.testing.assert_allclose(ones, plain)


@pytest.mark.parametrize(
    ("layer0", "match"),
    [
        ({"lnWeight": [2.0]}, "lnWeight"),  # length-1 vector used to broadcast silently
        ({"lnBias": [0.0] * 5}, "lnBias"),
        ({"lnWeight": [1.0, float("nan"), 1.0, 1.0]}, "lnWeight"),
    ],
)
def test_exported_mlp_rejects_malformed_layernorm_params(
    layer0: dict[str, Any], match: str
) -> None:
    with pytest.raises(ValueError, match=match):
        se.evaluate_exported_mlp(np.ones((2, 14)), _mlp(**layer0))


def test_exported_mlp_forward_pass_matches_hand_computation() -> None:
    # One hidden unit per layer makes LayerNorm collapse to its bias: (h - mean) / sqrt(var + eps)
    # is 0 for a single unit, so hidden = gelu(lnBias).
    mlp = {
        "inputMean": [1.0] * 14,
        "inputStd": [2.0] * 14,
        "conformalOffsetCm": 0.0,
        "layers": [
            {"weight": [[0.5] * 14], "bias": [0.0], "lnWeight": [3.0], "lnBias": [0.7]},
            {"weight": [[1.0], [2.0], [-1.0]], "bias": [0.0, 0.1, 0.2]},
        ],
    }
    c = math.sqrt(2.0 / math.pi)
    hidden = 0.5 * 0.7 * (1.0 + math.tanh(c * (0.7 + 0.044715 * 0.7**3)))
    heads = [hidden, 2.0 * hidden + 0.1, -hidden + 0.2]
    sp = [math.log1p(math.exp(v)) for v in heads]
    expected = [sp[0], sp[0] + sp[1], sp[0] + sp[1] + sp[2]]
    got = se.evaluate_exported_mlp(np.full((1, 14), 3.0), mlp, apply_conformal=False)
    np.testing.assert_allclose(got[0], expected, rtol=1e-12)


def _mondrian(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "featureIndex": 1,
        "binEdges": [5.0, 15.0],
        "lowerOffsetsCm": [0.1, 0.2, 0.3],
        "upperOffsetsCm": [0.4, 0.5, 0.6],
    }
    base.update(overrides)
    return base


def _mlp_with_layers(n_hidden_layers: int, width: int = 4, out: int = 3) -> dict[str, Any]:
    mlp = _mlp()
    hidden = {"weight": np.eye(width).tolist(), "bias": [0.0] * width}
    mlp["layers"] = [
        {"weight": np.eye(width, 14).tolist(), "bias": [0.0] * width},
        *[hidden] * (n_hidden_layers - 1),
        {"weight": np.ones((out, width)).tolist(), "bias": [0.0] * out},
    ]
    return mlp


@pytest.mark.parametrize(
    ("mlp", "match"),
    [
        # Each of these is rejected by QuantileMlpWeightsSchema / MondrianConformalSchema in
        # packages/weather-core/src/edge-ml.ts, so the edge would silently drop the whole model.
        ({**_mlp(), "mondrianConformal": _mondrian(binEdges=[15.0, 5.0])}, "sorted"),
        ({**_mlp(), "mondrianConformal": _mondrian(lowerOffsetsCm=[0.1])}, "lowerOffsetsCm"),
        ({**_mlp(), "mondrianConformal": _mondrian(upperOffsetsCm=[0.1, 0.2])}, "upperOffsetsCm"),
        (_mlp_with_layers(1, out=4), "p10/p50/p90"),
        (_mlp_with_layers(12), "at most 12"),
        (_mlp_with_layers(2, width=510), "parameters"),
    ],
)
def test_export_rejects_mlp_payloads_the_edge_schema_rejects(
    tmp_path: Path, mlp: dict[str, Any], match: str
) -> None:
    out = tmp_path / "edge.json"
    with pytest.raises(ValueError, match=match):
        export_edge_model_v3(out, EdgeModelV3(mlp=mlp))
    assert not out.exists()


def test_export_accepts_mlp_at_the_edge_schema_limits(tmp_path: Path) -> None:
    mlp = {**_mlp_with_layers(11), "mondrianConformal": _mondrian()}  # 12 layers in total
    out = export_edge_model_v3(tmp_path / "edge.json", EdgeModelV3(mlp=mlp))
    assert json.loads(out.read_text(encoding="utf-8"))["mlp"]["mondrianConformal"]["binEdges"] == [
        5.0,
        15.0,
    ]


# ---------------------------------------------------------------------------
# slr_model.py / joint_quantile.py loading
# ---------------------------------------------------------------------------


def test_slr_blend_weights_must_sum_to_one() -> None:
    # predict_raw_ml computes rf_weight * rf + lgbm_weight * lgbm, so 1.0 + 1.0 doubles the SLR.
    with pytest.raises(ValueError, match="sum to 1"):
        SlrEnsembleModel.from_dict({"rfWeight": 1.0, "lgbmWeight": 1.0})
    with pytest.raises(ValueError, match="sum to 1"):
        SlrEnsembleModel.from_dict({"rfWeight": 0.2, "lgbmWeight": 0.2})
    # A payload carrying only one of the two gets the complement, not the unrelated default.
    only_rf = SlrEnsembleModel.from_dict({"rfWeight": 0.8})
    assert (only_rf.rf_weight, only_rf.lgbm_weight) == (0.8, pytest.approx(0.2))
    only_lgbm = SlrEnsembleModel.from_dict({"lgbmWeight": 0.7})
    assert (only_lgbm.rf_weight, only_lgbm.lgbm_weight) == (pytest.approx(0.3), 0.7)
    legacy = SlrEnsembleModel.from_dict({})
    assert (legacy.rf_weight, legacy.lgbm_weight) == (0.45, 0.55)
    # Four-decimal rounding done by tune_blend_weights stays inside the tolerance.
    rounded = SlrEnsembleModel.from_dict({"rfWeight": 0.3333, "lgbmWeight": 0.6667})
    assert rounded.rf_weight + rounded.lgbm_weight == pytest.approx(1.0)


def test_slr_feature_vector_rejects_non_finite_predicted_swe() -> None:
    feats = JointQuantileFeatures(5.0, 10.0, 15.0, 2.0, -8.0, -12.0, 0.5, 20.0, 0.3, 100.0, 25.0,
                                  300.0, 0.1)
    assert extract_slr_feature_vector(feats, 7.5)[14] == 7.5
    for bad in (float("nan"), float("inf")):
        # max(0.0, nan) is 0.0: the conditioning SWE used to become a silent zero.
        with pytest.raises(ValueError, match="predicted_swe_mm"):
            extract_slr_feature_vector(feats, bad)


def test_weights_readers_refuse_oversized_files(tmp_path: Path, monkeypatch: Any) -> None:
    from cirque_engine.ml import joint_quantile, slr_model

    path = tmp_path / "weights.json"
    path.write_text(json.dumps({"schemaVersion": 1, "pad": "x" * 4096}), encoding="utf-8")
    assert read_weights_json(path)["schemaVersion"] == 1
    monkeypatch.setattr(slr_model, "MAX_WEIGHTS_FILE_BYTES", 1024)
    with pytest.raises(ValueError, match="exceeds"):
        read_weights_json(path)

    edge = export_edge_model_v3(tmp_path / "edge.json", EdgeModelV3(metadata={"pad": "x" * 4096}))
    assert EdgeModelV3.from_json_file(edge).metadata["pad"]
    monkeypatch.setattr(joint_quantile, "MAX_EDGE_MODEL_FILE_BYTES", 1024)
    with pytest.raises(ValueError, match="exceeds"):
        EdgeModelV3.from_json_file(edge)


# ---------------------------------------------------------------------------
# train.py
# ---------------------------------------------------------------------------

_CSV_FIELDS = [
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


def _write_csv(path: Path, n: int = 150, seed: int = 3, **bad_cell: str) -> Path:
    """Seeded storm CSV spanning the 2023-10 / 2024-10 boundaries; row 5 takes ``bad_cell``."""
    rng = np.random.default_rng(seed)
    start = datetime(2022, 11, 1, 6, 0, tzinfo=UTC)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=_CSV_FIELDS)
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
                row.update(bad_cell)
            writer.writerow(row)
    return path


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("observed_slr", "-99.9"),  # SNOTEL missing-data sentinel as a training target
        ("observed_slr", "250"),
        ("precip_mm", "-99.9"),
        ("observed_precip_mm", "-5"),
        ("observed_snow_cm", "-1"),
        ("noaa_hrrr_precip_mm", "-9999"),
        ("temp_c", "-99.9"),
        ("temp_c", "265.4"),  # Kelvin
        ("rh_pct", "140"),
        ("rh_pct", "-3"),
        ("wind_kph", "-4"),
        ("horizon_hours", "0"),
    ],
)
def test_load_storm_csv_rejects_sentinels_and_out_of_range_cells(
    tmp_path: Path, column: str, value: str
) -> None:
    path = _write_csv(tmp_path / "bad.csv", n=30, **{column: value})
    with pytest.raises(ValueError, match=rf"line 6: '{column}' must be"):
        load_storm_csv(path)


def test_load_storm_csv_accepts_physical_boundary_values(tmp_path: Path) -> None:
    path = _write_csv(
        tmp_path / "edge.csv", n=30, precip_mm="0", observed_slr="0", rh_pct="100", wind_kph="0"
    )
    rec = load_storm_csv(path)[4]
    assert (rec.features.precip_mm, rec.observed_slr, rec.features.rh_pct) == (0.0, 0.0, 100.0)


def test_train_pipeline_export_respects_the_size_limit(tmp_path: Path, monkeypatch: Any) -> None:
    csv_path = _write_csv(tmp_path / "storms.csv")
    pretty = tmp_path / "pretty.json"
    train_pipeline(real_csv=csv_path, weights_out=pretty)
    pretty_bytes = pretty.stat().st_size
    assert pretty_bytes <= train_mod.MAX_WEIGHTS_BYTES
    assert "\n" in pretty.read_text(encoding="utf-8")  # small artifacts stay human-readable

    compact_bytes = len(
        json.dumps(json.loads(pretty.read_text(encoding="utf-8")), separators=(",", ":"))
    )
    assert compact_bytes < pretty_bytes

    # Between the compact and the indented size: the export falls back to compact JSON.
    monkeypatch.setattr(train_mod, "MAX_WEIGHTS_BYTES", (compact_bytes + pretty_bytes) // 2)
    compact = tmp_path / "compact.json"
    result = train_pipeline(real_csv=csv_path, weights_out=compact)
    assert compact.stat().st_size <= train_mod.MAX_WEIGHTS_BYTES
    slr_model, bias = train_mod.load_weights_artifact(compact)
    assert slr_model.to_dict() == result.slr_model.to_dict()
    assert bias.to_dict() == result.bias_config.to_dict()

    # Below the compact size nothing may be written, and an existing file must survive.
    monkeypatch.setattr(train_mod, "MAX_WEIGHTS_BYTES", compact_bytes // 2)
    before = compact.read_bytes()
    with pytest.raises(ValueError, match="byte limit"):
        train_pipeline(real_csv=csv_path, weights_out=compact)
    assert compact.read_bytes() == before
    with pytest.raises(ValueError, match="byte limit"):
        train_pipeline(real_csv=csv_path, weights_out=tmp_path / "never.json")
    assert not (tmp_path / "never.json").exists()
    assert [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")] == []


def test_chronological_split_small_and_duplicate_timestamp_cases() -> None:
    def _rec(ts: datetime) -> train_mod.StormRecord:
        feat = train_mod.StormFeatureInput(-8.0, 88.0, 18.0, 12.0, 6.2, 2900.0)
        return train_mod.StormRecord(ts, 2024, "alta", 24, feat, 12.0, 12.0, 14.4, {}, {}, 10.0)

    base = datetime(2024, 1, 1, tzinfo=UTC)
    with pytest.raises(ValueError, match="at least 20"):
        train_mod.chronological_split([_rec(base + timedelta(days=i)) for i in range(19)])

    # Shuffled input with heavy timestamp ties: ties must never straddle a boundary.
    stamps = [base + timedelta(days=i // 4) for i in range(40)]
    rng = np.random.default_rng(0)
    shuffled = [_rec(stamps[i]) for i in rng.permutation(40)]
    split = train_mod.chronological_split(shuffled, train_frac=0.5, val_frac=0.25)
    assert len(split.train) + len(split.val) + len(split.test) == 40
    assert split.train[-1].timestamp < split.val[0].timestamp
    assert split.val[-1].timestamp < split.test[0].timestamp
    for part in (split.train, split.val, split.test):
        assert [r.timestamp for r in part] == sorted(r.timestamp for r in part)

    # Seasonal boundaries that leave a partition empty fall back to the fractional split.
    late = train_mod.chronological_split(
        shuffled,
        val_start=datetime(2030, 1, 1, tzinfo=UTC),
        test_start=datetime(2031, 1, 1, tzinfo=UTC),
    )
    assert late.val and late.test and late.train[-1].timestamp < late.val[0].timestamp


# ---------------------------------------------------------------------------
# tracking.py
# ---------------------------------------------------------------------------


def _run(run_id: str, models: dict[str, Any], created: str) -> ExperimentRun:
    return ExperimentRun(
        run_id=run_id,
        created_at_utc=created,
        git_sha="abc1234",
        hardware="cpu",
        dataset_id="ds",
        dataset_sha256="0" * 64,
        split={},
        hyperparameters={},
        models=models,
    )


def test_leaderboard_does_not_invent_numbers_for_missing_metrics(tmp_path: Path) -> None:
    runs = tmp_path / "runs"
    edge = "Cirque EdgeModelV3 (LGBM+Conformal)"
    save_experiment_run(
        _run("full", {edge: {"mae_cm": 3.5, "crps_cm": 2.5, "coverage_80pct": 0.0}}, "2026-01-02"),
        runs,
    )
    save_experiment_run(_run("sparse", {edge: {"mae_cm": 4.25}}, "2026-01-01"), runs)
    text = render_leaderboard_markdown(runs, tmp_path / "board.md").read_text(encoding="utf-8")
    rows = {line.split("`")[1]: line for line in text.splitlines() if line.startswith("| `")}

    # A measured 0% coverage is still printed; an absent one used to be printed as "0.0%" too,
    # and absent MAE/CRPS as "nan cm".
    assert "| 0.0% |" in rows["full"]
    assert "nan" not in text
    assert "0.0%" not in rows["sparse"]
    assert rows["sparse"].count("n/a") == 3  # CRPS, coverage and raw-NWP MAE are all missing
    assert "4.25 cm" in rows["sparse"]


# ---------------------------------------------------------------------------
# scientific_eval.py metric formulas vs independent references
# ---------------------------------------------------------------------------


def test_per_sample_crps_and_skill_summary_hand_computed() -> None:
    y = np.array([10.0, 0.0])
    q = np.array([[4.0, 8.0, 20.0], [1.0, 2.0, 3.0]])
    # Row 0 pinball: 0.1*6=0.6, 0.5*2=1.0, 0.1*10=1.0 -> 2 * mean = 2 * 2.6 / 3.
    # Row 1 (obs below every quantile): 0.9*1, 0.5*2, 0.1*3 -> 2 * 2.2 / 3.
    crps = se.per_sample_crps_quantiles(y, q[:, 0], q[:, 1], q[:, 2])
    np.testing.assert_allclose(crps, [2.0 * 2.6 / 3.0, 2.0 * 2.2 / 3.0])

    summary = se.compute_skill_summary(y, q)
    assert summary["n"] == 2
    assert summary["crps_cm"] == pytest.approx(round((2.0 * 2.6 / 3.0 + 2.0 * 2.2 / 3.0) / 2, 4))
    assert summary["mae_cm"] == 2.0 and summary["bias_cm"] == 0.0
    assert summary["rmse_cm"] == 2.0
    assert summary["coverage_80pct"] == 0.5  # 10 in [4, 20]; 0 outside [1, 3]
    # Neither row observes >= 15.24 cm; row 0 forecasts P(>=15.24) from N(8, (16/2.563103)^2).
    p6_row0 = 1.0 - norm.cdf((15.24 - 8.0) / (16.0 / 2.563103))
    p6_row1 = 1.0 - norm.cdf((15.24 - 2.0) / (2.0 / 2.563103))
    assert summary["brier_6in"] == pytest.approx(round((p6_row0**2 + p6_row1**2) / 2, 4))


def test_exceedance_probability_rejects_non_finite_quantiles() -> None:
    good = se.per_sample_exceedance_probs(np.array([5.0]), np.array([15.24]), np.array([25.0]))
    assert good[0][0] == pytest.approx(0.5)
    # max(0.5, nan) is 0.5: a NaN p10/p90 used to yield a confident-looking probability.
    for p10, p50, p90 in ((math.nan, 10.0, 20.0), (5.0, 10.0, math.nan), (5.0, math.inf, 20.0)):
        with pytest.raises(ValueError, match="finite"):
            se.per_sample_exceedance_probs(np.array([p10]), np.array([p50]), np.array([p90]))


@pytest.mark.parametrize(
    ("y", "mu", "sigma"), [(3.0, 2.0, 1.5), (0.0, 1.0, 2.0), (6.0, -1.0, 2.5), (0.0, -3.0, 1.0)]
)
def test_censored_normal_crps_matches_numerical_integration(
    y: float, mu: float, sigma: float
) -> None:
    # CRPS = integral of (F(x) - 1{x >= y})^2 with F the N(mu, sigma) CDF left-censored at 0.
    grid = np.linspace(0.0, 60.0, 600_001)
    cdf = norm.cdf((grid - mu) / sigma)
    integrand = (cdf - (grid >= y)) ** 2
    reference = float(np.sum(0.5 * (integrand[1:] + integrand[:-1]) * np.diff(grid)))
    got = se._censored_normal_crps_mean(np.array([y]), np.array([mu]), np.array([sigma]))
    assert got == pytest.approx(reference, abs=2e-4)


def test_diebold_mariano_short_series_equals_one_sample_t_test() -> None:
    # Below 8 clustered days there are no HAC lags, and the HLN-corrected statistic reduces
    # exactly to the one-sample t statistic of the per-day mean loss differences.
    loss_a = np.array([1.0, 3.0, 2.0, 2.5, 0.5, 4.0, 1.5, 2.0, 3.5, 1.0, 2.0, 0.5])
    loss_b = np.array([2.0, 2.0, 4.0, 2.0, 1.5, 3.0, 3.5, 2.5, 3.0, 2.0, 4.0, 1.5])
    dates = np.repeat(np.array(["d1", "d2", "d3", "d4", "d5", "d6"]), 2)
    daily = (loss_a - loss_b).reshape(6, 2).mean(axis=1)
    ref = ttest_1samp(daily, 0.0)

    got = se.diebold_mariano_clustered(loss_a, loss_b, dates)
    assert got["n_days"] == 6
    assert got["mean_diff"] == pytest.approx(float(daily.mean()), abs=1e-5)
    assert got["dm_stat"] == pytest.approx(float(ref.statistic), abs=1e-4)
    assert got["p_value"] == pytest.approx(float(ref.pvalue), abs=1e-4)
    # Clustering matters: the order of rows within the arrays must not.
    perm = np.random.default_rng(1).permutation(12)
    assert se.diebold_mariano_clustered(loss_a[perm], loss_b[perm], dates[perm]) == got


def test_swe_qc_report_does_not_leak_the_module_level_bounds() -> None:
    ones = np.ones(3)
    report = se.evaluate_swe_and_qc(ones * 10, ones * 8, ones * 10, ones * 12, ones * 12, ones * 12,
                                    ones * 11)
    report["qc_bounds"]["min_slr"] = -1.0
    assert se.SNOTEL_QC_BOUNDS["min_slr"] == 3.0


def test_lqr_scaler_statistics_come_from_the_training_rows_only() -> None:
    rng = np.random.default_rng(2)
    x_train = rng.normal(0.0, 1.0, size=(80, 2))
    y_train = np.maximum(0.0, 5.0 + 2.0 * x_train[:, 0] + rng.normal(0.0, 0.5, size=80))
    probe = np.array([[0.3, -0.2]])
    alone = se.fit_predict_lqr(x_train, y_train, probe)
    # Wildly shifted companions in the evaluation batch must not move the probe's prediction.
    shifted = np.vstack([probe, rng.normal(500.0, 50.0, size=(40, 2))])
    with_outliers = se.fit_predict_lqr(x_train, y_train, shifted)
    np.testing.assert_allclose(with_outliers[0], alone[0], rtol=1e-9)
    assert np.all(np.diff(with_outliers, axis=1) >= -1e-12)


def test_bias_config_round_trip_keeps_blend_output_identical() -> None:
    cfg = BiasBlendConfig(
        models={
            "a": ModelBiasParams("a", 1.1, 0.0, 0.6, 2.0),
            "b": ModelBiasParams("b", 0.9, 0.0, 0.4, 3.0),
        },
        horizon_weights={"mid": {"a": 0.25, "b": 0.75}},
        spread_scale=1.4,
        min_rel_uncertainty=0.26,
    )
    reloaded = BiasBlendConfig.from_dict(json.loads(json.dumps(cfg.to_dict(), allow_nan=False)))
    for horizon in (12.0, 36.0, 96.0):
        precips = {"a": 10.0, "b": 14.0}
        assert blend_model_precip(precips, reloaded, horizon) == blend_model_precip(
            precips, cfg, horizon
        )
    # Hand check, mid bucket: p50 = 0.25 * 11 + 0.75 * 12.6 = 12.2.
    assert blend_model_precip({"a": 10.0, "b": 14.0}, cfg, 36.0)[1] == 12.2


# ---------------------------------------------------------------------------
# Tiny training sets
# ---------------------------------------------------------------------------


def _slr_rows(n: int, seed: int = 1) -> tuple[np.ndarray, np.ndarray]:
    from cirque_engine.ml.features import FEATURE_NAMES, StormFeatureInput, extract_feature_matrix

    rng = np.random.default_rng(seed)
    samples = [
        StormFeatureInput(
            temp_c=float(rng.uniform(-16.0, -1.0)),
            rh_pct=float(rng.uniform(70.0, 98.0)),
            wind_kph=float(rng.uniform(5.0, 50.0)),
            precip_mm=float(rng.uniform(2.0, 30.0)),
            lapse_rate=6.2,
            elevation_m=2900.0,
        )
        for _ in range(n)
    ]
    X = extract_feature_matrix(samples)
    y = np.clip(X[:, FEATURE_NAMES.index("kuchera_prior")] + rng.normal(0.0, 0.8, size=n), 2, 24)
    return X, y


def test_slr_fit_warns_when_the_boosted_half_learns_nothing() -> None:
    # min_child_samples=15 needs 30 rows for a single split; below that LightGBM returns one
    # constant leaf and the "ensemble" is a random forest plus a constant, silently.
    X, y = _slr_rows(16)
    with pytest.warns(RuntimeWarning, match="no splits"):
        tiny = SlrEnsembleModel().fit(X, y, n_estimators_rf=4, n_estimators_lgbm=6)
    assert tiny.is_trained and all(len(tree) == 1 for tree in tiny.lgbm_trees)
    # Still a usable, exactly reloadable model.
    reloaded = SlrEnsembleModel.from_dict(json.loads(json.dumps(tiny.to_dict(), allow_nan=False)))
    np.testing.assert_array_equal(reloaded.predict_raw_ml(X), tiny.predict_raw_ml(X))

    X_ok, y_ok = _slr_rows(60)
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        ok = SlrEnsembleModel().fit(X_ok, y_ok, n_estimators_rf=4, n_estimators_lgbm=6)
    assert any(len(tree) > 1 for tree in ok.lgbm_trees)


# ---------------------------------------------------------------------------
# Magnitude / feature-order ceilings of CirqueEdgeModelWeightsSchema (edge-ml.ts)
# ---------------------------------------------------------------------------


def _edge_doc(**overrides: Any) -> dict[str, Any]:
    doc = EdgeModelV3(mlp=_mlp()).to_dict()
    doc.update(overrides)
    return doc


def _doc_with_mlp(path: tuple[Any, ...], value: Any) -> dict[str, Any]:
    doc = _edge_doc()
    node: Any = doc["mlp"]
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = value
    return doc


@pytest.mark.parametrize(
    ("doc", "match"),
    [
        (_edge_doc(slrBase=1.0e4), "slrBase"),
        (_edge_doc(windwardOrographicGain=1000.5), "windwardOrographicGain"),
        (_edge_doc(version="v" * 129), "version"),
        (_edge_doc(sweFeatures=["temp_c", *EdgeModelV3().swe_features[1:]]), "sweFeatures"),
        (_edge_doc(sweFeatures=list(EdgeModelV3().swe_features[:-1])), "sweFeatures"),
        (_doc_with_mlp(("layers", 0, "weight", 0, 0), 2.0e6), "weight"),
        (_doc_with_mlp(("layers", 1, "bias", 2), -2.0e6), "bias"),
        (_doc_with_mlp(("inputMean", 3), 1.0e7), "inputMean"),
        (_doc_with_mlp(("conformalOffsetCm",), -1.0e7), "conformalOffsetCm"),
    ],
)
def test_edge_payload_validator_enforces_the_edge_schema_ceilings(
    doc: dict[str, Any], match: str
) -> None:
    from cirque_engine.ml.joint_quantile import validate_edge_model_payload

    validate_edge_model_payload(_edge_doc())  # the untouched document is valid
    with pytest.raises(ValueError, match=match):
        validate_edge_model_payload(doc)


def test_edge_payload_validator_accepts_values_at_the_ceilings() -> None:
    from cirque_engine.ml.joint_quantile import validate_edge_model_payload

    validate_edge_model_payload(_edge_doc(slrBase=1000.0, version="v" * 128))
    validate_edge_model_payload(_doc_with_mlp(("layers", 0, "weight", 0, 0), -1.0e6))
    legacy = _edge_doc()
    del legacy["sweFeatures"]  # hand-built / legacy weights carry no feature list
    validate_edge_model_payload(legacy)
