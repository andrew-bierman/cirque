"""Tests for peer-review statistical baselines, DM significance, bootstrap CIs, and QC audit."""

from __future__ import annotations

import numpy as np

from cirque_engine.ml.scientific_eval import (
    apply_mondrian_conformal,
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    evaluate_swe_and_qc,
    fit_mondrian_conformal,
    fit_predict_emos,
)


def test_diebold_mariano_identical_and_superior() -> None:
    rng = np.random.default_rng(7)
    dates = np.repeat(np.arange(40), 5)
    loss_a = rng.uniform(1.0, 2.0, size=200)
    loss_b = loss_a + rng.normal(1.5, 0.4, size=200)

    same = diebold_mariano_clustered(loss_a, loss_a, dates)
    assert same["dm_stat"] == 0.0
    assert same["p_value"] == 1.0
    assert same["n_days"] == 40

    better = diebold_mariano_clustered(loss_a, loss_b, dates)
    assert better["dm_stat"] < -3.0
    assert better["p_value"] < 0.005
    assert better["mean_diff"] < -1.0
    assert better["n_days"] == 40


def test_block_bootstrap_ci_deterministic_and_bounded() -> None:
    rng = np.random.default_rng(11)
    dates = np.repeat(np.arange(30), 4)
    y = rng.uniform(0.0, 25.0, size=120)
    p50 = np.maximum(0.0, y + rng.normal(0.0, 2.5, size=120))
    preds = np.column_stack([np.maximum(0.0, p50 - 3.0), p50, p50 + 3.0])

    ci1 = block_bootstrap_ci(y, preds, dates, n_boot=200, seed=42)
    ci2 = block_bootstrap_ci(y, preds, dates, n_boot=200, seed=42)
    assert ci1 == ci2
    for metric in ("crps_cm", "mae_cm", "coverage_80pct", "brier_6in", "brier_12in"):
        assert ci1[metric]["ci_low"] <= ci1[metric]["point"] <= ci1[metric]["ci_high"]


def test_emos_beats_raw_constant_baseline() -> None:
    rng = np.random.default_rng(19)
    n = 600
    swe = rng.uniform(1.0, 35.0, size=n)
    t700 = rng.uniform(-18.0, -2.0, size=n)
    elev = rng.uniform(-300.0, 500.0, size=n)
    spread = rng.uniform(0.5, 8.0, size=n)
    true_snow = np.maximum(0.0, 1.3 * swe - 0.15 * t700 + 0.003 * elev + rng.normal(0, 2.0, size=n))

    train_df = {
        "nwp_p50_swe_mm": swe[:400],
        "temp_700mb_c": t700[:400],
        "elevation_anomaly_m": elev[:400],
        "nwp_model_spread_mm": spread[:400],
        "obs_snow_cm": true_snow[:400],
    }
    eval_df = {
        "nwp_p50_swe_mm": swe[400:],
        "temp_700mb_c": t700[400:],
        "elevation_anomaly_m": elev[400:],
        "nwp_model_spread_mm": spread[400:],
        "obs_snow_cm": true_snow[400:],
    }
    emos_q = fit_predict_emos(train_df, eval_df)
    assert emos_q.shape == (200, 3)
    assert np.all(emos_q[:, 0] <= emos_q[:, 1])
    assert np.all(emos_q[:, 1] <= emos_q[:, 2])

    raw_q = np.column_stack(
        [
            eval_df["nwp_p50_swe_mm"] * 0.75,
            eval_df["nwp_p50_swe_mm"],
            eval_df["nwp_p50_swe_mm"] * 1.25,
        ]
    )
    assert (
        compute_skill_summary(eval_df["obs_snow_cm"], emos_q)["crps_cm"]
        < compute_skill_summary(eval_df["obs_snow_cm"], raw_q)["crps_cm"]
    )


def test_evaluate_exported_mlp_monotonic_and_nonneg() -> None:
    mlp = {
        "inputMean": [0.0] * 14,
        "inputStd": [1.0] * 14,
        "conformalOffsetCm": 0.5,
        "layers": [
            {
                "weight": np.eye(4, 14).tolist(),
                "bias": [0.1, -0.1, 0.2, 0.0],
                "lnWeight": [1.0] * 4,
                "lnBias": [0.0] * 4,
            },
            {"weight": np.ones((3, 4)).tolist(), "bias": [0.2, 0.5, 0.8]},
        ],
    }
    x = np.random.default_rng(3).normal(size=(10, 14))
    preds = evaluate_exported_mlp(x, mlp, apply_conformal=True)
    assert preds.shape == (10, 3)
    assert np.all(preds >= 0.0)
    assert np.all(preds[:, 0] <= preds[:, 1] + 1e-9)
    assert np.all(preds[:, 1] <= preds[:, 2] + 1e-9)


def test_evaluate_swe_and_qc_reports_expected_keys() -> None:
    n = 50
    swe_obs = np.linspace(2.0, 25.0, n)
    out = evaluate_swe_and_qc(
        obs_swe_mm=swe_obs,
        nwp_p10_swe_mm=swe_obs * 0.8,
        nwp_p50_swe_mm=swe_obs * 1.05,
        nwp_p90_swe_mm=swe_obs * 1.3,
        obs_snow_cm=swe_obs * 1.2,
        obs_slr=np.full(n, 12.0),
        pred_snow_p50_cm=swe_obs * 1.18,
    )
    assert out["swe_verification"]["n_storms"] == n
    assert out["depth_and_slr_verification"]["obs_slr_p50"] == 12.0
    assert out["qc_bounds"]["min_slr"] == 3.0


def test_fit_and_apply_mondrian_conformal_preserves_monotonicity_and_tail_widening() -> None:
    rng = np.random.default_rng(7)
    cond = np.concatenate([np.full(40, 4.0), np.full(40, 30.0)])
    q_raw = np.column_stack([np.full(80, 2.0), np.full(80, 5.0), np.full(80, 8.0)])
    # Heavy regime has larger upper underprediction than light regime
    obs = np.concatenate([5.0 + rng.normal(0.0, 1.0, 40), 15.0 + rng.normal(0.0, 4.0, 40)])
    obs = np.maximum(0.0, obs)

    mondrian = fit_mondrian_conformal(q_raw, obs, cond, [10.0], feature_index=2, alpha=0.20)
    assert len(mondrian["lowerOffsetsCm"]) == 2
    assert mondrian["upperOffsetsCm"][1] > mondrian["upperOffsetsCm"][0]

    cal = apply_mondrian_conformal(q_raw, cond, mondrian)
    assert cal.shape == (80, 3)
    assert np.all(cal >= 0.0)
    assert np.all(cal[:, 0] <= cal[:, 1] + 1e-9)
    assert np.all(cal[:, 1] <= cal[:, 2] + 1e-9)


def test_evaluate_exported_mlp_uses_mondrian_conformal_when_present() -> None:
    mlp = {
        "inputMean": [0.0] * 14,
        "inputStd": [1.0] * 14,
        "conformalOffsetCm": 0.0,
        "mondrianConformal": {
            "featureIndex": 2,
            "binEdges": [10.0],
            "lowerOffsetsCm": [0.5, 1.0],
            "upperOffsetsCm": [1.0, 6.0],
        },
        "layers": [
            {
                "weight": np.eye(4, 14).tolist(),
                "bias": [0.0] * 4,
                "lnWeight": [1.0] * 4,
                "lnBias": [0.0] * 4,
            },
            {"weight": np.ones((3, 4)).tolist(), "bias": [0.2, 0.5, 0.8]},
        ],
    }
    x = np.zeros((2, 14))
    x[0, 2] = 5.0
    x[1, 2] = 25.0
    uncal = evaluate_exported_mlp(x, mlp, apply_conformal=False)
    cal = evaluate_exported_mlp(x, mlp, apply_conformal=True)
    assert cal[1, 2] - uncal[1, 2] > cal[0, 2] - uncal[0, 2]
    assert np.all(cal[:, 0] <= cal[:, 1] + 1e-9)
    assert np.all(cal[:, 1] <= cal[:, 2] + 1e-9)


def test_apply_mondrian_conformal_negative_lower_offset_preserves_p50() -> None:
    from cirque_engine.ml.scientific_eval import apply_mondrian_conformal

    q = np.array([[5.0, 10.0, 15.0]], dtype=np.float64)
    mondrian = {
        "binEdges": [10.0],
        "lowerOffsetsCm": [-8.0, 0.0],
        "upperOffsetsCm": [2.0, 2.0],
    }
    cal = apply_mondrian_conformal(q, np.array([5.0]), mondrian)
    assert cal[0, 1] == 10.0
    assert cal[0, 0] == 10.0
    assert cal[0, 2] == 17.0


def test_evaluate_swe_and_qc_and_metrics_edge_cases() -> None:
    import warnings

    import pytest

    from cirque_engine.eval.metrics import mae, skill_score
    from cirque_engine.ml.scientific_eval import evaluate_swe_and_qc

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always", RuntimeWarning)
        res = evaluate_swe_and_qc(
            obs_swe_mm=np.array([0.0, 10.0]),
            nwp_p10_swe_mm=np.array([0.0, 8.0]),
            nwp_p50_swe_mm=np.array([0.0, 10.0]),
            nwp_p90_swe_mm=np.array([1.0, 12.0]),
            obs_snow_cm=np.array([0.0, 12.0]),
            obs_slr=np.array([10.0, 12.0]),
            pred_snow_p50_cm=np.array([0.0, 11.0]),
        )
    assert not any("divide by zero" in str(w.message) for w in caught)
    assert res["swe_verification"]["n_storms"] == 2

    empty = np.array([], dtype=np.float64)
    with pytest.raises(ValueError, match="non-empty"):
        evaluate_swe_and_qc(empty, empty, empty, empty, empty, empty, empty)
    with pytest.raises(ValueError, match="non-empty"):
        mae([], [])
    with pytest.raises(ValueError, match="finite"):
        skill_score(float("nan"), 1.0)
