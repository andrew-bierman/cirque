"""Tests for Cirque ML v3 joint quantile prediction, probabilistic skill, and EdgeModelV3 export."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from cirque_engine.ml.joint_quantile import (
    MAX_EDGE_MODEL_BYTES,
    EdgeModelV3,
    JointQuantileFeatures,
    ProbabilisticEvalRecord,
    apply_conformal_quantile_calibration,
    compute_dgz_slr_multiplier,
    compute_wind_scour_factor,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    fit_conformal_quantile_offset,
    predict_joint_quantile_snow,
)


def _sample_features(**overrides: float) -> JointQuantileFeatures:
    defaults: dict[str, float] = {
        "nwp_p10_swe_mm": 12.0,
        "nwp_p50_swe_mm": 18.0,
        "nwp_p90_swe_mm": 26.0,
        "nwp_model_spread_mm": 4.0,
        "temp_c": -12.0,
        "temp_700mb_c": -16.5,
        "dgz_fraction": 0.75,
        "ridge_wind_kph": 16.0,
        "windward_alignment": 0.6,
        "elevation_anomaly_m": 240.0,
        "slope_deg": 22.0,
        "aspect_deg": 325.0,
        "lake_effect_signal": 0.2,
    }
    defaults.update(overrides)
    return JointQuantileFeatures(**defaults)


def test_joint_quantile_monotonicity_across_regimes() -> None:
    cases = [
        _sample_features(),  # Standard cold storm
        _sample_features(  # Dry event
            nwp_p10_swe_mm=0.0,
            nwp_p50_swe_mm=0.0,
            nwp_p90_swe_mm=0.0,
            nwp_model_spread_mm=0.0,
            lake_effect_signal=0.0,
        ),
        _sample_features(  # Rain event
            temp_c=4.5,
            temp_700mb_c=-1.0,
            dgz_fraction=0.0,
            lake_effect_signal=0.0,
        ),
        _sample_features(  # Unsorted NWP input
            nwp_p10_swe_mm=30.0,
            nwp_p50_swe_mm=15.0,
            nwp_p90_swe_mm=20.0,
        ),
        _sample_features(  # Extreme ridge wind
            ridge_wind_kph=85.0,
            windward_alignment=1.0,
            slope_deg=38.0,
        ),
    ]
    for feat in cases:
        pred = predict_joint_quantile_snow(feat)
        assert 0.0 <= pred["swe_p10_mm"] <= pred["swe_p50_mm"] <= pred["swe_p90_mm"]
        assert 0.0 <= pred["slr_p10"] <= pred["slr_p50"] <= pred["slr_p90"]
        assert 0.0 <= pred["snow_p10_cm"] <= pred["snow_p50_cm"] <= pred["snow_p90_cm"]


def test_dgz_lake_effect_boost_vs_high_wind_fragmentation() -> None:
    low_dgz = predict_joint_quantile_snow(
        _sample_features(dgz_fraction=0.05, lake_effect_signal=0.0)
    )
    high_dgz = predict_joint_quantile_snow(
        _sample_features(dgz_fraction=0.95, lake_effect_signal=0.0)
    )
    assert high_dgz["slr_p50"] > low_dgz["slr_p50"]
    assert high_dgz["snow_p50_cm"] > low_dgz["snow_p50_cm"]

    no_lake = predict_joint_quantile_snow(_sample_features(lake_effect_signal=0.0))
    strong_lake = predict_joint_quantile_snow(_sample_features(lake_effect_signal=0.95))
    assert strong_lake["swe_p50_mm"] > no_lake["swe_p50_mm"]
    assert strong_lake["slr_p50"] > no_lake["slr_p50"]
    assert strong_lake["snow_p50_cm"] > no_lake["snow_p50_cm"]

    calm = predict_joint_quantile_snow(_sample_features(ridge_wind_kph=10.0))
    scoured = predict_joint_quantile_snow(_sample_features(ridge_wind_kph=72.0, slope_deg=35.0))
    assert scoured["slr_p50"] < calm["slr_p50"] * 0.80


def test_evaluate_probabilistic_skill_perfect_vs_noisy() -> None:
    obs_values = [4.0, 12.0, 18.0, 25.0, 36.0, 8.0, 42.0, 16.0]
    perfect_records = [
        ProbabilisticEvalRecord(
            observed_snow_cm=y,
            snow_p10_cm=y,
            snow_p50_cm=y,
            snow_p90_cm=y,
        )
        for y in obs_values
    ]
    perfect = evaluate_probabilistic_skill(perfect_records)
    assert perfect["mae_cm"] == 0.0
    assert perfect["rmse_cm"] == 0.0
    assert perfect["bias_cm"] == 0.0
    assert perfect["crps_cm"] == 0.0
    assert perfect["brier_6in"] == 0.0
    assert perfect["brier_12in"] == 0.0
    assert perfect["coverage_80pct"] == 1.0

    noisy_records = [
        {
            "observed_snow_cm": y,
            "snow_p10_cm": max(0.0, y - 14.0) if i % 2 == 0 else y + 3.0,
            "snow_p50_cm": max(0.0, y - 6.0) if i % 2 == 0 else y + 7.5,
            "snow_p90_cm": max(0.0, y - 2.0) if i % 2 == 0 else y + 14.0,
        }
        for i, y in enumerate(obs_values)
    ]
    noisy = evaluate_probabilistic_skill(noisy_records)
    assert noisy["mae_cm"] > perfect["mae_cm"]
    assert noisy["rmse_cm"] > perfect["rmse_cm"]
    assert noisy["crps_cm"] > perfect["crps_cm"]
    assert noisy["brier_6in"] > perfect["brier_6in"]
    assert noisy["brier_12in"] > perfect["brier_12in"]
    assert noisy["coverage_80pct"] < 1.0


def test_edge_model_v3_fit_export_roundtrip_and_size(tmp_path: Path) -> None:
    rng = np.random.default_rng(2026)
    feats: list[JointQuantileFeatures] = []
    obs_swe: list[float] = []
    obs_slr: list[float] = []

    for _ in range(120):
        base = float(rng.uniform(4.0, 32.0))
        spread = float(rng.uniform(1.5, 6.0))
        temp_c = float(rng.uniform(-16.0, -1.5))
        dgz = float(rng.uniform(0.1, 0.95))
        wind = float(rng.uniform(8.0, 62.0))
        align = float(rng.uniform(-0.8, 0.95))
        elev_anom = float(rng.uniform(-150.0, 450.0))
        lake = float(rng.uniform(0.0, 0.85))
        f = _sample_features(
            nwp_p10_swe_mm=max(0.0, base - 1.2 * spread),
            nwp_p50_swe_mm=base,
            nwp_p90_swe_mm=base + 1.3 * spread,
            nwp_model_spread_mm=spread,
            temp_c=temp_c,
            temp_700mb_c=temp_c - 4.5,
            dgz_fraction=dgz,
            ridge_wind_kph=wind,
            windward_alignment=align,
            elevation_anomaly_m=elev_anom,
            lake_effect_signal=lake,
        )
        feats.append(f)
        obs_swe.append(
            max(0.0, base * (1.0 + 0.15 * align) + lake * 3.0 + float(rng.normal(0.0, 1.5)))
        )
        obs_slr.append(
            float(
                np.clip(
                    11.0 + 4.0 * dgz - 0.08 * wind + float(rng.normal(0.0, 0.9)),
                    4.0,
                    22.0,
                )
            )
        )

    model = EdgeModelV3().fit(feats, obs_swe, obs_slr, n_estimators=20, max_depth=3, num_leaves=6)
    assert model.is_trained

    out_file = export_edge_model_v3(tmp_path / "edge_model_v3.json", model)
    assert out_file.exists()
    size_bytes = out_file.stat().st_size
    assert size_bytes <= MAX_EDGE_MODEL_BYTES
    # Accommodates promoted Cirque-3.2-Edge-Global (270.06 KB) and Cirque-3.0/3.1 CONUS (~366 KB)
    assert MAX_EDGE_MODEL_BYTES >= 370 * 1024
    with pytest.raises(ValueError, match="exceeds"):
        export_edge_model_v3(tmp_path / "too_small.json", model, max_bytes=64)

    raw_json = json.loads(out_file.read_text(encoding="utf-8"))
    assert raw_json["r2Key"] == "models/edge_model_v3.json"
    assert raw_json["version"] == "cirque-joint-quantile-v3"
    for pos_key in ("sweBiasSlope", "sweSpreadScale", "slrBase"):
        assert raw_json[pos_key] > 0
    for nonneg_key in (
        "slrDgzBoost",
        "slrWindPenalty",
        "slrLakeEffectBoost",
        "windwardOrographicGain",
    ):
        assert raw_json[nonneg_key] >= 0

    reloaded = EdgeModelV3.from_json_file(out_file)
    for sample in feats[:10]:
        pred_mem = predict_joint_quantile_snow(sample, weights=model)
        pred_disk = predict_joint_quantile_snow(sample, weights=reloaded)
        assert pred_mem == pred_disk
        assert 0.0 <= pred_disk["swe_p10_mm"] <= pred_disk["swe_p50_mm"] <= pred_disk["swe_p90_mm"]
        assert 0.0 <= pred_disk["slr_p10"] <= pred_disk["slr_p50"] <= pred_disk["slr_p90"]
        assert (
            0.0 <= pred_disk["snow_p10_cm"] <= pred_disk["snow_p50_cm"] <= pred_disk["snow_p90_cm"]
        )


def test_colab_notebook_is_valid_gpu_json() -> None:
    nb_path = (
        Path(__file__).resolve().parents[1] / "colab" / "multi_station_joint_quantile_train.ipynb"
    )
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    assert nb["metadata"]["accelerator"] == "GPU"
    code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
    assert len(code_cells) == 7
    full_source = "\n".join("".join(c["source"]) for c in code_cells)
    expected_tokens = (
        "lightgbm",
        "catboost",
        "hrrrzarr",
        "evaluate_probabilistic_skill",
        "edge_model_v3.json",
        "wrangler r2 object put",
    )
    for expected_token in expected_tokens:
        assert expected_token in full_source


def test_evaluate_probabilistic_skill_rejects_empty() -> None:
    with pytest.raises(ValueError, match="empty"):
        evaluate_probabilistic_skill([])


def test_split_conformal_calibration_achieves_target_coverage_and_monotonicity() -> None:
    rng = np.random.default_rng(77)
    n_cal = 200
    n_test = 300

    def _draw_miscalibrated(n: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        p50 = rng.uniform(2.0, 40.0, size=n)
        # Deliberately too-narrow intervals (~35-45% raw coverage) + heteroscedastic noise
        raw_half = 0.08 * p50 + 0.5
        p10 = np.maximum(0.0, p50 - raw_half)
        p90 = p50 + raw_half
        y_true = np.maximum(0.0, p50 + rng.normal(0.0, 4.5, size=n))
        return y_true, p10, p50, p90

    y_cal, p10_cal, _, p90_cal = _draw_miscalibrated(n_cal)
    y_test, p10_test, p50_test, p90_test = _draw_miscalibrated(n_test)

    raw_coverage = float(np.mean((y_test >= p10_test) & (y_test <= p90_test)))
    assert raw_coverage < 0.60

    q_hat = fit_conformal_quantile_offset(y_cal, p10_cal, p90_cal, target_coverage=0.80)
    assert q_hat > 0.0

    cal_intervals = [
        apply_conformal_quantile_calibration(lo, med, hi, q_hat)
        for lo, med, hi in zip(p10_test, p50_test, p90_test, strict=True)
    ]
    for lo_c, med_c, hi_c in cal_intervals:
        assert 0.0 <= lo_c <= med_c <= hi_c

    covered = [
        lo_c - 1e-9 <= y <= hi_c + 1e-9
        for y, (lo_c, _, hi_c) in zip(y_test, cal_intervals, strict=True)
    ]
    calibrated_coverage = float(np.mean(covered))
    assert calibrated_coverage >= 0.78

    # Over-covering intervals (negative q_hat) also preserve 0 <= p10 <= p50 <= p90
    lo_tight, med_tight, hi_tight = apply_conformal_quantile_calibration(5.0, 12.0, 20.0, -10.0)
    assert (lo_tight, med_tight, hi_tight) == (12.0, 12.0, 12.0)

    # Zero-clipping check when q_hat exceeds p10
    lo_zero, med_zero, hi_zero = apply_conformal_quantile_calibration(1.5, 4.0, 8.0, 5.0)
    assert lo_zero == 0.0
    assert 0.0 <= lo_zero <= med_zero <= hi_zero

    with pytest.raises(ValueError, match="empty"):
        fit_conformal_quantile_offset([], [], [])
    with pytest.raises(ValueError, match="target_coverage"):
        fit_conformal_quantile_offset([1.0], [0.5], [1.5], target_coverage=1.0)
    with pytest.raises(ValueError, match="finite"):
        fit_conformal_quantile_offset([1.0, float("nan")], [0.5, 0.5], [1.5, 1.5])


def test_eval_flat_tree_guards() -> None:
    import numpy as np

    from cirque_engine.ml.slr_model import _eval_flat_tree

    x = np.array([1.0, 2.0], dtype=np.float64)
    with pytest.raises(ValueError, match="empty"):
        _eval_flat_tree([], x)
    with pytest.raises(ValueError, match="out of bounds"):
        _eval_flat_tree([{"f": 0, "t": 0.5, "l": 99, "r": 1, "v": 0.0}], x)
    with pytest.raises(ValueError, match="Cycle"):
        _eval_flat_tree([{"f": 0, "t": 0.5, "l": 0, "r": 0, "v": 0.0}], x)
    with pytest.raises(ValueError, match="finite"):
        _eval_flat_tree(
            [
                {"f": 0, "t": 0.5, "l": 1, "r": 1, "v": 0.0},
                {"f": -1, "t": 0.0, "l": -1, "r": -1, "v": 1.0},
            ],
            np.array([float("nan"), 2.0]),
        )


def test_wind_scour_factor_windward_vs_sheltered_lee() -> None:
    # Calm conditions do not scour snow on any aspect
    assert compute_wind_scour_factor(wind_kph=12.0, aspect_deg=315.0, wind_dir_deg=315.0) == 1.0
    assert compute_wind_scour_factor(wind_kph=12.0, aspect_deg=135.0, wind_dir_deg=315.0) == 1.0

    # Under strong ridge winds, exposed windward ridges lose more snow retention than sheltered lees
    windward_retention = compute_wind_scour_factor(
        wind_kph=68.0, aspect_deg=315.0, wind_dir_deg=315.0
    )
    cross_slope_retention = compute_wind_scour_factor(
        wind_kph=68.0, aspect_deg=45.0, wind_dir_deg=315.0
    )
    sheltered_lee_retention = compute_wind_scour_factor(
        wind_kph=68.0, aspect_deg=135.0, wind_dir_deg=315.0
    )
    assert 0.45 <= windward_retention < cross_slope_retention < sheltered_lee_retention <= 1.0

    # End-to-end prediction reflects ridge scour on exposed high-wind features
    calm_ridge = predict_joint_quantile_snow(
        _sample_features(ridge_wind_kph=12.0, windward_alignment=1.0, slope_deg=30.0)
    )
    scoured_ridge = predict_joint_quantile_snow(
        _sample_features(ridge_wind_kph=75.0, windward_alignment=1.0, slope_deg=30.0)
    )
    assert scoured_ridge["swe_p50_mm"] < calm_ridge["swe_p50_mm"]
    assert scoured_ridge["snow_p50_cm"] < calm_ridge["snow_p50_cm"]


def test_dgz_slr_multiplier_boosts_in_dendritic_zone() -> None:
    low_dgz = compute_dgz_slr_multiplier(dgz_fraction=0.1, temp_c=-15.0)
    mid_dgz = compute_dgz_slr_multiplier(dgz_fraction=0.5, temp_c=-15.0)
    high_dgz = compute_dgz_slr_multiplier(dgz_fraction=0.95, temp_c=-15.0)
    assert 1.0 <= low_dgz < mid_dgz < high_dgz

    # Same high DGZ fraction yields stronger boost in -12..-18 C than warm or ultra-cold air
    warm_margin = compute_dgz_slr_multiplier(dgz_fraction=0.9, temp_c=-2.5)
    dgz_peak_12 = compute_dgz_slr_multiplier(dgz_fraction=0.9, temp_c=-12.0)
    dgz_peak_18 = compute_dgz_slr_multiplier(dgz_fraction=0.9, temp_c=-18.0)
    ultra_cold = compute_dgz_slr_multiplier(dgz_fraction=0.9, temp_c=-28.0)
    above_freezing = compute_dgz_slr_multiplier(dgz_fraction=0.9, temp_c=1.0)

    assert above_freezing == 1.0
    assert dgz_peak_12 > warm_margin
    assert dgz_peak_18 > ultra_cold
