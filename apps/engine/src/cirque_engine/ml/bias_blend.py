"""Learned precipitation bias correction, multi-model skill blending, and uncertainty."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np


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
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> BiasBlendConfig:
        models: dict[str, ModelBiasParams] = {}
        for mid, m in (data.get("models") or {}).items():
            models[mid] = ModelBiasParams(
                model_id=str(m.get("modelId", mid)),
                scale=float(m.get("scale", 1.0)),
                offset_mm=float(m.get("offsetMm", 0.0)),
                base_weight=float(m.get("baseWeight", 0.15)),
                rmse_mm=float(m.get("rmseMm", 2.5)),
            )
        return cls(
            models=models,
            quantile_z10=float(data.get("quantileZ10", -1.2816)),
            quantile_z90=float(data.get("quantileZ90", 1.2816)),
            spread_scale=float(data.get("spreadScale", 1.05)),
            min_rel_uncertainty=float(data.get("minRelUncertainty", 0.22)),
        )


def default_bias_blend_config() -> BiasBlendConfig:
    """Prior mountain NWP bias & skill parameters when trained weights are absent."""
    return BiasBlendConfig(
        models={
            "ecmwf_ifs": ModelBiasParams(
                "ecmwf_ifs", scale=1.06, offset_mm=0.05, base_weight=0.30, rmse_mm=2.1
            ),
            "noaa_hrrr": ModelBiasParams(
                "noaa_hrrr", scale=1.02, offset_mm=0.02, base_weight=0.28, rmse_mm=2.0
            ),
            "noaa_nbm": ModelBiasParams(
                "noaa_nbm", scale=1.03, offset_mm=0.02, base_weight=0.20, rmse_mm=2.2
            ),
            "ecmwf_aifs": ModelBiasParams(
                "ecmwf_aifs", scale=1.07, offset_mm=0.04, base_weight=0.10, rmse_mm=2.5
            ),
            "noaa_gfs": ModelBiasParams(
                "noaa_gfs", scale=1.12, offset_mm=0.08, base_weight=0.08, rmse_mm=2.9
            ),
            "dwd_icon": ModelBiasParams(
                "dwd_icon", scale=1.05, offset_mm=0.04, base_weight=0.04, rmse_mm=2.6
            ),
        }
    )


def fit_bias_blend_config(
    model_precips: dict[str, np.ndarray],
    observed_precip_mm: np.ndarray,
) -> BiasBlendConfig:
    """Learn per-model Ridge precipitation bias correction and inverse-RMSE skill weights."""
    params: dict[str, ModelBiasParams] = {}
    inv_var: dict[str, float] = {}
    corrected_preds: list[np.ndarray] = []

    for model_id, pred in model_precips.items():
        mask = np.isfinite(pred) & np.isfinite(observed_precip_mm)
        x = np.maximum(0.0, pred[mask])
        y = np.maximum(0.0, observed_precip_mm[mask])
        if len(y) < 10:
            params[model_id] = ModelBiasParams(model_id, 1.0, 0.0, 0.15, 2.5)
            inv_var[model_id] = 1.0 / (2.5**2)
            continue

        # Mean-preserving multiplicative bias correction avoids regression-dilution underprediction
        # when NWP forecasts contain lead-time noise; shrink toward 1.0 for small sample counts.
        n = float(len(y))
        shrink = n / (n + 15.0)
        raw_ratio = float(np.sum(y) / max(1e-6, np.sum(x)))
        scale = float(np.clip(shrink * raw_ratio + (1.0 - shrink) * 1.0, 0.75, 1.35))
        offset = 0.0

        corr = np.where(x <= 0.02, 0.0, np.maximum(0.0, scale * x + offset))
        rmse = float(np.sqrt(np.mean((corr - y) ** 2)))
        rmse = max(0.4, rmse)
        inv_var[model_id] = 1.0 / (rmse**2)
        params[model_id] = ModelBiasParams(
            model_id=model_id,
            scale=scale,
            offset_mm=offset,
            base_weight=0.0,  # filled after normalization
            rmse_mm=rmse,
        )
        corrected_preds.append(corr)

    total_inv_var = sum(inv_var.values()) or 1.0
    normalized: dict[str, ModelBiasParams] = {}
    for mid, p in params.items():
        w = inv_var[mid] / total_inv_var
        normalized[mid] = ModelBiasParams(
            model_id=p.model_id,
            scale=p.scale,
            offset_mm=p.offset_mm,
            base_weight=w,
            rmse_mm=p.rmse_mm,
        )

    spread_scale = 1.05
    if corrected_preds:
        stacked = np.vstack(corrected_preds)
        ensemble_mean = np.mean(stacked, axis=0)
        ensemble_std = np.maximum(0.3, np.std(stacked, axis=0))
        residuals = np.abs(observed_precip_mm[: ensemble_mean.shape[0]] - ensemble_mean)
        # Calibrate spread_scale so ~80% of residuals fall within +/- 1.28 * spread_scale * std
        empirical_q80 = float(np.quantile(residuals / ensemble_std, 0.80))
        spread_scale = float(np.clip(empirical_q80 / 1.2816, 0.75, 1.85))

    return BiasBlendConfig(models=normalized, spread_scale=round(spread_scale, 4))


def apply_precip_bias_correction(
    model_id: str,
    precip_mm: float,
    config: BiasBlendConfig,
) -> float:
    """Apply learned multiplicative/additive precipitation bias correction for a model."""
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
    """Compute skill-weighted consensus precipitation (p10, p50, p90) and normalized weights."""
    if not model_precips_mm:
        return 0.0, 0.0, 0.0, {}

    raw_weights: dict[str, float] = {}
    corrected: dict[str, float] = {}
    for mid, raw_p in model_precips_mm.items():
        corrected[mid] = apply_precip_bias_correction(mid, raw_p, config)
        base_w = config.models[mid].base_weight if mid in config.models else 0.1
        # Short-range regional models (HRRR/NBM) decay in weight after 36h.
        if mid == "noaa_hrrr" and horizon_hours > 36.0:
            base_w *= 0.25
        elif mid == "noaa_nbm" and horizon_hours > 72.0:
            base_w *= 0.65
        raw_weights[mid] = max(0.01, base_w)

    total_w = sum(raw_weights.values())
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

    p10 = max(0.0, p50 + config.quantile_z10 * sigma)
    p90 = max(p50, p50 + config.quantile_z90 * sigma)
    return round(p10, 3), round(p50, 3), round(p90, 3), weights


def calibrate_snow_quantiles(
    p10_mm: float,
    p50_mm: float,
    p90_mm: float,
    slr: float,
    slr_rel_uncertainty: float = 0.12,
) -> tuple[float, float, float]:
    """Propagate precipitation and SLR uncertainty into calibrated snow p10/p50/p90 (cm)."""
    if p50_mm <= 0.0 or slr <= 0.0:
        return 0.0, 0.0, 0.0

    snow_p50 = (p50_mm * slr) / 10.0
    snow_p10 = max(0.0, (p10_mm * slr * (1.0 - slr_rel_uncertainty)) / 10.0)
    snow_p90 = max(snow_p50, (p90_mm * slr * (1.0 + slr_rel_uncertainty)) / 10.0)
    return round(snow_p10, 2), round(snow_p50, 2), round(snow_p90, 2)
