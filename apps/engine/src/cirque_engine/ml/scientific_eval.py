"""Peer-review statistical baselines, Diebold-Mariano significance, ablations, and QC audit."""

from __future__ import annotations

import math
import warnings
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np
from lightgbm import LGBMRegressor
from scipy.optimize import minimize
from scipy.stats import norm
from scipy.stats import t as student_t
from sklearn.linear_model import QuantileRegressor
from sklearn.preprocessing import StandardScaler

from cirque_engine.eval.metrics import (
    bias_error,
    brier_score_threshold,
    crps_quantiles,
    mae,
    rmse,
)
from cirque_engine.ml.joint_quantile import (
    THRESHOLD_6IN_CM,
    THRESHOLD_12IN_CM,
    JointQuantileFeatures,
    _exceedance_prob,
    apply_conformal_quantile_calibration,
    conformal_rank,
    extract_swe_feature_vector,
    fit_conformal_quantile_offset,
    min_conformal_samples,
)

SNOTEL_QC_BOUNDS: dict[str, float] = {
    "min_delta_swe_mm": 2.0,
    "min_delta_snow_cm": 1.5,
    "min_slr": 3.0,
    "max_slr": 30.0,
}

BASE_14_FEATURE_COLS: tuple[str, ...] = (
    "nwp_p10_swe_mm",
    "nwp_p50_swe_mm",
    "nwp_p90_swe_mm",
    "nwp_model_spread_mm",
    "temp_c",
    "temp_700mb_c",
    "dgz_fraction",
    "ridge_wind_kph",
    "windward_alignment",
    "elevation_anomaly_m",
    "slope_deg",
    "aspect_deg",
    "lake_effect_signal",
)


def extract_14_feature_matrix(rows: Sequence[Mapping[str, Any]] | Any) -> np.ndarray:
    """Extract the 14-column JointQuantileFeatures matrix matching edge_model_v4/global_v6."""
    if hasattr(rows, "itertuples"):
        tuples = rows[list(BASE_14_FEATURE_COLS)].itertuples(index=False, name=None)
        feats = [JointQuantileFeatures(*r) for r in tuples]
    else:
        feats = [
            JointQuantileFeatures(
                nwp_p10_swe_mm=float(r["nwp_p10_swe_mm"]),
                nwp_p50_swe_mm=float(r["nwp_p50_swe_mm"]),
                nwp_p90_swe_mm=float(r["nwp_p90_swe_mm"]),
                nwp_model_spread_mm=float(r["nwp_model_spread_mm"]),
                temp_c=float(r["temp_c"]),
                temp_700mb_c=float(r["temp_700mb_c"]),
                dgz_fraction=float(r["dgz_fraction"]),
                ridge_wind_kph=float(r["ridge_wind_kph"]),
                windward_alignment=float(r["windward_alignment"]),
                elevation_anomaly_m=float(r["elevation_anomaly_m"]),
                slope_deg=float(r["slope_deg"]),
                aspect_deg=float(r["aspect_deg"]),
                lake_effect_signal=float(r["lake_effect_signal"]),
            )
            for r in rows
        ]
    if not feats:
        return np.empty((0, 14), dtype=np.float64)
    mat = np.vstack([extract_swe_feature_vector(f) for f in feats])
    if not np.all(np.isfinite(mat)):
        raise ValueError("extract_14_feature_matrix encountered non-finite values")
    return mat


def _softplus_np(x: np.ndarray) -> np.ndarray:
    return np.where(x > 20.0, x, np.log1p(np.exp(np.clip(x, -40.0, 20.0))))


def _gelu_np(x: np.ndarray) -> np.ndarray:
    c = math.sqrt(2.0 / math.pi)
    return 0.5 * x * (1.0 + np.tanh(c * (x + 0.044715 * (x**3))))


def _layernorm_np(
    x: np.ndarray,
    weight: np.ndarray | None = None,
    bias: np.ndarray | None = None,
) -> np.ndarray:
    mean = np.mean(x, axis=1, keepdims=True)
    var = np.var(x, axis=1, keepdims=True)
    normed = (x - mean) / np.sqrt(var + 1e-5)
    if weight is not None:
        normed = normed * weight
    if bias is not None:
        normed = normed + bias
    return normed


def _layernorm_param(
    layer: Mapping[str, Any], key: str, width: int, layer_idx: int
) -> np.ndarray | None:
    """Read an optional per-unit LayerNorm vector; absent or JSON ``null`` means identity.

    ``np.asarray(None, dtype=float)`` is NaN and a length-1 vector broadcasts, so both used to
    produce wrong quantiles instead of an error (edge-ml.ts rejects a wrong-length vector).
    """
    raw = layer.get(key)
    if raw is None:
        return None
    arr = np.asarray(raw, dtype=np.float64)
    if arr.shape != (width,) or not np.all(np.isfinite(arr)):
        raise ValueError(
            f"mlp_dict layer {layer_idx} {key} must be {width} finite numbers, got shape "
            f"{arr.shape}"
        )
    return arr


def fit_mondrian_conformal(
    q_preds: np.ndarray,
    obs: np.ndarray,
    conditioning_values: np.ndarray,
    bin_edges: list[float],
    *,
    feature_index: int = 2,
    alpha: float = 0.20,
    min_bin_samples: int = 25,
) -> dict[str, Any]:
    """Fit asymmetric Mondrian conformal lower/upper offsets per conditioning regime.

    Each tail uses the exact finite-sample conformal order statistic
    ``ceil((n + 1) * (1 - alpha / 2))``. A bin falls back to the global offsets when it has
    fewer than ``min_bin_samples`` rows *or* too few rows for that order statistic to exist.
    If even the pooled calibration set is too small, the largest score is used and a
    ``RuntimeWarning`` is emitted because the coverage guarantee no longer holds.
    """
    if isinstance(alpha, bool) or not math.isfinite(alpha) or not (0.0 < alpha < 1.0):
        raise ValueError(f"alpha must be finite and in (0, 1), got {alpha!r}")
    if min_bin_samples < 1:
        raise ValueError(f"min_bin_samples must be >= 1, got {min_bin_samples}")

    q = np.asarray(q_preds, dtype=np.float64)
    y = np.asarray(obs, dtype=np.float64)
    cond = np.asarray(conditioning_values, dtype=np.float64)
    if q.ndim != 2 or q.shape[1] != 3:
        raise ValueError(f"q_preds must have shape (N, 3), got {q.shape}")
    if y.ndim != 1 or cond.ndim != 1:
        raise ValueError("obs and conditioning_values must be 1D arrays")
    if len(q) == 0:
        raise ValueError("Cannot fit Mondrian conformal offsets on empty arrays")
    if len(q) != len(y) or len(q) != len(cond):
        raise ValueError("q_preds, obs, and conditioning_values must have equal length")

    raw_edges = [float(e) for e in bin_edges]
    if not all(math.isfinite(e) for e in raw_edges):
        raise ValueError("bin_edges must contain only finite values")
    edges = sorted(raw_edges)
    if not (np.all(np.isfinite(q)) and np.all(np.isfinite(y)) and np.all(np.isfinite(cond))):
        raise ValueError("q_preds, obs, and conditioning_values must contain only finite values")

    s_lo = q[:, 0] - y
    s_hi = y - q[:, 2]

    tail_level = 1.0 - alpha / 2.0
    min_level_samples = min_conformal_samples(tail_level)

    def _q_offset(scores: np.ndarray) -> float:
        # k-th smallest score, k = ceil((n + 1) * level). np.quantile(..., k / n,
        # method="higher") lands one rank too high for every k < n (for a 25-row bin it
        # returns the single largest residual), so index the order statistic directly.
        n = len(scores)
        if n == 0:
            return 0.0
        rank = min(n, conformal_rank(n, tail_level))
        return round(float(np.sort(scores)[rank - 1]), 4)

    if len(q) < min_level_samples:
        warnings.warn(
            f"fit_mondrian_conformal: {len(q)} calibration rows are too few for alpha={alpha} "
            f"(need >= {min_level_samples}); using the largest scores, which do not guarantee "
            "the requested coverage",
            RuntimeWarning,
            stacklevel=2,
        )
    global_lo = _q_offset(s_lo)
    global_hi = _q_offset(s_hi)

    bin_idx = np.digitize(cond, edges, right=False)
    n_bins = len(edges) + 1
    lower_offsets: list[float] = []
    upper_offsets: list[float] = []
    bin_counts: list[int] = []
    for b in range(n_bins):
        mask = bin_idx == b
        cnt = int(np.sum(mask))
        bin_counts.append(cnt)
        if cnt >= max(min_bin_samples, min_level_samples):
            lower_offsets.append(_q_offset(s_lo[mask]))
            upper_offsets.append(_q_offset(s_hi[mask]))
        else:
            lower_offsets.append(global_lo)
            upper_offsets.append(global_hi)

    return {
        "featureIndex": int(feature_index),
        "binEdges": edges,
        "lowerOffsetsCm": lower_offsets,
        "upperOffsetsCm": upper_offsets,
        "binCounts": bin_counts,
        "alpha": float(alpha),
    }


def apply_mondrian_conformal(
    q_preds: np.ndarray,
    conditioning_values: np.ndarray,
    mondrian: dict[str, Any],
) -> np.ndarray:
    """Apply regime-specific asymmetric Mondrian conformal offsets while preserving monotonicity."""
    q = np.asarray(q_preds, dtype=np.float64)
    cond = np.asarray(conditioning_values, dtype=np.float64)
    if q.ndim != 2 or q.shape[1] != 3:
        raise ValueError(f"q_preds must have shape (N, 3), got {q.shape}")
    if cond.ndim != 1:
        raise ValueError("conditioning_values must be a 1D array")
    if len(q) != len(cond):
        raise ValueError("q_preds and conditioning_values must have equal length")

    edges = [float(e) for e in mondrian["binEdges"]]
    if not all(math.isfinite(e) for e in edges) or edges != sorted(edges):
        raise ValueError("mondrian binEdges must be finite and sorted")
    lo_offs = np.asarray(mondrian["lowerOffsetsCm"], dtype=np.float64)
    hi_offs = np.asarray(mondrian["upperOffsetsCm"], dtype=np.float64)
    if lo_offs.ndim != 1 or hi_offs.ndim != 1:
        raise ValueError("mondrian lowerOffsetsCm and upperOffsetsCm must be 1D arrays")
    if len(lo_offs) == 0 or len(lo_offs) != len(hi_offs) or len(lo_offs) != len(edges) + 1:
        raise ValueError("mondrian offset lengths must equal len(binEdges) + 1")
    if not (np.all(np.isfinite(lo_offs)) and np.all(np.isfinite(hi_offs))):
        raise ValueError("mondrian offsets must contain only finite values")
    if not (np.all(np.isfinite(q)) and np.all(np.isfinite(cond))):
        raise ValueError("q_preds and conditioning_values must contain only finite values")

    if len(q) == 0:
        return np.empty((0, 3), dtype=np.float64)

    bin_idx = np.clip(np.digitize(cond, edges, right=False), 0, len(lo_offs) - 1)
    p50 = np.maximum(0.0, q[:, 1])
    p10 = np.minimum(p50, np.maximum(0.0, q[:, 0] - lo_offs[bin_idx]))
    p90 = np.maximum(p50, q[:, 2] + hi_offs[bin_idx])
    return np.column_stack([p10, p50, p90])


def evaluate_exported_mlp(
    x_matrix: np.ndarray,
    mlp_dict: dict[str, Any],
    *,
    apply_conformal: bool = True,
) -> np.ndarray:
    """Run vectorized forward pass of exported Quantile MLP matching edge-ml.ts.

    The exported dict is validated before use (feature count, layer shapes, three output
    heads, finite inputs) so a truncated or mismatched artifact raises a clear ``ValueError``
    instead of a numpy broadcasting error or silently NaN quantiles.
    """
    if not isinstance(mlp_dict, Mapping):
        raise ValueError("mlp_dict must be a mapping with inputMean/inputStd/layers")
    missing = [k for k in ("inputMean", "inputStd", "layers") if k not in mlp_dict]
    if missing:
        raise ValueError(f"mlp_dict is missing required keys: {missing}")

    x_arr = np.asarray(x_matrix, dtype=np.float64)
    mean_x = np.asarray(mlp_dict["inputMean"], dtype=np.float64)
    raw_std = np.asarray(mlp_dict["inputStd"], dtype=np.float64)
    if mean_x.ndim != 1 or raw_std.shape != mean_x.shape or mean_x.size == 0:
        raise ValueError("mlp_dict inputMean and inputStd must be equal-length 1D arrays")
    if not (np.all(np.isfinite(mean_x)) and np.all(np.isfinite(raw_std))):
        raise ValueError("mlp_dict inputMean and inputStd must contain only finite values")
    if x_arr.ndim != 2 or x_arr.shape[1] != mean_x.shape[0]:
        raise ValueError(
            f"x_matrix must have shape (N, {mean_x.shape[0]}) to match the exported MLP, "
            f"got {x_arr.shape}"
        )
    if not np.all(np.isfinite(x_arr)):
        raise ValueError("x_matrix must contain only finite values")
    layers = mlp_dict["layers"]
    if not isinstance(layers, Sequence) or len(layers) == 0:
        raise ValueError("mlp_dict layers must be a non-empty list")

    std_x = np.maximum(1e-6, raw_std)
    h = (x_arr - mean_x) / std_x

    for idx, layer in enumerate(layers):
        if not isinstance(layer, Mapping) or "weight" not in layer or "bias" not in layer:
            raise ValueError(f"mlp_dict layer {idx} must be a mapping with 'weight' and 'bias'")
        w = np.asarray(layer["weight"], dtype=np.float64)
        b = np.asarray(layer["bias"], dtype=np.float64)
        if w.ndim != 2 or b.ndim != 1 or w.shape != (b.shape[0], h.shape[1]):
            raise ValueError(
                f"mlp_dict layer {idx} has weight shape {w.shape} and bias shape {b.shape}; "
                f"expected weight (out, {h.shape[1]}) and bias (out,)"
            )
        if not (np.all(np.isfinite(w)) and np.all(np.isfinite(b))):
            raise ValueError(f"mlp_dict layer {idx} contains non-finite weights")
        h = h @ w.T + b
        if idx < len(layers) - 1:
            ln_w = _layernorm_param(layer, "lnWeight", b.shape[0], idx)
            ln_b = _layernorm_param(layer, "lnBias", b.shape[0], idx)
            h = _gelu_np(_layernorm_np(h, ln_w, ln_b))

    if h.shape[1] != 3:
        raise ValueError(f"mlp_dict final layer must emit 3 quantile heads, got {h.shape[1]}")

    q10 = _softplus_np(h[:, 0])
    q50 = q10 + _softplus_np(h[:, 1])
    q90 = q50 + _softplus_np(h[:, 2])
    raw_q = np.column_stack([q10, q50, q90])

    if apply_conformal and "mondrianConformal" in mlp_dict and mlp_dict["mondrianConformal"]:
        mondrian = mlp_dict["mondrianConformal"]
        feat_idx = int(mondrian.get("featureIndex", 2))
        if not 0 <= feat_idx < x_arr.shape[1]:
            raise ValueError(
                f"mondrianConformal featureIndex {feat_idx} is out of range for "
                f"{x_arr.shape[1]} input features"
            )
        return apply_mondrian_conformal(raw_q, x_arr[:, feat_idx], mondrian)

    offset = float(mlp_dict.get("conformalOffsetCm", 0.0)) if apply_conformal else 0.0
    if offset != 0.0:
        out = np.empty((len(q10), 3), dtype=np.float64)
        for i in range(len(q10)):
            out[i] = apply_conformal_quantile_calibration(q10[i], q50[i], q90[i], offset)
        return out
    return raw_q


def per_sample_crps_quantiles(
    y_true: np.ndarray,
    p10: np.ndarray,
    p50: np.ndarray,
    p90: np.ndarray,
) -> np.ndarray:
    """Vectorized per-row pinball-loss CRPS over {0.1, 0.5, 0.9}."""
    t = np.asarray(y_true, dtype=np.float64)
    losses = []
    for q, pred in ((0.1, p10), (0.5, p50), (0.9, p90)):
        err = t - np.asarray(pred, dtype=np.float64)
        losses.append(2.0 * np.maximum(q * err, (q - 1.0) * err))
    return np.mean(losses, axis=0)


def per_sample_exceedance_probs(
    p10: np.ndarray,
    p50: np.ndarray,
    p90: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Compute 6-inch and 12-inch exceedance probabilities matching JointQuantile."""
    n = len(p50)
    p6 = np.empty(n, dtype=np.float64)
    p12 = np.empty(n, dtype=np.float64)
    for i in range(n):
        p6[i] = _exceedance_prob(float(p10[i]), float(p50[i]), float(p90[i]), THRESHOLD_6IN_CM)
        p12[i] = _exceedance_prob(float(p10[i]), float(p50[i]), float(p90[i]), THRESHOLD_12IN_CM)
    return p6, p12


def compute_skill_summary(
    y_true: np.ndarray,
    q_preds: np.ndarray,
) -> dict[str, float]:
    """Compute standard Cirque probabilistic skill metrics from (N, 3) quantile predictions."""
    t = np.asarray(y_true, dtype=np.float64)
    q_raw = np.asarray(q_preds, dtype=np.float64)
    if t.ndim != 1 or q_raw.ndim != 2 or q_raw.shape[1] != 3:
        raise ValueError("y_true must be 1D and q_preds must have shape (N, 3)")
    if len(t) == 0:
        raise ValueError("Cannot compute skill summary on empty arrays")
    if len(t) != len(q_raw):
        raise ValueError("y_true and q_preds must have equal length")
    if not (np.all(np.isfinite(t)) and np.all(np.isfinite(q_raw))):
        raise ValueError("y_true and q_preds must contain only finite values")

    q = np.sort(np.maximum(0.0, q_raw), axis=1)
    p10, p50, p90 = q[:, 0], q[:, 1], q[:, 2]
    p6, p12 = per_sample_exceedance_probs(p10, p50, p90)
    cov = float(np.mean((t >= p10 - 1e-9) & (t <= p90 + 1e-9)))
    return {
        "n": int(len(t)),
        "crps_cm": crps_quantiles(t, p10, p50, p90),
        "mae_cm": mae(t, p50),
        "rmse_cm": rmse(t, p50),
        "bias_cm": bias_error(t, p50),
        "brier_6in": brier_score_threshold(t, p6, THRESHOLD_6IN_CM),
        "brier_12in": brier_score_threshold(t, p12, THRESHOLD_12IN_CM),
        "coverage_80pct": round(cov, 4),
    }


def diebold_mariano_clustered(
    loss_a: Sequence[float] | np.ndarray,
    loss_b: Sequence[float] | np.ndarray,
    dates: Sequence[Any] | np.ndarray,
) -> dict[str, float | int]:
    """Harvey-Leybourne-Newbold Diebold-Mariano test clustered by storm date.

    Aggregates loss differences per storm date before computing Newey-West HAC
    variance so spatial correlation across co-occurring stations does not inflate N.
    Negative ``mean_diff`` and negative ``dm_stat`` indicate model A beats model B.
    """
    la = np.asarray(loss_a, dtype=np.float64)
    lb = np.asarray(loss_b, dtype=np.float64)
    dt = np.asarray(dates)
    if la.ndim != 1 or lb.ndim != 1 or dt.ndim != 1:
        raise ValueError("loss_a, loss_b, and dates must be 1D arrays")
    if len(la) != len(lb) or len(la) != len(dt):
        raise ValueError("loss_a, loss_b, and dates must have equal length")
    if len(la) == 0:
        raise ValueError("Cannot compute Diebold-Mariano test on empty arrays")
    if not (np.all(np.isfinite(la)) and np.all(np.isfinite(lb))):
        raise ValueError("loss_a and loss_b must contain only finite values")

    diff = la - lb
    unique_dates, inverse = np.unique(dt, return_inverse=True)
    daily_diff = np.bincount(inverse, weights=diff) / np.bincount(inverse)
    t_days = len(daily_diff)
    mean_diff = float(np.mean(daily_diff))

    if t_days < 3:
        return {
            "dm_stat": 0.0,
            "p_value": 1.0,
            "mean_diff": round(mean_diff, 5),
            "n_days": int(t_days),
        }

    centered = daily_diff - mean_diff
    gamma0 = float(np.dot(centered, centered) / t_days)
    max_lag = max(1, int(math.floor(t_days ** (1.0 / 3.0)))) if t_days >= 8 else 0
    lrv = gamma0
    for lag in range(1, max_lag + 1):
        weight = 1.0 - lag / (max_lag + 1.0)
        gamma_k = float(np.dot(centered[lag:], centered[:-lag]) / t_days)
        lrv += 2.0 * weight * gamma_k

    # Guard against near-zero or negative finite-sample HAC variance.
    lrv = max(lrv, 1e-12) if np.any(np.abs(centered) > 1e-12) else 0.0
    if lrv == 0.0 or abs(mean_diff) < 1e-12:
        return {
            "dm_stat": 0.0,
            "p_value": 1.0,
            "mean_diff": round(mean_diff, 5),
            "n_days": int(t_days),
        }

    dm_raw = mean_diff / math.sqrt(lrv / t_days)
    hln_factor = math.sqrt((t_days - 1.0) / t_days)
    dm_hln = dm_raw * hln_factor
    p_val = float(2.0 * student_t.sf(abs(dm_hln), df=t_days - 1))
    return {
        "dm_stat": round(float(dm_hln), 4),
        "p_value": float(p_val),
        "mean_diff": round(mean_diff, 5),
        "n_days": int(t_days),
    }


def block_bootstrap_ci(
    y_true: np.ndarray,
    q_preds: np.ndarray,
    dates: Sequence[Any] | np.ndarray,
    *,
    n_boot: int = 1000,
    seed: int = 42,
) -> dict[str, dict[str, float]]:
    """Date-clustered block bootstrap 95% confidence intervals for CRPS, MAE, Coverage, Brier."""
    if n_boot < 1:
        raise ValueError(f"n_boot must be >= 1, got {n_boot}")
    t = np.asarray(y_true, dtype=np.float64)
    q_raw = np.asarray(q_preds, dtype=np.float64)
    dt = np.asarray(dates)
    if t.ndim != 1 or q_raw.ndim != 2 or q_raw.shape[1] != 3 or dt.ndim != 1:
        raise ValueError("y_true and dates must be 1D and q_preds must have shape (N, 3)")
    if len(t) == 0:
        raise ValueError("Cannot compute block bootstrap CI on empty arrays")
    if len(t) != len(q_raw) or len(t) != len(dt):
        raise ValueError("y_true, q_preds, and dates must have equal length")
    if not (np.all(np.isfinite(t)) and np.all(np.isfinite(q_raw))):
        raise ValueError("y_true and q_preds must contain only finite values")

    q = np.sort(np.maximum(0.0, q_raw), axis=1)
    p10, p50, p90 = q[:, 0], q[:, 1], q[:, 2]
    p6, p12 = per_sample_exceedance_probs(p10, p50, p90)

    crps_vec = per_sample_crps_quantiles(t, p10, p50, p90)
    ae_vec = np.abs(p50 - t)
    cov_vec = ((t >= p10 - 1e-9) & (t <= p90 + 1e-9)).astype(np.float64)
    b6_vec = (p6 - (t >= THRESHOLD_6IN_CM).astype(np.float64)) ** 2
    b12_vec = (p12 - (t >= THRESHOLD_12IN_CM).astype(np.float64)) ** 2

    unique_dates, inverse = np.unique(dt, return_inverse=True)
    n_days = len(unique_dates)
    counts = np.bincount(inverse).astype(np.float64)

    sums = np.column_stack(
        [
            np.bincount(inverse, weights=crps_vec),
            np.bincount(inverse, weights=ae_vec),
            np.bincount(inverse, weights=cov_vec),
            np.bincount(inverse, weights=b6_vec),
            np.bincount(inverse, weights=b12_vec),
        ]
    )

    rng = np.random.default_rng(seed)
    boot_stats = np.empty((n_boot, 5), dtype=np.float64)
    for b in range(n_boot):
        idx = rng.integers(0, n_days, size=n_days)
        total_w = float(np.sum(counts[idx]))
        boot_stats[b] = np.sum(sums[idx], axis=0) / max(1.0, total_w)

    point_vals = np.sum(sums, axis=0) / max(1.0, float(np.sum(counts)))
    names = ("crps_cm", "mae_cm", "coverage_80pct", "brier_6in", "brier_12in")
    out: dict[str, dict[str, float]] = {}
    for j, name in enumerate(names):
        lo, hi = np.percentile(boot_stats[:, j], [2.5, 97.5])
        out[name] = {
            "point": round(float(point_vals[j]), 4),
            "ci_low": round(float(lo), 4),
            "ci_high": round(float(hi), 4),
        }
    return out


def _censored_normal_crps_mean(y: np.ndarray, mu: np.ndarray, sigma: np.ndarray) -> float:
    """Closed-form CRPS for Gaussian N(mu, sigma^2) left-censored at 0."""
    s = np.maximum(1e-3, sigma)
    z_y = (y - mu) / s
    z_0 = -mu / s
    phi_0 = norm.cdf(z_0)
    # Standard Gneiting-Thorarinsdottir left-censored at 0 CRPS:
    val = s * (
        z_y * (2.0 * norm.cdf(z_y) - 1.0)
        - z_0 * (phi_0**2)
        + 2.0 * norm.pdf(z_y)
        - 2.0 * phi_0 * norm.pdf(z_0)
        - (1.0 - norm.cdf(math.sqrt(2.0) * z_0)) / math.sqrt(math.pi)
    )
    return float(np.mean(np.maximum(0.0, val)))


def fit_predict_emos(
    df_train: Any,
    df_eval: Any,
) -> np.ndarray:
    """Fit Heteroscedastic Censored Normal EMOS (NGR) minimizing CRPS and predict (N, 3)."""

    def _design(df: Any) -> tuple[np.ndarray, np.ndarray]:
        swe = np.maximum(0.0, np.asarray(df["nwp_p50_swe_mm"], dtype=np.float64))
        t700 = np.asarray(df["temp_700mb_c"], dtype=np.float64)
        elev = np.asarray(df["elevation_anomaly_m"], dtype=np.float64) / 500.0
        spread = np.maximum(0.0, np.asarray(df["nwp_model_spread_mm"], dtype=np.float64))
        n_rows = len(swe)
        x_loc = np.column_stack([np.ones(n_rows), swe, t700, elev])
        x_scale = np.column_stack([np.ones(n_rows), np.log1p(swe), spread])
        return x_loc, x_scale

    x_loc_tr, x_sc_tr = _design(df_train)
    raw_y_tr = np.asarray(df_train["obs_snow_cm"], dtype=np.float64)
    if len(raw_y_tr) == 0:
        raise ValueError("fit_predict_emos requires a non-empty training frame")
    if not all(np.all(np.isfinite(a)) for a in (x_loc_tr, x_sc_tr, raw_y_tr)):
        raise ValueError("fit_predict_emos training inputs must contain only finite values")
    y_tr = np.maximum(0.0, raw_y_tr)

    def _obj(theta: np.ndarray) -> float:
        beta = theta[:4]
        gamma = theta[4:]
        mu = x_loc_tr @ beta
        log_sig = np.clip(x_sc_tr @ gamma, -2.0, 4.0)
        sigma = np.exp(log_sig)
        return _censored_normal_crps_mean(y_tr, mu, sigma)

    init = np.array([2.0, 0.85, -0.1, 0.5, 1.0, 0.35, 0.05], dtype=np.float64)
    bounds = [
        (-20.0, 30.0),
        (0.0, 4.0),
        (-2.0, 2.0),
        (-5.0, 5.0),
        (-2.0, 4.0),
        (-2.0, 3.0),
        (-1.0, 2.0),
    ]
    res = minimize(_obj, init, method="L-BFGS-B", bounds=bounds, options={"maxiter": 250})
    theta = res.x
    if not (np.all(np.isfinite(theta)) and math.isfinite(float(res.fun))):
        raise ValueError(f"fit_predict_emos optimisation did not converge: {res.message!r}")

    x_loc_ev, x_sc_ev = _design(df_eval)
    if not (np.all(np.isfinite(x_loc_ev)) and np.all(np.isfinite(x_sc_ev))):
        raise ValueError("fit_predict_emos evaluation inputs must contain only finite values")
    mu_ev = x_loc_ev @ theta[:4]
    sigma_ev = np.exp(np.clip(x_sc_ev @ theta[4:], -2.0, 4.0))
    z_vals = (norm.ppf(0.10), 0.0, norm.ppf(0.90))
    q_preds = np.column_stack([np.maximum(0.0, mu_ev + z * sigma_ev) for z in z_vals])
    return np.sort(q_preds, axis=1)


def fit_predict_lqr(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_eval: np.ndarray,
    *,
    max_train_rows: int = 25000,
    seed: int = 42,
) -> np.ndarray:
    """Fit Linear Quantile Regression baselines for {0.10, 0.50, 0.90}."""
    x_train = np.asarray(x_train, dtype=np.float64)
    y_train = np.asarray(y_train, dtype=np.float64)
    x_eval = np.asarray(x_eval, dtype=np.float64)
    if x_train.ndim != 2 or x_eval.ndim != 2 or y_train.ndim != 1:
        raise ValueError("fit_predict_lqr expects 2D feature matrices and a 1D target")
    if len(x_train) == 0 or len(x_train) != len(y_train):
        raise ValueError("fit_predict_lqr requires non-empty, equal-length x_train and y_train")
    if x_train.shape[1] != x_eval.shape[1]:
        raise ValueError("fit_predict_lqr x_train and x_eval must have the same feature count")
    if not all(np.all(np.isfinite(a)) for a in (x_train, y_train, x_eval)):
        raise ValueError("fit_predict_lqr inputs must contain only finite values")
    if max_train_rows < 1:
        raise ValueError(f"max_train_rows must be >= 1, got {max_train_rows}")

    scaler = StandardScaler()
    x_tr_s = scaler.fit_transform(x_train)
    x_ev_s = scaler.transform(x_eval)

    if len(x_tr_s) > max_train_rows:
        rng = np.random.default_rng(seed)
        idx = rng.choice(len(x_tr_s), size=max_train_rows, replace=False)
        x_fit, y_fit = x_tr_s[idx], y_train[idx]
    else:
        x_fit, y_fit = x_tr_s, y_train

    cols = []
    for q in (0.10, 0.50, 0.90):
        qr = QuantileRegressor(quantile=q, alpha=1e-3, solver="highs")
        qr.fit(x_fit, y_fit)
        cols.append(np.maximum(0.0, qr.predict(x_ev_s)))
    return np.sort(np.column_stack(cols), axis=1)


def fit_predict_ablation_lgbm(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_val: np.ndarray,
    y_val: np.ndarray,
    x_test: np.ndarray,
    *,
    seed: int = 42,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Train LightGBM quantile triplet on fixed split + split-conformal calibration."""
    va_cols = []
    te_cols = []
    for q in (0.10, 0.50, 0.90):
        model = LGBMRegressor(
            objective="quantile",
            alpha=q,
            n_estimators=140,
            max_depth=5,
            num_leaves=24,
            learning_rate=0.05,
            subsample=0.85,
            colsample_bytree=0.85,
            random_state=seed,
            verbose=-1,
        )
        model.fit(x_train, y_train)
        va_cols.append(np.maximum(0.0, model.predict(x_val)))
        te_cols.append(np.maximum(0.0, model.predict(x_test)))

    va_q = np.sort(np.column_stack(va_cols), axis=1)
    te_q_uncal = np.sort(np.column_stack(te_cols), axis=1)
    q_hat = fit_conformal_quantile_offset(y_val, va_q[:, 0], va_q[:, 2], target_coverage=0.80)

    te_q_cal = np.empty_like(te_q_uncal)
    for i in range(len(te_q_uncal)):
        te_q_cal[i] = apply_conformal_quantile_calibration(
            te_q_uncal[i, 0], te_q_uncal[i, 1], te_q_uncal[i, 2], q_hat
        )
    return te_q_uncal, te_q_cal, float(q_hat)


def evaluate_swe_and_qc(
    obs_swe_mm: np.ndarray,
    nwp_p10_swe_mm: np.ndarray,
    nwp_p50_swe_mm: np.ndarray,
    nwp_p90_swe_mm: np.ndarray,
    obs_snow_cm: np.ndarray,
    obs_slr: np.ndarray,
    pred_snow_p50_cm: np.ndarray,
) -> dict[str, Any]:
    """Separate SWE (WTEQ) verification from ultrasonic snow-depth (SNWD) and SLR QC."""
    raw_arrays = (
        np.asarray(obs_swe_mm, dtype=np.float64),
        np.asarray(nwp_p10_swe_mm, dtype=np.float64),
        np.asarray(nwp_p50_swe_mm, dtype=np.float64),
        np.asarray(nwp_p90_swe_mm, dtype=np.float64),
        np.asarray(obs_snow_cm, dtype=np.float64),
        np.asarray(obs_slr, dtype=np.float64),
        np.asarray(pred_snow_p50_cm, dtype=np.float64),
    )
    if any(arr.ndim != 1 for arr in raw_arrays):
        raise ValueError("All inputs to evaluate_swe_and_qc must be 1D arrays")
    n = len(raw_arrays[0])
    if n == 0:
        raise ValueError("evaluate_swe_and_qc inputs must be non-empty")
    if any(len(arr) != n for arr in raw_arrays):
        raise ValueError("All inputs to evaluate_swe_and_qc must have equal length")
    if not all(np.all(np.isfinite(arr)) for arr in raw_arrays):
        raise ValueError("All inputs to evaluate_swe_and_qc must contain only finite values")

    swe_obs = np.maximum(0.0, raw_arrays[0])
    swe_p10 = np.maximum(0.0, raw_arrays[1])
    swe_p50 = np.maximum(0.0, raw_arrays[2])
    swe_p90 = np.maximum(0.0, raw_arrays[3])
    snow_obs = np.maximum(0.0, raw_arrays[4])
    slr = raw_arrays[5]
    snow_pred = np.maximum(0.0, raw_arrays[6])

    swe_cov = float(np.mean((swe_obs >= swe_p10 - 1e-9) & (swe_obs <= swe_p90 + 1e-9)))
    slr_quantiles = np.percentile(slr, [10, 25, 50, 75, 90])

    # Decompose raw HRRR snow error into SWE vs SLR effects on holdout storms.
    implied_slr_pred = np.full_like(swe_p50, fill_value=float(slr_quantiles[2]), dtype=np.float64)
    np.divide(snow_pred * 10.0, swe_p50, out=implied_slr_pred, where=swe_p50 > 0.5)
    return {
        "qc_bounds": dict(SNOTEL_QC_BOUNDS),
        "swe_verification": {
            "n_storms": int(len(swe_obs)),
            "nwp_swe_crps_mm": crps_quantiles(swe_obs, swe_p10, swe_p50, swe_p90),
            "nwp_swe_mae_mm": mae(swe_obs, swe_p50),
            "nwp_swe_rmse_mm": rmse(swe_obs, swe_p50),
            "nwp_swe_bias_mm": bias_error(swe_obs, swe_p50),
            "nwp_swe_coverage_80pct": round(swe_cov, 4),
            "obs_swe_mean_mm": round(float(np.mean(swe_obs)), 3),
        },
        "depth_and_slr_verification": {
            "obs_snow_mean_cm": round(float(np.mean(snow_obs)), 3),
            "edge_snow_mae_cm": mae(snow_obs, snow_pred),
            "edge_snow_bias_cm": bias_error(snow_obs, snow_pred),
            "obs_slr_p10": round(float(slr_quantiles[0]), 2),
            "obs_slr_p25": round(float(slr_quantiles[1]), 2),
            "obs_slr_p50": round(float(slr_quantiles[2]), 2),
            "obs_slr_p75": round(float(slr_quantiles[3]), 2),
            "obs_slr_p90": round(float(slr_quantiles[4]), 2),
            "edge_implied_slr_p50": round(float(np.median(implied_slr_pred)), 2),
        },
    }
