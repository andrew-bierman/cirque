"""Tests for peer-review statistical baselines, DM significance, bootstrap CIs, and QC audit."""

from __future__ import annotations

import numpy as np

from cirque_engine.ml.scientific_eval import (
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    evaluate_swe_and_qc,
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
