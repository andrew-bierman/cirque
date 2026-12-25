"""Hand-computed correctness and edge-case tests for evaluation metrics and benchmark helpers.

Everything here is offline and uses tiny in-memory fixtures. Expected values are worked out
by hand in the comments so a regression in a metric definition (not just a crash) fails.
"""

from __future__ import annotations

import dataclasses
import importlib.util
import json
import math
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import numpy as np
import pytest
from scipy.stats import t as student_t

from cirque_engine.eval import records as rec
from cirque_engine.eval.backtest import evaluate_holdout_records, run_chronological_backtest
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
from cirque_engine.ingest._coords import stations_with_coords
from cirque_engine.ml.bias_blend import default_bias_blend_config
from cirque_engine.ml.scientific_eval import (
    apply_mondrian_conformal,
    block_bootstrap_ci,
    compute_skill_summary,
    diebold_mariano_clustered,
    evaluate_exported_mlp,
    fit_mondrian_conformal,
    fit_predict_emos,
    fit_predict_lqr,
    per_sample_crps_quantiles,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel
from cirque_engine.ml.train import generate_wasatch_benchmark_dataset

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"


def _load_script(name: str) -> ModuleType:
    """Import a benchmark script as a module without running its ``main``.

    The scripts import pandas at module scope for their ``main``; the engine test
    environment does not install it (scripts run via ``uv run --with pandas``). The pure
    helpers under test never touch pandas, so a placeholder module satisfies the import.
    """
    path = SCRIPTS_DIR / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_cirque_script_{name}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    stubbed = [dep for dep in ("pandas",) if importlib.util.find_spec(dep) is None]
    for dep in stubbed:
        sys.modules[dep] = ModuleType(dep)
    try:
        spec.loader.exec_module(module)
    finally:
        for dep in stubbed:
            sys.modules.pop(dep, None)
    return module


class _Frame:
    """Minimal stand-in for a single-group DataFrame (``groupby`` + positional index)."""

    def __init__(self, n: int) -> None:
        self._n = n
        self.index = self

    def to_numpy(self) -> np.ndarray:
        return np.arange(self._n)

    def __len__(self) -> int:
        return self._n

    def groupby(self, _col: str) -> list[tuple[str, _Frame]]:
        return [("UT", self)]


# --------------------------------------------------------------------------------------
# Deterministic point / probabilistic metrics
# --------------------------------------------------------------------------------------


def test_point_metrics_match_hand_computation() -> None:
    y_true = [0.0, 10.0, 20.0]
    y_pred = [1.0, 8.0, 26.0]
    # errors (pred - true) = [+1, -2, +6]
    assert mae(y_true, y_pred) == 3.0  # (1 + 2 + 6) / 3
    assert rmse(y_true, y_pred) == round(math.sqrt(41.0 / 3.0), 4)  # sqrt((1 + 4 + 36) / 3)
    assert bias_error(y_true, y_pred) == round(5.0 / 3.0, 4)  # positive = over-forecast
    # Single row is a valid sample.
    assert mae([4.0], [1.5]) == 2.5
    assert rmse([4.0], [1.5]) == 2.5
    assert bias_error([4.0], [1.5]) == -2.5


@pytest.mark.parametrize("metric", [mae, rmse, bias_error])
def test_point_metrics_reject_empty_nan_and_misaligned_inputs(metric: Any) -> None:
    with pytest.raises(ValueError, match="non-empty"):
        metric([], [])
    with pytest.raises(ValueError, match="finite"):
        metric([1.0, float("nan")], [1.0, 2.0])
    with pytest.raises(ValueError, match="finite"):
        metric([1.0, 2.0], [float("inf"), 2.0])
    with pytest.raises(ValueError, match="equal length"):
        metric([1.0, 2.0], [1.0])
    with pytest.raises(ValueError, match="1D"):
        metric([[1.0, 2.0]], [[1.0, 2.0]])


def test_brier_threshold_is_inclusive_and_clips_probabilities() -> None:
    # Events (obs >= 15.0): [15.0 -> yes (tie counts), 14.99 -> no, 30 -> yes]
    # Squared errors: (0.8-1)^2 = 0.04, (0.3-0)^2 = 0.09, (clip(1.2)=1 - 1)^2 = 0
    assert brier_score_threshold([15.0, 14.99, 30.0], [0.8, 0.3, 1.2]) == round(0.13 / 3, 4)
    # Zero observed events: still well defined (mean of p^2), never a division by zero.
    assert brier_score_threshold([0.0, 1.0], [0.5, 0.1], threshold_cm=15.0) == 0.13
    with pytest.raises(ValueError, match="threshold_cm"):
        brier_score_threshold([1.0], [0.5], threshold_cm=float("nan"))


def test_quantile_crps_hand_values_and_degenerate_forecast_equals_mae() -> None:
    # y=10, quantiles (8, 10, 14):
    #   q=0.1: err=+2 -> pinball 0.2 -> x2 = 0.4
    #   q=0.5: err=0  -> 0
    #   q=0.9: err=-4 -> pinball 0.4 -> x2 = 0.8
    #   mean over 3 quantiles = 0.4
    assert crps_quantiles([10.0], [8.0], [10.0], [14.0]) == 0.4
    np.testing.assert_allclose(
        per_sample_crps_quantiles(
            np.array([10.0]), np.array([8.0]), np.array([10.0]), np.array([14.0])
        ),
        [0.4],
    )
    # A deterministic forecast (all quantiles equal) must score exactly its absolute error:
    # 2 * (0.1 + 0.5 + 0.9) / 3 * |err| = |err|.
    assert crps_quantiles([10.0, 2.0], [7.0, 6.0], [7.0, 6.0], [7.0, 6.0]) == 3.5
    assert crps_quantiles([10.0, 2.0], [7.0, 6.0], [7.0, 6.0], [7.0, 6.0]) == mae(
        [10.0, 2.0], [7.0, 6.0]
    )


def test_gaussian_crps_closed_form_at_the_mean() -> None:
    # CRPS(N(mu, 1), y=mu) = 2*phi(0) - 1/sqrt(pi) = 0.797885 - 0.564190 = 0.233695
    assert crps_gaussian([3.0], [3.0], [1.0]) == 0.2337
    # Scales linearly with sigma.
    assert crps_gaussian([3.0], [3.0], [2.0]) == 0.4674
    # Collapses to absolute error as sigma -> 0 (sigma is floored, not divided by zero).
    assert crps_gaussian([5.0], [2.0], [0.0]) == 3.0


def test_skill_score_sign_and_zero_reference() -> None:
    assert skill_score(2.0, 4.0) == 0.5  # halved the error -> positive skill
    assert skill_score(6.0, 4.0) == -0.5  # worse than reference -> negative skill
    assert skill_score(4.0, 4.0) == 0.0
    assert skill_score(0.0, 4.0) == 1.0
    # Documented convention: an (effectively) zero reference error yields 0.0, not a crash.
    assert skill_score(1.0, 0.0) == 0.0
    with pytest.raises(ValueError, match="finite"):
        skill_score(float("nan"), 1.0)
    with pytest.raises(ValueError, match="finite"):
        skill_score(1.0, float("inf"))


# --------------------------------------------------------------------------------------
# PowderBench scorecard aggregation
# --------------------------------------------------------------------------------------


def _bench_records() -> list[PowderBenchRecord]:
    return [
        # Raw NWP mean = (12 + 11) / 2 = 11.5 -> raw abs error 1.5
        PowderBenchRecord(
            horizon_hours=24,
            observed_snow_cm=10.0,
            observed_slr=12.0,
            model_snow_cm={"cirque_ml_v1": 10.0, "ecmwf_ifs": 12.0, "noaa_hrrr": 11.0},
            model_slr={"cirque_ml_v1": 12.0, "ecmwf_ifs": 10.0, "noaa_hrrr": 11.0},
        ),
        # HRRR missing here; raw NWP mean = 40 -> raw abs error 20
        PowderBenchRecord(
            horizon_hours=24,
            observed_snow_cm=20.0,
            observed_slr=12.0,
            model_snow_cm={"cirque_ml_v1": 20.0, "ecmwf_ifs": 40.0},
            model_slr={"cirque_ml_v1": 12.0, "ecmwf_ifs": 10.0},
        ),
    ]


def test_powderbench_skill_score_uses_reference_on_the_same_records() -> None:
    card = build_powderbench_scorecard(_bench_records())
    by_id = {m.model_id: m for m in card.models}

    hrrr = by_id["noaa_hrrr"]
    assert hrrr.sample_count == 1
    assert hrrr.rmse_cm == 1.0
    # HRRR only covers record 0, where the raw-NWP reference error is 1.5:
    #   skill = 1 - 1.0 / 1.5 = 0.3333.
    # Scoring it against the reference RMSE over both records (sqrt((1.5^2 + 20^2)/2) = 14.18)
    # would report a wildly flattering 0.93.
    assert hrrr.skill_score_vs_raw == 0.3333

    cirque = by_id["cirque_ml_v1"]
    assert cirque.sample_count == 2
    assert cirque.mae_cm == 0.0
    assert cirque.skill_score_vs_raw == 1.0

    ifs = by_id["ecmwf_ifs"]
    assert ifs.mae_cm == 11.0  # (2 + 20) / 2
    assert ifs.bias_cm == 11.0
    assert ifs.rmse_cm == round(math.sqrt((4.0 + 400.0) / 2.0), 4)

    (h24,) = card.horizons
    assert h24.cirque_mae_cm == 0.0
    assert h24.raw_nwp_mae_cm == 10.75  # (1.5 + 20) / 2
    assert h24.improvement_pct == 100.0


def test_powderbench_rejects_empty_and_non_finite_records() -> None:
    with pytest.raises(ValueError, match="empty"):
        build_powderbench_scorecard([])
    bad = PowderBenchRecord(
        horizon_hours=24,
        observed_snow_cm=float("nan"),
        observed_slr=10.0,
        model_snow_cm={"cirque_ml_v1": 1.0, "ecmwf_ifs": 1.0},
        model_slr={},
    )
    with pytest.raises(ValueError, match="non-finite"):
        build_powderbench_scorecard([bad])


def test_holdout_evaluation_pairs_each_baseline_with_the_records_that_carry_it() -> None:
    """A storm where one NWP model has no forecast must not abort the whole backtest."""
    records = generate_wasatch_benchmark_dataset(seasons=(2025,), events_per_season=24)
    full = evaluate_holdout_records(records, SlrEnsembleModel(), default_bias_blend_config())
    assert {m.model_id: m.sample_count for m in full.models} == dict.fromkeys(
        ("cirque_ml_v1", "ecmwf_ifs", "noaa_hrrr", "noaa_nbm", "noaa_gfs"), 24
    )

    def _with(idx: int, field: str, model_id: str, value: Any) -> None:
        patched = {**getattr(records[idx], field), model_id: value}
        records[idx] = dataclasses.replace(records[idx], **{field: patched})

    _with(0, "model_precips_mm", "ecmwf_ifs", float("nan"))  # what train_pipeline tolerates
    _with(1, "model_precips_mm", "noaa_nbm", None)
    _with(2, "model_slrs", "noaa_gfs", float("inf"))
    partial = evaluate_holdout_records(records, SlrEnsembleModel(), default_bias_blend_config())
    by_id = {m.model_id: m for m in partial.models}
    assert {mid: m.sample_count for mid, m in by_id.items()} == {
        "cirque_ml_v1": 24,
        "ecmwf_ifs": 23,
        "noaa_hrrr": 24,
        "noaa_nbm": 23,
        "noaa_gfs": 23,
    }
    # The untouched baseline keeps its exact errors; nothing was imputed for the others.
    full_hrrr = next(m for m in full.models if m.model_id == "noaa_hrrr")
    hrrr = by_id["noaa_hrrr"]
    assert (hrrr.mae_cm, hrrr.rmse_cm, hrrr.bias_cm, hrrr.slr_mae) == (
        full_hrrr.mae_cm,
        full_hrrr.rmse_cm,
        full_hrrr.bias_cm,
        full_hrrr.slr_mae,
    )
    assert all(math.isfinite(m.mae_cm) and math.isfinite(m.rmse_cm) for m in partial.models)


def test_synthetic_backtest_scorecard_is_labelled_synthetic() -> None:
    card = run_chronological_backtest()
    # No CSV -> simulated storms. The scorecard must say so instead of naming real SNOTEL
    # stations and a real evaluation period.
    assert card.evaluation_period.startswith("Synthetic")
    assert "SNOTEL (1308" not in card.reference_station
    assert card.notes[0].startswith("SYNTHETIC DATA")


# --------------------------------------------------------------------------------------
# Probabilistic skill summary, bootstrap, Diebold-Mariano
# --------------------------------------------------------------------------------------


def test_compute_skill_summary_hand_values_and_boundary_coverage() -> None:
    y = np.array([0.0, 10.0, 40.0])
    q = np.array([[0.0, 0.0, 0.0], [5.0, 10.0, 20.0], [10.0, 20.0, 30.0]])
    out = compute_skill_summary(y, q)
    assert out["n"] == 3
    # Coverage: 0 in [0, 0] (tie on both bounds counts), 10 in [5, 20], 40 not in [10, 30].
    assert out["coverage_80pct"] == 0.6667
    assert out["mae_cm"] == 6.6667  # (0 + 0 + 20) / 3
    assert out["bias_cm"] == -6.6667
    assert out["rmse_cm"] == round(math.sqrt(400.0 / 3.0), 4)
    # Per-row CRPS: 0, (1.0 + 0 + 2.0)/3 = 1.0, (6 + 20 + 18)/3 = 14.6667 -> mean 5.2222
    assert out["crps_cm"] == 5.2222
    assert 0.0 <= out["brier_6in"] <= 1.0 and 0.0 <= out["brier_12in"] <= 1.0

    # Crossed / negative quantiles are clamped at 0 and sorted before scoring.
    crossed = compute_skill_summary(np.array([10.0]), np.array([[20.0, 10.0, -5.0]]))
    assert crossed["coverage_80pct"] == 1.0 and crossed["mae_cm"] == 0.0

    with pytest.raises(ValueError, match="empty"):
        compute_skill_summary(np.array([]), np.empty((0, 3)))
    with pytest.raises(ValueError, match="finite"):
        compute_skill_summary(np.array([np.nan]), np.array([[1.0, 2.0, 3.0]]))
    with pytest.raises(ValueError, match="equal length"):
        compute_skill_summary(np.array([1.0, 2.0]), np.array([[1.0, 2.0, 3.0]]))


def test_diebold_mariano_hand_computed_statistic_and_clustering() -> None:
    # Two stations per date; per-date mean loss differences are [-1, -2, -3, -2, -2].
    dates = np.repeat(np.array(["d1", "d2", "d3", "d4", "d5"]), 2)
    loss_b = np.full(10, 5.0)
    daily_diff = np.array([-1.0, -2.0, -3.0, -2.0, -2.0])
    loss_a = loss_b + np.repeat(daily_diff, 2) + np.tile([0.5, -0.5], 5)

    out = diebold_mariano_clustered(loss_a, loss_b, dates)
    # mean = -2; centered = [1, 0, -1, 0, 0]; gamma0 = 2/5; T=5 < 8 -> no HAC lags.
    # DM = -2 / sqrt(0.4 / 5) = -7.0711; HLN factor sqrt(4/5) -> -6.3246, df = 4.
    assert out["n_days"] == 5  # clustered by date, not N=10 rows
    assert out["mean_diff"] == -2.0
    assert out["dm_stat"] == -6.3246
    expected_p = 2.0 * student_t.sf(abs(-2.0 / math.sqrt(0.08) * math.sqrt(0.8)), df=4)
    assert out["p_value"] == pytest.approx(expected_p, rel=1e-9)
    assert out["p_value"] < 0.01

    # Antisymmetric: swapping the models flips the sign, same p-value.
    swapped = diebold_mariano_clustered(loss_b, loss_a, dates)
    assert swapped["dm_stat"] == 6.3246 and swapped["mean_diff"] == 2.0
    assert swapped["p_value"] == pytest.approx(out["p_value"])


def test_diebold_mariano_degenerate_inputs_do_not_claim_significance() -> None:
    # Fewer than three distinct dates: no test is possible.
    two = diebold_mariano_clustered([1.0, 2.0, 3.0], [2.0, 3.0, 4.0], ["a", "a", "b"])
    assert two == {"dm_stat": 0.0, "p_value": 1.0, "mean_diff": -1.0, "n_days": 2}
    # Identical losses: zero difference, p = 1 (no divide-by-zero).
    same = diebold_mariano_clustered(np.ones(6), np.ones(6), list("abcdef"))
    assert same["dm_stat"] == 0.0 and same["p_value"] == 1.0
    with pytest.raises(ValueError, match="empty"):
        diebold_mariano_clustered([], [], [])
    with pytest.raises(ValueError, match="finite"):
        diebold_mariano_clustered([np.nan, 1.0, 1.0], [1.0, 1.0, 1.0], ["a", "b", "c"])
    with pytest.raises(ValueError, match="equal length"):
        diebold_mariano_clustered([1.0, 2.0], [1.0], ["a", "b"])


def _bootstrap_fixture() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    rng = np.random.default_rng(7)
    n_days, per_day = 30, 4
    dates = np.repeat(np.array([f"2025-01-{d + 1:02d}" for d in range(n_days)]), per_day)
    truth = rng.gamma(2.0, 6.0, size=n_days * per_day)
    p50 = np.maximum(0.0, truth + rng.normal(0.0, 4.0, size=truth.size))
    return truth, np.column_stack([p50 * 0.6, p50, p50 * 1.5]), dates


def test_block_bootstrap_is_seeded_and_matches_point_metrics() -> None:
    y, q, dates = _bootstrap_fixture()
    first = block_bootstrap_ci(y, q, dates, n_boot=200, seed=42)
    again = block_bootstrap_ci(y, q, dates, n_boot=200, seed=42)
    other = block_bootstrap_ci(y, q, dates, n_boot=200, seed=43)
    assert first == again  # same seed -> bit-identical intervals
    assert first["crps_cm"]["ci_low"] != other["crps_cm"]["ci_low"]  # seed actually used

    summary = compute_skill_summary(y, q)
    for key in ("crps_cm", "mae_cm", "coverage_80pct", "brier_6in", "brier_12in"):
        assert first[key]["point"] == pytest.approx(summary[key], abs=1e-4)
        assert first[key]["ci_low"] <= first[key]["point"] <= first[key]["ci_high"]
    assert first["crps_cm"]["ci_low"] < first["crps_cm"]["ci_high"]


def test_block_bootstrap_resamples_whole_dates_not_rows() -> None:
    y, q, _ = _bootstrap_fixture()
    # All rows on one date form a single block: every resample is the full sample, so the
    # interval collapses to the point estimate. A naive row-level bootstrap would not.
    one_day = np.full(len(y), "2025-01-01")
    out = block_bootstrap_ci(y, q, one_day, n_boot=50, seed=1)
    for stats in out.values():
        assert stats["ci_low"] == stats["point"] == stats["ci_high"]

    with pytest.raises(ValueError, match="n_boot"):
        block_bootstrap_ci(y, q, one_day, n_boot=0)
    with pytest.raises(ValueError, match="empty"):
        block_bootstrap_ci(np.array([]), np.empty((0, 3)), np.array([]))
    with pytest.raises(ValueError, match="finite"):
        block_bootstrap_ci(np.array([np.nan]), np.array([[1.0, 2.0, 3.0]]), np.array(["a"]))


# --------------------------------------------------------------------------------------
# Mondrian conformal calibration
# --------------------------------------------------------------------------------------


def test_mondrian_offsets_hand_computed_with_empty_bin_fallback() -> None:
    q = np.tile([5.0, 10.0, 15.0], (4, 1))
    y = np.array([4.0, 6.0, 10.0, 18.0])
    cond = np.ones(4)  # every row lands below the single edge -> bin 1 is empty
    fit = fit_mondrian_conformal(q, y, cond, bin_edges=[100.0], alpha=0.20, min_bin_samples=1)
    # Lower scores q10 - y = [1, -1, -5, -13]; upper scores y - q90 = [-11, -9, -5, 3].
    # n=4: ceil((n+1) * 0.9) / n = 5/4 > 1 -> finite-sample level saturates at the max score.
    assert fit["binCounts"] == [4, 0]
    assert fit["lowerOffsetsCm"] == [1.0, 1.0]  # empty bin inherits the global offset
    assert fit["upperOffsetsCm"] == [3.0, 3.0]

    out = apply_mondrian_conformal(np.array([[5.0, 10.0, 15.0]]), np.array([500.0]), fit)
    np.testing.assert_allclose(out, [[4.0, 10.0, 18.0]])

    with pytest.raises(ValueError, match="alpha"):
        fit_mondrian_conformal(q, y, cond, bin_edges=[100.0], alpha=1.0)
    with pytest.raises(ValueError, match="empty"):
        fit_mondrian_conformal(np.empty((0, 3)), np.array([]), np.array([]), bin_edges=[1.0])
    with pytest.raises(ValueError, match="finite"):
        fit_mondrian_conformal(q, np.array([np.nan, 1.0, 1.0, 1.0]), cond, bin_edges=[1.0])


def test_mondrian_finite_sample_quantile_is_never_below_the_exact_conformal_rank() -> None:
    n = 19
    scores = np.arange(1.0, n + 1.0)  # upper scores y - q90 = 1..19
    q = np.zeros((n, 3))
    fit = fit_mondrian_conformal(q, scores, np.zeros(n), bin_edges=[], alpha=0.20)
    # Exact split-conformal rank for the 0.9 tail level: ceil(20 * 0.9) = 18th order statistic.
    assert 18.0 <= fit["upperOffsetsCm"][0] <= 19.0


def test_mondrian_calibration_restores_coverage_on_exchangeable_holdout() -> None:
    rng = np.random.default_rng(123)

    def _sample(n: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        swe = rng.gamma(2.0, 12.0, size=n)  # conditioning feature (mm)
        truth = swe * rng.lognormal(0.0, 0.45, size=n)
        raw = np.column_stack([swe * 0.9, swe, swe * 1.1])  # far too narrow on purpose
        return truth, raw, swe

    edges = [8.0, 20.0, 40.0, 65.0]
    y_cal, q_cal, c_cal = _sample(3000)
    y_test, q_test, c_test = _sample(6000)  # disjoint draw: calibration never sees it

    def _coverage(y: np.ndarray, q: np.ndarray) -> float:
        return float(np.mean((y >= q[:, 0]) & (y <= q[:, 2])))

    assert _coverage(y_test, q_test) < 0.35  # raw band is badly under-dispersed

    fit = fit_mondrian_conformal(q_cal, y_cal, c_cal, bin_edges=edges, alpha=0.20)
    calibrated = apply_mondrian_conformal(q_test, c_test, fit)
    # Marginal guarantee: >= 1 - alpha (up to sampling noise), and not vacuously wide.
    assert 0.78 <= _coverage(y_test, calibrated) <= 0.90
    # Mondrian (per-regime) guarantee: every populated bin is individually calibrated.
    bins = np.digitize(c_test, edges)
    for b in range(len(edges) + 1):
        mask = bins == b
        if mask.sum() >= 300:
            assert _coverage(y_test[mask], calibrated[mask]) >= 0.75
    # Output invariants.
    assert np.all(calibrated[:, 0] >= 0.0)
    assert np.all(calibrated[:, 0] <= calibrated[:, 1])
    assert np.all(calibrated[:, 1] <= calibrated[:, 2])


# --------------------------------------------------------------------------------------
# Exported MLP evaluation and statistical baselines
# --------------------------------------------------------------------------------------


def _identity_mlp(**extra: Any) -> dict[str, Any]:
    return {
        "inputMean": [0.0, 0.0, 0.0],
        "inputStd": [1.0, 1.0, 1.0],
        "layers": [{"weight": np.eye(3).tolist(), "bias": [0.0, 0.0, 0.0]}],
        **extra,
    }


def test_exported_mlp_forward_pass_hand_values_and_monotone_heads() -> None:
    ln2 = math.log(2.0)
    out = evaluate_exported_mlp(np.zeros((1, 3)), _identity_mlp())
    # q10 = softplus(0) = ln 2; each further head adds another softplus(0).
    np.testing.assert_allclose(out, [[ln2, 2 * ln2, 3 * ln2]], rtol=1e-12)

    rng = np.random.default_rng(0)
    many = evaluate_exported_mlp(rng.normal(0.0, 5.0, size=(200, 3)), _identity_mlp())
    assert np.all(many[:, 0] >= 0.0)
    assert np.all(np.diff(many, axis=1) >= 0.0)  # quantiles can never cross

    mondrian = {
        "featureIndex": 2,
        "binEdges": [1.0],
        "lowerOffsetsCm": [0.1, 0.2],
        "upperOffsetsCm": [1.0, 2.0],
    }
    cal = evaluate_exported_mlp(np.zeros((1, 3)), _identity_mlp(mondrianConformal=mondrian))
    np.testing.assert_allclose(cal, [[ln2 - 0.1, 2 * ln2, 3 * ln2 + 1.0]], rtol=1e-12)
    raw = evaluate_exported_mlp(
        np.zeros((1, 3)), _identity_mlp(mondrianConformal=mondrian), apply_conformal=False
    )
    np.testing.assert_allclose(raw, out)


def test_exported_mlp_rejects_mismatched_or_corrupt_artifacts() -> None:
    with pytest.raises(ValueError, match="to match the exported MLP"):
        evaluate_exported_mlp(np.zeros((2, 4)), _identity_mlp())
    with pytest.raises(ValueError, match="missing required keys"):
        evaluate_exported_mlp(np.zeros((1, 3)), {"layers": []})
    with pytest.raises(ValueError, match="3 quantile heads"):
        two_heads = _identity_mlp()
        two_heads["layers"] = [{"weight": np.ones((2, 3)).tolist(), "bias": [0.0, 0.0]}]
        evaluate_exported_mlp(np.zeros((1, 3)), two_heads)
    with pytest.raises(ValueError, match="non-finite weights"):
        nan_w = _identity_mlp()
        nan_w["layers"][0]["bias"] = [0.0, float("nan"), 0.0]
        evaluate_exported_mlp(np.zeros((1, 3)), nan_w)
    with pytest.raises(ValueError, match="finite"):
        evaluate_exported_mlp(np.array([[0.0, np.nan, 0.0]]), _identity_mlp())
    with pytest.raises(ValueError, match="featureIndex"):
        bad_idx = _identity_mlp(
            mondrianConformal={
                "featureIndex": 9,
                "binEdges": [],
                "lowerOffsetsCm": [0.0],
                "upperOffsetsCm": [0.0],
            }
        )
        evaluate_exported_mlp(np.zeros((1, 3)), bad_idx)


def _emos_frame(n: int, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    swe = rng.gamma(2.0, 6.0, size=n)
    return {
        "nwp_p50_swe_mm": swe,
        "temp_700mb_c": rng.normal(-8.0, 3.0, size=n),
        "elevation_anomaly_m": rng.normal(0.0, 300.0, size=n),
        "nwp_model_spread_mm": rng.gamma(1.5, 2.0, size=n),
        "obs_snow_cm": np.maximum(0.0, swe * 1.1 + rng.normal(0.0, 3.0, size=n)),
    }


def test_statistical_baselines_are_deterministic_monotone_and_reject_nan() -> None:
    train, test = _emos_frame(150, 1), _emos_frame(40, 2)
    emos = fit_predict_emos(train, test)
    assert emos.shape == (40, 3)
    assert np.all(np.isfinite(emos)) and np.all(emos >= 0.0)
    assert np.all(np.diff(emos, axis=1) >= 0.0)
    np.testing.assert_array_equal(emos, fit_predict_emos(train, test))

    poisoned = dict(train)
    poisoned["obs_snow_cm"] = train["obs_snow_cm"].copy()
    poisoned["obs_snow_cm"][3] = np.nan
    with pytest.raises(ValueError, match="finite"):
        fit_predict_emos(poisoned, test)

    x_tr = np.column_stack([train["nwp_p50_swe_mm"], train["temp_700mb_c"]])
    x_te = np.column_stack([test["nwp_p50_swe_mm"], test["temp_700mb_c"]])
    lqr = fit_predict_lqr(x_tr, train["obs_snow_cm"], x_te, max_train_rows=100, seed=5)
    assert lqr.shape == (40, 3) and np.all(lqr >= 0.0)
    assert np.all(np.diff(lqr, axis=1) >= 0.0)
    np.testing.assert_array_equal(
        lqr, fit_predict_lqr(x_tr, train["obs_snow_cm"], x_te, max_train_rows=100, seed=5)
    )
    with pytest.raises(ValueError, match="finite"):
        fit_predict_lqr(x_tr, poisoned["obs_snow_cm"], x_te)
    with pytest.raises(ValueError, match="non-empty"):
        fit_predict_lqr(np.empty((0, 2)), np.array([]), x_te)


# --------------------------------------------------------------------------------------
# Experiment-record writers and benchmark-script helpers
# --------------------------------------------------------------------------------------


def test_experiment_records_refuse_silent_overwrite_and_nan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv(rec.OVERWRITE_ENV, raising=False)
    target = tmp_path / "experiments" / "scientific_benchmark_x.json"

    rec.write_record(target, {"crps_cm": 2.5}, overwrite=False)
    assert json.loads(target.read_text(encoding="utf-8")) == {"crps_cm": 2.5}

    with pytest.raises(FileExistsError, match="--overwrite"):
        rec.write_record(target, {"crps_cm": 9.9}, overwrite=False)
    assert json.loads(target.read_text(encoding="utf-8")) == {"crps_cm": 2.5}  # untouched

    with pytest.raises(ValueError, match="NaN"):
        rec.write_record(target, {"crps_cm": float("nan")}, overwrite=True)
    assert json.loads(target.read_text(encoding="utf-8")) == {"crps_cm": 2.5}  # untouched

    rec.write_record(target, {"crps_cm": 2.4}, overwrite=True)
    assert json.loads(target.read_text(encoding="utf-8")) == {"crps_cm": 2.4}
    assert [p.name for p in target.parent.iterdir()] == [target.name]  # no temp files left

    assert rec.overwrite_requested([]) is False
    assert rec.overwrite_requested(["--overwrite"]) is True
    monkeypatch.setenv(rec.OVERWRITE_ENV, "1")
    assert rec.overwrite_requested([]) is True

    with pytest.raises(FileNotFoundError, match="missing.parquet"):
        rec.require_inputs([target, tmp_path / "missing.parquet"])
    assert rec.first_existing([tmp_path / "nope.json", target]) == target


def test_2d_mondrian_script_handles_empty_slices_and_sparse_bins() -> None:
    mod = _load_script("benchmark_conus_2d_mondrian")

    # No warm rows and no >= 30 cm storms: undefined slices are None, not a crash or 0.0.
    y = np.array([5.0, 8.0, 12.0])
    preds = np.column_stack([y - 2.0, y, y + 2.0])
    split = mod._evaluate_split(y, np.full(3, -10.0), preds)
    assert split["warm_n"] == 0 and split["warm_crps_cm"] is None
    assert split["heavy_n"] == 0 and split["heavy_30cm_coverage"] is None
    assert split["coverage_80pct"] == 1.0
    # An undefined heavy-storm coverage can never satisfy the promotion gate.
    assert mod._promotion_verdict(split, live_crps_cm=99.0) == "HOLD"
    in_gate = {**split, "coverage_80pct": 0.80}
    assert mod._promotion_verdict(in_gate, live_crps_cm=99.0) == "HOLD"  # heavy still None
    assert mod._promotion_verdict({**in_gate, "heavy_30cm_coverage": 0.5}, 99.0) == "PROMOTE"
    assert mod._promotion_verdict({**in_gate, "heavy_30cm_coverage": 0.5}, 0.0) == "HOLD"
    assert mod._fmt(None) == "—" and mod._fmt(0.5, ".2f", 100.0, "%") == "50.00%"

    # 40 calibration rows in the lowest SWE bin, 2 in the next, none above.
    rng = np.random.default_rng(3)
    n = 42
    swe = np.concatenate([np.full(40, 2.0), np.full(2, 10.0)])
    truth = rng.gamma(2.0, 4.0, size=n)
    q = np.column_stack([truth * 0.0 + 3.0, truth * 0.0 + 5.0, truth * 0.0 + 7.0])
    fit = mod.fit_2d_mondrian_conformal(
        q, truth, swe, np.full(n, -6.0), [8.0, 20.0, 40.0, 65.0], [-4.0, -1.5], min_bin_samples=25
    )
    pooled_hi = mod._quantile_offset(truth - 7.0, 0.20)
    pooled_hi_heavy = mod._quantile_offset(truth - 7.0, 0.12)
    # Under-sampled (n=2) and empty SWE bins fall back to the pooled calibration set rather
    # than a 2-sample max or a silent 0.0 offset.
    assert fit["upperOffsetsCm"][1] == [pooled_hi] * 3
    assert fit["upperOffsetsCm"][2] == [pooled_hi] * 3
    assert fit["upperOffsetsCm"][4] == [pooled_hi_heavy] * 3
    assert pooled_hi > 0.0
    with pytest.raises(ValueError, match="finite"):
        mod.fit_2d_mondrian_conformal(
            q, np.full(n, np.nan), swe, np.full(n, -6.0), [8.0], [-4.0]
        )


def test_pivotal_script_uses_finite_sample_quantile_and_survives_tied_bins() -> None:
    mod = _load_script("benchmark_pivotal_and_hurdle")
    scores = np.arange(1.0, 20.0)  # 1..19
    # ceil((19 + 1) * 0.9) = 18th order statistic (a plain 0.9 quantile would give 17.2).
    assert mod._conformal_quantile(scores, 0.10) == 18.0
    assert mod._conformal_quantile(np.arange(1.0, 10.0), 0.10) == 9.0  # rank 9 of 9
    with pytest.raises(ValueError, match="empty"):
        mod._conformal_quantile(np.array([]), 0.10)

    # Conditioning feature is constant -> all quintile edges tie and bins 0-3 are empty.
    rng = np.random.default_rng(11)
    n = 60
    x = np.zeros((n, 14))
    truth = rng.gamma(2.0, 5.0, size=n)
    raw = np.tile([4.0, 8.0, 12.0], (n, 1))
    params = mod._fit_pivotal_mondrian(x, truth, raw)
    assert all(math.isfinite(v) for v in params["s_lo"] + params["s_hi"])
    pooled_hi = round(max(0.0, mod._conformal_quantile((truth - 12.0) / 4.0, 0.10)), 4)
    assert params["s_hi"][:4] == [pooled_hi] * 4  # empty bins inherit the pooled offset
    assert pooled_hi > 0.0

    out = mod._apply_pivotal_mondrian(x, raw, params)
    assert np.all(out[:, 0] <= out[:, 1]) and np.all(out[:, 1] <= out[:, 2])

    # One >= 30 cm storm, inside its band; group coverage std over a single 60-row group is 0.
    heavy_truth = np.concatenate([[35.0], np.full(n - 1, 8.0)])
    heavy_preds = np.column_stack([heavy_truth - 1.0, heavy_truth, heavy_truth + 1.0])
    summary = mod._eval_with_group_std(_Frame(n), heavy_truth, heavy_preds, "state")
    assert summary["heavy_30cm_coverage"] == 1.0 and summary["group_cov_std"] == 0.0
    no_heavy = mod._eval_with_group_std(
        _Frame(3), np.array([1.0, 2.0, 3.0]), np.tile([0.0, 2.0, 4.0], (3, 1)), "state"
    )
    assert no_heavy["heavy_30cm_coverage"] is None  # zero events -> undefined, not 0 %
    assert no_heavy["group_cov_std"] is None  # no group with >= 30 rows
    assert mod._pct(None) == "—"


def test_aci_stream_is_causal_and_rejects_unsorted_dates() -> None:
    mod = _load_script("benchmark_aci_regional")
    rng = np.random.default_rng(5)
    n_days, per_day = 40, 5
    dates = np.repeat(np.array([f"2025-{1 + d // 28:02d}-{1 + d % 28:02d}" for d in range(40)]), 5)
    n = n_days * per_day
    truth = rng.gamma(2.0, 5.0, size=n)
    raw = np.tile([6.0, 10.0, 14.0], (n, 1))
    static = np.tile([2.0, 10.0, 22.0], (n, 1))

    preds, alpha_end = mod.run_aci_region_stream(
        dates, raw, static, truth, gamma=0.05, asymmetric=True
    )
    assert 0.01 <= alpha_end <= 0.95
    assert np.all(preds[:, 0] <= preds[:, 1]) and np.all(preds[:, 1] <= preds[:, 2])

    # Zero leakage: changing outcomes from day 20 onward cannot alter predictions before it.
    cut = 20 * per_day
    future = truth.copy()
    future[cut:] += 100.0
    preds_future, _ = mod.run_aci_region_stream(
        dates, raw, static, future, gamma=0.05, asymmetric=True
    )
    np.testing.assert_array_equal(preds[: cut + per_day], preds_future[: cut + per_day])
    assert not np.array_equal(preds[cut + per_day :], preds_future[cut + per_day :])

    with pytest.raises(ValueError, match="sorted chronologically"):
        mod.run_aci_region_stream(
            dates[::-1], raw, static, truth, gamma=0.05, asymmetric=False
        )


def test_live_audit_scripts_do_not_impute_missing_fields() -> None:
    drift = _load_script("audit_live_d1_drift")
    scores = [
        {"withinP10P90": True, "observedSnowCm": 4.0, "cirqueErrorCm": 0.5},
        {"withinP10P90": False, "observedSnowCm": 0.0, "cirqueErrorCm": 1.2},
        {"withinP10P90": False, "observedSnowCm": 12.0, "cirqueErrorCm": -6.0},
        {"observedSnowCm": None, "cirqueErrorCm": None},  # unscored row, null observation
        "garbage",
    ]
    stats = drift.summarize_ledger(scores)  # type: ignore[arg-type]
    assert stats["total_scores"] == 4
    assert stats["coverage_scored_count"] == 3
    assert stats["miss_count"] == 2  # the unscored row is not a miss
    assert stats["zero_obs_count"] == 1  # a null observation is not a zero-snow day
    assert stats["zero_obs_miss_count"] == 1
    assert stats["overprediction_miss_count"] == 1
    assert stats["zero_obs_share_of_misses"] == 0.5
    assert drift.summarize_ledger([])["zero_obs_share_of_misses"] is None

    recs = drift.build_recommendations(
        stats,
        [
            {"label": "United States", "coverage80pct": 0.31},
            {"label": "Japan", "coverage80pct": 0.82},
            {"label": "Nordics", "coverage80pct": None},
        ],
    )
    # Figures quoted in the regenerated report come from the fetched data.
    assert "currently 1/2 misses in the latest 3 scored rows" in recs[0]
    assert "United States (31.0% live cov)" in recs[-1]
    assert "Japan" not in recs[-1] and "Nordics" not in recs[-1]
    assert len(drift.build_recommendations(stats, [])) == 2  # no low-coverage region -> no claim

    canada = _load_script("audit_canada_coverage")
    out = canada._summarize_live_scores(
        [
            {"ledgerId": 1, "withinP10P90": False, "observedSnowCm": 20.0, "cirqueErrorCm": -8.0},
            {"ledgerId": 2, "withinP10P90": True, "observedSnowCm": 3.0, "cirqueErrorCm": 2.0,
             "crpsCm": 1.0},
            {"ledgerId": 3},  # row with no scores at all
        ],
        {"1": {"cirqueP10Cm": 2.0, "cirqueP90Cm": 12.0}},
    )
    assert out["n"] == 3 and out["n_coverage_scored"] == 2
    assert out["mae_cm"] == 5.0  # (8 + 2) / 2, the empty row is not a 0-error forecast
    assert out["bias_cm"] == -3.0
    assert out["crps_cm"] == 1.0
    assert out["coverage_80pct"] == 0.5
    assert out["zero_obs_count"] == 0
    assert out["underprediction_misses"] == 1 and out["overprediction_misses"] == 0
    empty = canada._summarize_live_scores([], {})
    assert empty["n"] == 0 and empty["mae_cm"] is None and empty["coverage_80pct"] is None


def test_nbm_benchmark_never_fabricates_station_coordinates() -> None:
    kept, coords = stations_with_coords(
        ["A", "B", "C", "D"],
        {"A": (40.5, -111.6), "C": (float("nan"), -110.0), "D": (140.0, -110.0)},
    )
    # B (unknown), C (non-finite) and D (impossible latitude) are excluded from the NBM
    # match instead of being scored at a placeholder grid point.
    assert kept == ["A"]
    np.testing.assert_allclose(coords, [[40.5, -111.6]])
    none_kept, none_coords = stations_with_coords(["B"], {})
    assert none_kept == [] and none_coords.shape == (0, 2)
    # The benchmark script must use this helper rather than a default coordinate.
    source = (SCRIPTS_DIR / "benchmark_full_nbm_2026.py").read_text(encoding="utf-8")
    assert "stations_with_coords(" in source and "(40.5, -111.6)" not in source


# --------------------------------------------------------------------------------------
# Hugging Face publish guardrails
# --------------------------------------------------------------------------------------


def _edge_weights(pad: int = 0) -> str:
    return json.dumps(
        {
            "version": "test",
            "mlp": {"layers": [], "inputMean": [0.0], "inputStd": [1.0]},
            "pad": "x" * pad,
        }
    )


def test_publish_hf_validates_artifacts(tmp_path: Path) -> None:
    mod = _load_script("publish_hf")

    good_parquet = tmp_path / "ok.parquet"
    good_parquet.write_bytes(b"PAR1" + b"\x00" * 32 + b"PAR1")
    mod.validate_upload(good_parquet, "ok.parquet")

    truncated = tmp_path / "truncated.parquet"
    truncated.write_bytes(b"PAR1" + b"\x00" * 32)  # interrupted download: no footer magic
    with pytest.raises(ValueError, match="not a complete Parquet"):
        mod.validate_upload(truncated, "truncated.parquet")

    empty = tmp_path / "empty.md"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="is empty"):
        mod.validate_upload(empty, "README.md")

    nan_json = tmp_path / "bench.json"
    nan_json.write_text('{"crps_cm": NaN}', encoding="utf-8")
    with pytest.raises(ValueError, match="not strict JSON"):
        mod.validate_upload(nan_json, "scientific_benchmark_v1.json")

    weights = tmp_path / "edge_model_v5.json"
    weights.write_text(_edge_weights(), encoding="utf-8")
    mod.validate_upload(weights, "edge_model_v5.json")

    fat = tmp_path / "edge_model_fat.json"
    fat.write_text(_edge_weights(pad=mod.MAX_EDGE_WEIGHTS_BYTES), encoding="utf-8")
    with pytest.raises(ValueError, match="under 300 KB"):
        mod.validate_upload(fat, "edge_model_v5.json")

    not_weights = tmp_path / "cirque-2.1-global.json"
    not_weights.write_text('{"hello": 1}', encoding="utf-8")
    with pytest.raises(ValueError, match="missing mlp weights"):
        mod.validate_upload(not_weights, "cirque-2.1-global.json")

    with pytest.raises(ValueError) as excinfo:
        mod.validate_uploads([(truncated, "a.parquet"), (fat, "edge_model_v5.json")])
    assert "truncated.parquet" in str(excinfo.value) and "edge_model_fat.json" in str(excinfo.value)


def test_publish_hf_defaults_to_dry_run_and_never_touches_the_hub(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_script("publish_hf")

    class _ExplodingHub(ModuleType):
        def __getattr__(self, name: str) -> Any:
            raise AssertionError(f"huggingface_hub.{name} must not be used in a dry run")

    monkeypatch.setitem(sys.modules, "huggingface_hub", _ExplodingHub("huggingface_hub"))
    monkeypatch.setenv("HF_TOKEN", "hf_secret_token_value")

    weights = tmp_path / "edge_model_v5.json"
    weights.write_text(_edge_weights(), encoding="utf-8")
    missing = tmp_path / "absent"
    argv = [
        "--weights-v5", str(weights),
        "--parquet-v3", str(missing / "a.parquet"),
        "--global-parquet", str(missing / "b.parquet"),
        "--weights-v4", str(missing / "c.json"),
        "--global-weights", str(missing / "d.json"),
        "--global-weights-v7", str(missing / "e.json"),
        "--global-weights-v8", str(missing / "f.json"),
        "--global-parquet-v4", str(missing / "g.parquet"),
        "--backfill-2026", str(missing / "h.parquet"),
    ]  # fmt: skip
    mod.main(argv)  # no --publish: must only validate and print the plan
    out = capsys.readouterr().out
    assert "[dry-run] Nothing was uploaded" in out
    assert f"{weights}" in out and "-> edge_model_v5.json" in out
    assert "[skip] --parquet-v3 not found" in out
    assert "hf_secret_token_value" not in out  # the token never reaches stdout

    # An invalid artifact aborts before any upload planning, even in dry-run mode.
    weights.write_text('{"mlp": NaN}', encoding="utf-8")
    with pytest.raises(ValueError, match="Refusing to publish invalid artifacts"):
        mod.main(argv)

    with pytest.raises(SystemExit):
        mod.main([*argv, "--publish", "--dry-run"])
