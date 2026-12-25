"""Learned precipitation bias correction, multi-model skill blending, and uncertainty."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from scipy.optimize import minimize
from scipy.stats import norm
from sklearn.linear_model import HuberRegressor

# Precipitation below this is a missing-data sentinel (-99.9, -999, -9999 ...), not a dry
# forecast. Values in (-1, 0] are de-accumulation noise and are clamped to 0 mm as before.
MISSING_PRECIP_BELOW_MM = -1.0


def _drop_precip_sentinels(values: Any) -> np.ndarray:
    """Return a float64 copy with non-finite and sentinel-negative precipitation set to NaN."""
    arr = np.array(values, dtype=np.float64)
    arr[~np.isfinite(arr) | (arr < MISSING_PRECIP_BELOW_MM)] = np.nan
    return arr


def _finite_field(value: Any, name: str, *, minimum: float | None = None) -> float:
    """Parse a serialized bias-blend number, rejecting NaN/inf/bool/non-numeric values."""
    if isinstance(value, bool):
        raise ValueError(f"biasBlend {name} must be a finite number, got {value!r}")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"biasBlend {name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(parsed):
        raise ValueError(f"biasBlend {name} must be finite, got {value!r}")
    if minimum is not None and parsed < minimum:
        raise ValueError(f"biasBlend {name} must be >= {minimum}, got {value!r}")
    return parsed


def _mapping_field(data: Mapping[str, Any], key: str) -> Mapping[str, Any]:
    raw = data.get(key)
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ValueError(f"biasBlend '{key}' must be a mapping, got {type(raw).__name__}")
    return raw


@dataclass(frozen=True, slots=True)
class ModelBiasParams:
    model_id: str
    scale: float
    offset_mm: float
    base_weight: float
    rmse_mm: float


@dataclass
class BiasBlendConfig:
    """Learned bias correction & quantile calibration weights (JSON-serializable)."""

    models: dict[str, ModelBiasParams] = field(default_factory=dict)
    quantile_z10: float = -1.2816
    quantile_z90: float = 1.2816
    spread_scale: float = 1.05
    min_rel_uncertainty: float = 0.22
    horizon_weights: dict[str, dict[str, float]] = field(default_factory=dict)
    snow_calibration_scale: float = 1.0
    snow_calibration_offset: float = 0.0
    slr_rel_uncertainty: float = 0.12

    def to_dict(self) -> dict[str, Any]:
        return {
            "quantileZ10": self.quantile_z10,
            "quantileZ90": self.quantile_z90,
            "spreadScale": self.spread_scale,
            "minRelUncertainty": self.min_rel_uncertainty,
            "models": {
                mid: {
                    "modelId": p.model_id,
                    "scale": round(p.scale, 5),
                    "offsetMm": round(p.offset_mm, 5),
                    "baseWeight": round(p.base_weight, 5),
                    "rmseMm": round(p.rmse_mm, 5),
                }
                for mid, p in self.models.items()
            },
            "horizonWeights": {
                bucket: {mid: round(float(w), 5) for mid, w in weights.items()}
                for bucket, weights in self.horizon_weights.items()
            },
            "snowCalibration": {
                "scale": round(float(self.snow_calibration_scale), 5),
                "offsetCm": round(float(self.snow_calibration_offset), 5),
                "slrRelUncertainty": round(float(self.slr_rel_uncertainty), 5),
            },
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> BiasBlendConfig:
        """Load a serialized config, raising ValueError on malformed or non-finite fields.

        Missing keys keep their legacy defaults so v1 payloads (no ``horizonWeights`` /
        ``snowCalibration``) still load.
        """
        if not isinstance(data, Mapping):
            raise ValueError("BiasBlendConfig payload must be a mapping")
        models: dict[str, ModelBiasParams] = {}
        for mid, m in _mapping_field(data, "models").items():
            if not isinstance(m, Mapping):
                raise ValueError(f"biasBlend models[{mid!r}] must be a mapping")
            label = f"models[{mid!r}]"
            models[str(mid)] = ModelBiasParams(
                model_id=str(m.get("modelId", mid)),
                scale=_finite_field(m.get("scale", 1.0), f"{label}.scale", minimum=0.0),
                offset_mm=_finite_field(m.get("offsetMm", 0.0), f"{label}.offsetMm"),
                base_weight=_finite_field(
                    m.get("baseWeight", 0.15), f"{label}.baseWeight", minimum=0.0
                ),
                rmse_mm=_finite_field(m.get("rmseMm", 2.5), f"{label}.rmseMm", minimum=0.0),
            )
        horizon_weights: dict[str, dict[str, float]] = {}
        for bucket, weights in _mapping_field(data, "horizonWeights").items():
            if not isinstance(weights, Mapping):
                raise ValueError(f"biasBlend horizonWeights[{bucket!r}] must be a mapping")
            horizon_weights[str(bucket)] = {
                str(mid): _finite_field(w, f"horizonWeights[{bucket!r}][{mid!r}]", minimum=0.0)
                for mid, w in weights.items()
            }
        snow_cal = _mapping_field(data, "snowCalibration")
        quantile_z10 = _finite_field(data.get("quantileZ10", -1.2816), "quantileZ10")
        quantile_z90 = _finite_field(data.get("quantileZ90", 1.2816), "quantileZ90")
        if quantile_z10 > quantile_z90:
            raise ValueError(
                f"biasBlend quantileZ10 ({quantile_z10}) must be <= quantileZ90 ({quantile_z90})"
            )
        # p10 = p50 + z10 * sigma and p90 = p50 + z90 * sigma only bracket the median when the
        # z-scores straddle zero.
        if quantile_z10 > 0.0:
            raise ValueError(f"biasBlend quantileZ10 ({quantile_z10}) must be <= 0")
        if quantile_z90 < 0.0:
            raise ValueError(f"biasBlend quantileZ90 ({quantile_z90}) must be >= 0")
        return cls(
            models=models,
            quantile_z10=quantile_z10,
            quantile_z90=quantile_z90,
            spread_scale=_finite_field(data.get("spreadScale", 1.05), "spreadScale", minimum=0.0),
            min_rel_uncertainty=_finite_field(
                data.get("minRelUncertainty", 0.22), "minRelUncertainty", minimum=0.0
            ),
            horizon_weights=horizon_weights,
            snow_calibration_scale=_finite_field(
                snow_cal.get("scale", 1.0), "snowCalibration.scale", minimum=0.0
            ),
            snow_calibration_offset=_finite_field(
                snow_cal.get("offsetCm", 0.0), "snowCalibration.offsetCm"
            ),
            slr_rel_uncertainty=_finite_field(
                snow_cal.get("slrRelUncertainty", 0.12),
                "snowCalibration.slrRelUncertainty",
                minimum=0.0,
            ),
        )


def default_bias_blend_config() -> BiasBlendConfig:
    """Prior mountain NWP bias & skill parameters when trained weights are absent."""
    return BiasBlendConfig(
        models={
            "ecmwf_ifs": ModelBiasParams(
                "ecmwf_ifs", scale=1.06, offset_mm=0.0, base_weight=0.30, rmse_mm=2.1
            ),
            "noaa_hrrr": ModelBiasParams(
                "noaa_hrrr", scale=1.02, offset_mm=0.0, base_weight=0.28, rmse_mm=2.0
            ),
            "noaa_nbm": ModelBiasParams(
                "noaa_nbm", scale=1.03, offset_mm=0.0, base_weight=0.20, rmse_mm=2.2
            ),
            "ecmwf_aifs": ModelBiasParams(
                "ecmwf_aifs", scale=1.07, offset_mm=0.0, base_weight=0.10, rmse_mm=2.5
            ),
            "noaa_gfs": ModelBiasParams(
                "noaa_gfs", scale=1.12, offset_mm=0.0, base_weight=0.08, rmse_mm=2.9
            ),
            "dwd_icon": ModelBiasParams(
                "dwd_icon", scale=1.05, offset_mm=0.0, base_weight=0.04, rmse_mm=2.6
            ),
        }
    )


def _horizon_bucket(horizon_hours: float) -> str:
    if horizon_hours <= 24.0:
        return "short"
    if horizon_hours <= 48.0:
        return "mid"
    return "extended"


def _solve_constrained_stacking(
    corr_matrix: np.ndarray,
    y_true: np.ndarray,
    prior_weights: np.ndarray,
    l2_reg: float = 2.0,
) -> np.ndarray:
    """Fit non-negative Ridge-regularized simplex weights toward inverse-RMSE priors."""
    n_models = corr_matrix.shape[1]
    if n_models == 0:
        return np.empty(0, dtype=np.float64)
    if n_models == 1:
        return np.array([1.0], dtype=np.float64)

    y_var = max(1.0, float(np.var(y_true)))

    def _loss(w: np.ndarray) -> float:
        resid = corr_matrix @ w - y_true
        return float(np.mean(resid**2) / y_var + l2_reg * np.sum((w - prior_weights) ** 2))

    res = minimize(
        _loss,
        x0=prior_weights.copy(),
        method="SLSQP",
        bounds=[(0.0, 1.0)] * n_models,
        constraints=[{"type": "eq", "fun": lambda w: float(np.sum(w) - 1.0)}],
    )
    if not res.success or not np.all(np.isfinite(res.x)):
        return prior_weights.copy()
    weights = np.maximum(0.0, res.x)
    total = float(np.sum(weights))
    return weights / total if total > 1e-9 else prior_weights.copy()


def fit_bias_blend_config(
    model_precips: dict[str, np.ndarray],
    observed_precip_mm: np.ndarray,
    horizons: np.ndarray | None = None,
    l2_reg: float = 1.0,
) -> BiasBlendConfig:
    """Learn per-model bias correction and Ridge-regularized stacking weights (global + horizon)."""
    model_ids = sorted(model_precips.keys())
    params: dict[str, ModelBiasParams] = {}
    inv_var: dict[str, float] = {}
    corrected_by_model: dict[str, np.ndarray] = {}

    obs_raw = _drop_precip_sentinels(observed_precip_mm)
    if obs_raw.ndim != 1:
        raise ValueError("observed_precip_mm must be a 1D array")
    if not model_ids:
        raise ValueError("fit_bias_blend_config needs at least one model precipitation series")
    # Sentinel-negative forecasts/observations are missing values; clamping them to 0 mm would
    # teach the bias model that the NWP (or the gauge) reported a dry day.
    model_precips = {mid: _drop_precip_sentinels(model_precips[mid]) for mid in model_ids}
    for mid in model_ids:
        pred_shape = np.asarray(model_precips[mid], dtype=np.float64).shape
        if pred_shape != obs_raw.shape:
            raise ValueError(
                f"model_precips[{mid!r}] has shape {pred_shape} but observed_precip_mm has "
                f"shape {obs_raw.shape}"
            )
    if horizons is not None and np.asarray(horizons).shape != obs_raw.shape:
        raise ValueError(
            f"horizons has shape {np.asarray(horizons).shape} but observed_precip_mm has "
            f"shape {obs_raw.shape}"
        )
    if not np.any(np.isfinite(obs_raw)):
        raise ValueError("observed_precip_mm has no finite values to fit bias correction against")
    obs_clean = np.where(np.isfinite(obs_raw), np.maximum(0.0, obs_raw), np.nan)
    if model_ids:
        finite_matrix = np.column_stack(
            [np.isfinite(np.asarray(model_precips[mid], dtype=np.float64)) for mid in model_ids]
        )
        row_has_model = np.any(finite_matrix, axis=1)
    else:
        row_has_model = np.zeros(len(obs_clean), dtype=bool)
    valid_mask = np.isfinite(obs_clean) & row_has_model

    for mid in model_ids:
        pred = np.asarray(model_precips[mid], dtype=np.float64)
        pred_finite = np.isfinite(pred)
        mask = pred_finite & np.isfinite(obs_clean)
        x = np.maximum(0.0, pred[mask])
        y = obs_clean[mask]
        if len(y) < 10:
            params[mid] = ModelBiasParams(mid, 1.0, 0.0, 0.15, 2.5)
            inv_var[mid] = 1.0 / (2.5**2)
            corrected_by_model[mid] = np.where(pred_finite, np.maximum(0.0, pred), np.nan)
            continue

        # Shrunk multiplicative bias correction preserves scale invariance across hourly & 24h runs
        # while capping amplification of NWP lead-time noise.
        n = float(len(y))
        shrink = n / (n + 15.0)
        raw_ratio = float(np.sum(y) / max(1e-6, np.sum(x)))
        scale = float(np.clip(shrink * raw_ratio + (1.0 - shrink) * 1.0, 0.75, 1.30))
        offset = 0.0

        corr = np.where(x <= 0.02, 0.0, np.maximum(0.0, scale * x + offset))
        rmse = max(0.4, float(np.sqrt(np.mean((corr - y) ** 2))))
        inv_var[mid] = 1.0 / (rmse**2)
        params[mid] = ModelBiasParams(
            model_id=mid,
            scale=scale,
            offset_mm=offset,
            base_weight=0.0,
            rmse_mm=rmse,
        )
        pred_pos = np.where(pred_finite, np.maximum(0.0, pred), np.nan)
        corrected_by_model[mid] = np.where(
            ~pred_finite,
            np.nan,
            np.where(pred_pos <= 0.02, 0.0, np.maximum(0.0, scale * pred_pos + offset)),
        )

    total_inv_var = sum(inv_var.values()) or 1.0
    prior_vec = np.array([inv_var[mid] / total_inv_var for mid in model_ids], dtype=np.float64)

    valid_idx = np.where(valid_mask)[0]
    corr_matrix: np.ndarray | None = None
    raw_corr_matrix: np.ndarray | None = None
    row_finite: np.ndarray | None = None
    row_means: np.ndarray | None = None
    if len(valid_idx) >= 10 and model_ids:
        raw_corr_matrix = np.column_stack(
            [corrected_by_model[mid][valid_idx] for mid in model_ids]
        )
        row_finite = np.isfinite(raw_corr_matrix)
        row_counts = np.sum(row_finite, axis=1, keepdims=True)
        row_means = np.sum(np.where(row_finite, raw_corr_matrix, 0.0), axis=1, keepdims=True) / (
            np.maximum(1, row_counts)
        )
        corr_matrix = np.where(row_finite, raw_corr_matrix, row_means)
        y_valid = obs_clean[valid_idx]
        global_weights = _solve_constrained_stacking(
            corr_matrix, y_valid, prior_vec, l2_reg=l2_reg
        )
    else:
        global_weights = prior_vec

    normalized: dict[str, ModelBiasParams] = {}
    for mid, w in zip(model_ids, global_weights, strict=True):
        p = params[mid]
        normalized[mid] = ModelBiasParams(
            model_id=p.model_id,
            scale=p.scale,
            offset_mm=p.offset_mm,
            base_weight=float(w),
            rmse_mm=p.rmse_mm,
        )

    horizon_weights: dict[str, dict[str, float]] = {}
    if horizons is not None and corr_matrix is not None and len(valid_idx) >= 25 and model_ids:
        h_arr = np.asarray(horizons, dtype=np.float64)[valid_idx]
        h_finite = np.isfinite(h_arr)
        y_valid = obs_clean[valid_idx]
        bucket_masks = {
            "short": h_finite & (h_arr <= 24.0),
            "mid": h_finite & (h_arr > 24.0) & (h_arr <= 48.0),
            "extended": h_finite & (h_arr > 48.0),
        }
        for bucket, b_mask in bucket_masks.items():
            if int(np.sum(b_mask)) >= 25:
                y_b = y_valid[b_mask]
                c_b = corr_matrix[b_mask]
                b_inv_var = np.array(
                    [
                        1.0 / max(0.4, float(np.sqrt(np.mean((c_b[:, j] - y_b) ** 2)))) ** 2
                        for j in range(len(model_ids))
                    ],
                    dtype=np.float64,
                )
                b_prior = b_inv_var / (float(np.sum(b_inv_var)) or 1.0)
                # Blend bucket prior with global weights for stability
                prior_b = 0.5 * b_prior + 0.5 * global_weights
                w_b = _solve_constrained_stacking(c_b, y_b, prior_b, l2_reg=l2_reg)
                horizon_weights[bucket] = {
                    mid: float(w) for mid, w in zip(model_ids, w_b, strict=True)
                }

    spread_scale = 1.05
    if (
        corr_matrix is not None
        and raw_corr_matrix is not None
        and row_finite is not None
        and row_means is not None
        and len(valid_idx) >= 10
        and model_ids
    ):
        ensemble_mean = corr_matrix @ global_weights
        sq_diff = np.where(row_finite, (raw_corr_matrix - row_means) ** 2, 0.0)
        per_row_var = np.sum(sq_diff, axis=1) / np.maximum(1, np.sum(row_finite, axis=1))
        ensemble_std = np.maximum(0.3, np.sqrt(per_row_var))
        residuals = np.abs(obs_clean[valid_idx] - ensemble_mean)
        empirical_q80 = float(np.quantile(residuals / ensemble_std, 0.80))
        spread_scale = float(np.clip(empirical_q80 / 1.2816, 0.75, 2.5))

    return BiasBlendConfig(
        models=normalized,
        spread_scale=round(spread_scale, 4),
        horizon_weights=horizon_weights,
    )


def calibrate_snow_on_validation(
    config: BiasBlendConfig,
    val_p50_mm: np.ndarray,
    val_inter_model_std_mm: np.ndarray,
    val_slr: np.ndarray,
    val_horizons_h: np.ndarray,
    obs_snow_cm: np.ndarray,
    val_obs_slr: np.ndarray | None = None,
) -> BiasBlendConfig:
    """Fit Huber-shrunk snow calibration and empirical uncertainty strictly on validation split."""
    val_p50_mm = np.asarray(val_p50_mm, dtype=np.float64)
    val_inter_model_std_mm = np.asarray(val_inter_model_std_mm, dtype=np.float64)
    val_slr = np.asarray(val_slr, dtype=np.float64)
    val_horizons_h = np.asarray(val_horizons_h, dtype=np.float64)
    obs_snow_cm = np.asarray(obs_snow_cm, dtype=np.float64)
    named = {
        "val_p50_mm": val_p50_mm,
        "val_inter_model_std_mm": val_inter_model_std_mm,
        "val_slr": val_slr,
        "val_horizons_h": val_horizons_h,
        "obs_snow_cm": obs_snow_cm,
    }
    if val_obs_slr is not None:
        val_obs_slr = np.asarray(val_obs_slr, dtype=np.float64)
        named["val_obs_slr"] = val_obs_slr
    for name, arr in named.items():
        if arr.shape != obs_snow_cm.shape or arr.ndim != 1:
            raise ValueError(
                f"calibrate_snow_on_validation: {name} has shape {arr.shape}, expected 1D "
                f"shape {(len(obs_snow_cm),)} matching obs_snow_cm"
            )
        if not np.all(np.isfinite(arr)):
            raise ValueError(f"calibrate_snow_on_validation: {name} contains non-finite values")

    n = len(obs_snow_cm)
    if n < 15:
        return config

    raw_snow = (val_p50_mm * val_slr) / 10.0
    if float(np.std(raw_snow)) > 1e-3:
        hub = HuberRegressor(alpha=5.0, max_iter=300).fit(raw_snow.reshape(-1, 1), obs_snow_cm)
        shrink = float(n) / float(n + 30.0)
        cal_scale = float(np.clip(shrink * float(hub.coef_[0]) + (1.0 - shrink) * 1.0, 0.85, 1.25))
        mean_off = float(np.mean(obs_snow_cm - cal_scale * raw_snow))
        cal_offset = float(
            np.clip(0.5 * (shrink * float(hub.intercept_)) + 0.5 * mean_off, -0.5, 2.94)
        )
    else:
        cal_scale = 1.0
        cal_offset = 0.0

    cal_snow = np.maximum(0.0, cal_scale * raw_snow + cal_offset)
    h_inf = 1.0 + 0.12 * np.minimum(5.0, np.maximum(0.0, val_horizons_h / 24.0 - 1.0))

    # Calibrate SLR relative uncertainty empirically from validation SLR residuals
    if val_obs_slr is not None and len(val_obs_slr) == n:
        pos_mask = val_obs_slr > 1.0
        if np.any(pos_mask):
            rel_slr_err = np.abs(val_slr[pos_mask] - val_obs_slr[pos_mask]) / val_obs_slr[pos_mask]
            slr_rel_unc = float(np.clip(0.45 * float(np.median(rel_slr_err)), 0.10, 0.18))
        else:
            slr_rel_unc = config.slr_rel_uncertainty
    else:
        slr_rel_unc = config.slr_rel_uncertainty

    # Calibrate spread_scale & min_rel_uncertainty on validation Brier + quantile CRPS
    obs_event = (obs_snow_cm >= 15.0).astype(np.float64)
    best_obj = float("inf")
    best_spread = config.spread_scale
    best_min_rel = config.min_rel_uncertainty
    for sp_sc in (1.0, 1.4, 1.8, 2.2, 2.6, 3.0):
        for min_rel in (0.20, 0.26, 0.32, 0.38, 0.44):
            sig_mm = np.maximum(val_p50_mm * min_rel, val_inter_model_std_mm * sp_sc * h_inf)
            p10_mm = np.maximum(0.0, val_p50_mm - 1.2816 * sig_mm)
            p90_mm = np.maximum(val_p50_mm, val_p50_mm + 1.2816 * sig_mm)
            s10 = np.maximum(
                0.0, cal_scale * ((p10_mm * val_slr * (1.0 - slr_rel_unc)) / 10.0) + cal_offset
            )
            s90 = np.maximum(
                cal_snow,
                cal_scale * ((p90_mm * val_slr * (1.0 + slr_rel_unc)) / 10.0) + cal_offset,
            )
            s10 = np.minimum(s10, cal_snow)
            sig_snow = np.maximum(0.8, (s90 - s10) / 2.5631)
            probs = 1.0 - norm.cdf((15.0 - cal_snow) / sig_snow)
            brier = float(np.mean((probs - obs_event) ** 2))
            # Pinball quantile CRPS over {0.1, 0.5, 0.9}
            e10, e50, e90 = obs_snow_cm - s10, obs_snow_cm - cal_snow, obs_snow_cm - s90
            crps = float(
                np.mean(
                    (
                        2.0 * np.maximum(0.1 * e10, -0.9 * e10)
                        + 2.0 * np.maximum(0.5 * e50, -0.5 * e50)
                        + 2.0 * np.maximum(0.9 * e90, -0.1 * e90)
                    )
                    / 3.0
                )
            )
            prior_pen = 2e-4 * ((sp_sc - 1.05) ** 2 + (min_rel - 0.22) ** 2)
            obj = brier + 0.005 * crps + prior_pen
            if obj < best_obj:
                best_obj = obj
                best_spread = sp_sc
                best_min_rel = min_rel

    return BiasBlendConfig(
        models=config.models,
        quantile_z10=config.quantile_z10,
        quantile_z90=config.quantile_z90,
        spread_scale=round(best_spread, 4),
        min_rel_uncertainty=round(best_min_rel, 4),
        horizon_weights=config.horizon_weights,
        snow_calibration_scale=round(cal_scale, 5),
        snow_calibration_offset=round(cal_offset, 5),
        slr_rel_uncertainty=round(slr_rel_unc, 4),
    )


def apply_precip_bias_correction(
    model_id: str,
    precip_mm: float,
    config: BiasBlendConfig,
) -> float:
    """Apply learned multiplicative/additive precipitation bias correction for a model."""
    if not math.isfinite(precip_mm):
        # max(0.0, nan) evaluates to 0.0, which would turn a missing forecast into "dry".
        raise ValueError(f"precip_mm for model {model_id!r} must be finite, got {precip_mm!r}")
    if precip_mm <= 0.02:
        return 0.0
    params = config.models.get(model_id)
    if params is None:
        return max(0.0, precip_mm)
    return max(0.0, params.scale * precip_mm + params.offset_mm)


def blend_model_precip(
    model_precips_mm: dict[str, float],
    config: BiasBlendConfig,
    horizon_hours: float = 24.0,
) -> tuple[float, float, float, dict[str, float]]:
    """Compute horizon-aware skill-weighted consensus precip (p10, p50, p90) and weights.

    Models whose precipitation is missing (``None``), non-finite, or a negative sentinel
    (below ``MISSING_PRECIP_BELOW_MM``) are left out of the consensus and of the returned
    weights rather than being counted as a 0 mm forecast.
    """
    if not math.isfinite(horizon_hours):
        raise ValueError(f"horizon_hours must be finite, got {horizon_hours!r}")
    model_precips_mm = {
        mid: float(raw_p)
        for mid, raw_p in model_precips_mm.items()
        if raw_p is not None and math.isfinite(raw_p) and raw_p >= MISSING_PRECIP_BELOW_MM
    }
    if not model_precips_mm:
        return 0.0, 0.0, 0.0, {}

    bucket = _horizon_bucket(horizon_hours)
    bucket_weights = config.horizon_weights.get(bucket)

    raw_weights: dict[str, float] = {}
    corrected: dict[str, float] = {}
    for mid, raw_p in model_precips_mm.items():
        corrected[mid] = apply_precip_bias_correction(mid, raw_p, config)
        fallback_w = config.models[mid].base_weight if mid in config.models else 0.1
        base_w = bucket_weights.get(mid, fallback_w) if bucket_weights else fallback_w
        raw_weights[mid] = max(0.0, base_w)

    total_w = sum(raw_weights.values())
    if total_w <= 1e-9:
        uniform = 1.0 / len(model_precips_mm)
        weights = {mid: uniform for mid in model_precips_mm}
    else:
        weights = {mid: w / total_w for mid, w in raw_weights.items()}

    p50 = sum(weights[mid] * corrected[mid] for mid in weights)
    if p50 <= 0.02:
        return 0.0, 0.0, 0.0, weights

    var = sum(weights[mid] * (corrected[mid] - p50) ** 2 for mid in weights)
    inter_model_std = float(np.sqrt(max(0.0, var)))
    horizon_inflation = 1.0 + 0.12 * min(5.0, max(0.0, horizon_hours / 24.0 - 1.0))
    sigma = max(
        p50 * config.min_rel_uncertainty,
        inter_model_std * config.spread_scale * horizon_inflation,
    )

    # Clamp on both sides so a mis-signed z-score can never produce crossing quantiles.
    p10 = max(0.0, min(p50, p50 + config.quantile_z10 * sigma))
    p90 = max(p50, p50 + config.quantile_z90 * sigma)
    return round(p10, 3), round(p50, 3), round(p90, 3), weights


def calibrate_snow_quantiles(
    p10_mm: float,
    p50_mm: float,
    p90_mm: float,
    slr: float,
    slr_rel_uncertainty: float | None = None,
    config: BiasBlendConfig | None = None,
) -> tuple[float, float, float]:
    """Propagate precipitation and SLR uncertainty into calibrated snow p10/p50/p90 (cm).

    Raises ``ValueError`` on NaN/inf inputs: ``max(0.0, nan)`` evaluates to ``0.0``, which
    would turn a missing precipitation or SLR into a confident 0 cm forecast.
    """
    rel_unc = (
        slr_rel_uncertainty
        if slr_rel_uncertainty is not None
        else (config.slr_rel_uncertainty if config is not None else 0.12)
    )
    for name, value in (
        ("p10_mm", p10_mm),
        ("p50_mm", p50_mm),
        ("p90_mm", p90_mm),
        ("slr", slr),
        ("slr_rel_uncertainty", rel_unc),
    ):
        if not math.isfinite(value):
            raise ValueError(f"calibrate_snow_quantiles: {name} must be finite, got {value!r}")
    if p50_mm <= 0.0 or slr <= 0.0:
        return 0.0, 0.0, 0.0

    cal_scale = config.snow_calibration_scale if config is not None else 1.0
    cal_offset = config.snow_calibration_offset if config is not None else 0.0

    raw_p50 = (p50_mm * slr) / 10.0
    raw_p10 = max(0.0, (p10_mm * slr * (1.0 - rel_unc)) / 10.0)
    raw_p90 = max(raw_p50, (p90_mm * slr * (1.0 + rel_unc)) / 10.0)

    snow_p50 = max(0.0, cal_scale * raw_p50 + cal_offset)
    snow_p10 = max(0.0, min(snow_p50, cal_scale * raw_p10 + cal_offset))
    snow_p90 = max(snow_p50, cal_scale * raw_p90 + cal_offset)
    return round(snow_p10, 2), round(snow_p50, 2), round(snow_p90, 2)
