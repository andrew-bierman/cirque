"""Meteorological verification metrics: MAE, RMSE, Bias, Brier Score, CRPS, and Skill Score."""

from __future__ import annotations

import math

import numpy as np
from numpy.typing import ArrayLike
from scipy.stats import norm


def _validated_1d_arrays(*values: ArrayLike) -> tuple[np.ndarray, ...]:
    arrs = tuple(np.asarray(v, dtype=np.float64) for v in values)
    for arr in arrs:
        if arr.ndim != 1:
            raise ValueError(f"Expected 1D array, got shape {arr.shape}")
    if arrs[0].size == 0:
        raise ValueError("Input arrays must be non-empty")
    expected_len = arrs[0].shape[0]
    if any(arr.shape[0] != expected_len for arr in arrs[1:]):
        raise ValueError("Input arrays must have equal length")
    if not all(np.all(np.isfinite(arr)) for arr in arrs):
        raise ValueError("Input arrays must contain only finite values")
    return arrs


def mae(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Mean Absolute Error."""
    t, p = _validated_1d_arrays(y_true, y_pred)
    return round(float(np.mean(np.abs(p - t))), 4)


def rmse(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Root Mean Squared Error."""
    t, p = _validated_1d_arrays(y_true, y_pred)
    return round(float(np.sqrt(np.mean((p - t) ** 2))), 4)


def bias_error(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Signed Mean Error: mean(y_pred - y_true)."""
    t, p = _validated_1d_arrays(y_true, y_pred)
    return round(float(np.mean(p - t)), 4)


def brier_score_threshold(
    y_true: ArrayLike,
    prob_exceed: ArrayLike,
    threshold_cm: float = 15.0,
) -> float:
    """Brier score for exceeding a powder-day threshold (default >= 15 cm)."""
    if isinstance(threshold_cm, bool) or not math.isfinite(threshold_cm):
        raise ValueError(f"threshold_cm must be finite, got {threshold_cm!r}")
    t, raw_p = _validated_1d_arrays(y_true, prob_exceed)
    p = np.clip(raw_p, 0.0, 1.0)
    obs_event = (t >= threshold_cm).astype(np.float64)
    return round(float(np.mean((p - obs_event) ** 2)), 4)


def crps_gaussian(y_true: ArrayLike, mu: ArrayLike, sigma: ArrayLike) -> float:
    """Exact closed-form Continuous Ranked Probability Score for Gaussian forecasts."""
    t, m, raw_s = _validated_1d_arrays(y_true, mu, sigma)
    s = np.maximum(1e-6, raw_s)
    z = (t - m) / s
    score = s * (z * (2.0 * norm.cdf(z) - 1.0) + 2.0 * norm.pdf(z) - 1.0 / np.sqrt(np.pi))
    return round(float(np.mean(score)), 4)


def crps_quantiles(
    y_true: ArrayLike,
    p10: ArrayLike,
    p50: ArrayLike,
    p90: ArrayLike,
) -> float:
    """Quantile-based CRPS approximation via pinball loss over {0.1, 0.5, 0.9}."""
    t, q10, q50, q90 = _validated_1d_arrays(y_true, p10, p50, p90)
    q_pairs = ((0.1, q10), (0.5, q50), (0.9, q90))
    losses = []
    for q, pred in q_pairs:
        err = t - pred
        pinball = np.maximum(q * err, (q - 1.0) * err)
        losses.append(2.0 * pinball)
    return round(float(np.mean(np.mean(losses, axis=0))), 4)


def skill_score(model_error: float, reference_error: float) -> float:
    """Skill score 1 - (model_error / reference_error); >0 beats reference."""
    if (
        isinstance(model_error, bool)
        or isinstance(reference_error, bool)
        or not (math.isfinite(model_error) and math.isfinite(reference_error))
    ):
        raise ValueError("model_error and reference_error must be finite")
    if reference_error <= 1e-9:
        return 0.0
    return round(float(1.0 - (model_error / reference_error)), 4)
