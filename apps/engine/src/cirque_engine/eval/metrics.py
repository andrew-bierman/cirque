"""Meteorological verification metrics: MAE, RMSE, Bias, Brier Score, CRPS, and Skill Score."""

from __future__ import annotations

import math

import numpy as np
from numpy.typing import ArrayLike
from scipy.stats import norm


def _to_arr(values: ArrayLike) -> np.ndarray:
    return np.asarray(values, dtype=np.float64)


def _validate_arrays(*arrays: np.ndarray) -> None:
    if not arrays:
        return
    ref_shape = arrays[0].shape
    if arrays[0].size == 0:
        raise ValueError("Metric inputs must be non-empty")
    for arr in arrays:
        if arr.shape != ref_shape:
            raise ValueError(f"Metric input shape {arr.shape} does not match {ref_shape}")
        if not np.all(np.isfinite(arr)):
            raise ValueError("Metric inputs must contain only finite values")


def mae(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Mean Absolute Error."""
    t, p = _to_arr(y_true), _to_arr(y_pred)
    _validate_arrays(t, p)
    return round(float(np.mean(np.abs(p - t))), 4)


def rmse(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Root Mean Squared Error."""
    t, p = _to_arr(y_true), _to_arr(y_pred)
    _validate_arrays(t, p)
    return round(float(np.sqrt(np.mean((p - t) ** 2))), 4)


def bias_error(y_true: ArrayLike, y_pred: ArrayLike) -> float:
    """Signed Mean Error: mean(y_pred - y_true)."""
    t, p = _to_arr(y_true), _to_arr(y_pred)
    _validate_arrays(t, p)
    return round(float(np.mean(p - t)), 4)


def brier_score_threshold(
    y_true: ArrayLike,
    prob_exceed: ArrayLike,
    threshold_cm: float = 15.0,
) -> float:
    """Brier score for exceeding a powder-day threshold (default >= 15 cm)."""
    t = _to_arr(y_true)
    raw_p = _to_arr(prob_exceed)
    _validate_arrays(t, raw_p)
    p = np.clip(raw_p, 0.0, 1.0)
    obs_event = (t >= threshold_cm).astype(np.float64)
    return round(float(np.mean((p - obs_event) ** 2)), 4)


def crps_gaussian(y_true: ArrayLike, mu: ArrayLike, sigma: ArrayLike) -> float:
    """Exact closed-form Continuous Ranked Probability Score for Gaussian forecasts."""
    t = _to_arr(y_true)
    m = _to_arr(mu)
    raw_s = _to_arr(sigma)
    _validate_arrays(t, m, raw_s)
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
    t = _to_arr(y_true)
    q10, q50, q90 = _to_arr(p10), _to_arr(p50), _to_arr(p90)
    _validate_arrays(t, q10, q50, q90)
    q_pairs = ((0.1, q10), (0.5, q50), (0.9, q90))
    losses = []
    for q, pred in q_pairs:
        err = t - pred
        pinball = np.maximum(q * err, (q - 1.0) * err)
        losses.append(2.0 * pinball)
    return round(float(np.mean(np.mean(losses, axis=0))), 4)


def skill_score(model_error: float, reference_error: float) -> float:
    """Skill score 1 - (model_error / reference_error); >0 beats reference."""
    if not (math.isfinite(model_error) and math.isfinite(reference_error)):
        raise ValueError("skill_score inputs must be finite")
    if reference_error <= 1e-9:
        return 0.0
    return round(float(1.0 - (model_error / reference_error)), 4)
