"""Tests for Cirque ML v3 joint quantile prediction, probabilistic skill, and EdgeModelV3 export."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from cirque_engine.ml.joint_quantile import (
    EdgeModelV3,
    JointQuantileFeatures,
    ProbabilisticEvalRecord,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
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
    assert size_bytes < 200 * 1024

    raw_json = json.loads(out_file.read_text(encoding="utf-8"))
    assert raw_json["r2Key"] == "models/edge_model_v3.json"
    assert raw_json["version"] == "cirque-joint-quantile-v3"

    reloaded = EdgeModelV3.from_json_file(out_file)
    for sample in feats[:10]:
        pred_mem = predict_joint_quantile_snow(sample, weights=model)
        pred_disk = predict_joint_quantile_snow(sample, weights=reloaded)
        assert pred_mem == pred_disk
        assert (
            0.0 <= pred_disk["swe_p10_mm"] <= pred_disk["swe_p50_mm"] <= pred_disk["swe_p90_mm"]
        )
        assert 0.0 <= pred_disk["slr_p10"] <= pred_disk["slr_p50"] <= pred_disk["slr_p90"]
        assert (
            0.0 <= pred_disk["snow_p10_cm"] <= pred_disk["snow_p50_cm"] <= pred_disk["snow_p90_cm"]
        )


def test_colab_notebook_is_valid_gpu_json() -> None:
    nb_path = (
        Path(__file__).resolve().parents[1]
        / "colab"
        / "multi_station_joint_quantile_train.ipynb"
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
