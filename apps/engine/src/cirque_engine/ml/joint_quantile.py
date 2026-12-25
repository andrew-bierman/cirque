"""Cirque ML v3: Joint Quantile SWE + SLR + Snowfall model, probabilistic skill, and EdgeModelV3."""

from __future__ import annotations

import json
import math
import warnings
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypedDict

import numpy as np
from lightgbm import LGBMRegressor
from scipy.stats import norm

from cirque_engine.eval.metrics import (
    bias_error,
    brier_score_threshold,
    crps_quantiles,
    mae,
    rmse,
)
from cirque_engine.ml.slr_model import (
    _eval_forest,
    _export_lgbm_node,
    _require_exact_feature_names,
    _require_finite_scalar,
    _validate_forest,
)
from cirque_engine.ml.tracking import atomic_write_text
from cirque_engine.physics.snow_quality import kuchera_slr

THRESHOLD_6IN_CM = 15.24
THRESHOLD_12IN_CM = 30.48
DEFAULT_EDGE_R2_KEY = "models/edge_model_v3.json"
MAX_EDGE_MODEL_BYTES = 400 * 1024
# Read-side cap: far above any valid export, small enough to refuse a wrong/corrupt file early.
MAX_EDGE_MODEL_FILE_BYTES = 16 * 1024 * 1024

# Input width of the distilled quantile MLP evaluated by packages/weather-core/src/edge-ml.ts.
EDGE_MLP_INPUT_DIM = 14
# Limits enforced by QuantileMlpWeightsSchema in the same file; keep the three in sync.
EDGE_MLP_OUTPUT_DIM = 3
MAX_EDGE_MLP_LAYERS = 12
MAX_EDGE_MLP_PARAMS = 250_000
# Magnitude ceilings of CirqueEdgeModelWeightsSchema: live scalars are below 10 and live MLP
# numbers below 500, so anything past these is a corrupt export the edge reader refuses.
MAX_EDGE_SCALAR_WEIGHT = 1e3
MAX_EDGE_MLP_ABS_VALUE = 1e6
MAX_EDGE_VERSION_LENGTH = 128
_QUANTILE_LABELS: tuple[str, ...] = ("p10", "p50", "p90")

SWE_FEATURE_NAMES: tuple[str, ...] = (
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
    "aspect_sin",
    "aspect_cos",
    "lake_effect_signal",
)

SLR_FEATURE_NAMES: tuple[str, ...] = (
    *SWE_FEATURE_NAMES,
    "predicted_swe_mm",
    "wind_fragmentation",
    "dgz_lake_interaction",
)


@dataclass(frozen=True, slots=True)
class JointQuantileFeatures:
    """Terrain, synoptic, and multi-model ensemble inputs for Cirque ML v3."""

    nwp_p10_swe_mm: float
    nwp_p50_swe_mm: float
    nwp_p90_swe_mm: float
    nwp_model_spread_mm: float
    temp_c: float
    temp_700mb_c: float
    dgz_fraction: float
    ridge_wind_kph: float
    windward_alignment: float
    elevation_anomaly_m: float
    slope_deg: float
    aspect_deg: float
    lake_effect_signal: float


class JointQuantilePrediction(TypedDict):
    """Calibrated joint quantile output for SWE, SLR, and snow depth."""

    swe_p10_mm: float
    swe_p50_mm: float
    swe_p90_mm: float
    slr_p10: float
    slr_p50: float
    slr_p90: float
    snow_p10_cm: float
    snow_p50_cm: float
    snow_p90_cm: float


class ProbabilisticSkillReport(TypedDict):
    """Summary probabilistic verification metrics for snowfall quantile forecasts."""

    mae_cm: float
    rmse_cm: float
    bias_cm: float
    crps_cm: float
    brier_6in: float
    brier_12in: float
    coverage_80pct: float


@dataclass(frozen=True, slots=True)
class ProbabilisticEvalRecord:
    """Optional typed record for evaluate_probabilistic_skill."""

    observed_snow_cm: float
    snow_p10_cm: float
    snow_p50_cm: float
    snow_p90_cm: float
    prob_6in: float | None = None
    prob_12in: float | None = None


def _coerce_features(
    features: JointQuantileFeatures | Mapping[str, float],
) -> JointQuantileFeatures:
    if isinstance(features, JointQuantileFeatures):
        return features
    return JointQuantileFeatures(
        nwp_p10_swe_mm=float(features["nwp_p10_swe_mm"]),
        nwp_p50_swe_mm=float(features["nwp_p50_swe_mm"]),
        nwp_p90_swe_mm=float(features["nwp_p90_swe_mm"]),
        nwp_model_spread_mm=float(features["nwp_model_spread_mm"]),
        temp_c=float(features["temp_c"]),
        temp_700mb_c=float(features["temp_700mb_c"]),
        dgz_fraction=float(features["dgz_fraction"]),
        ridge_wind_kph=float(features["ridge_wind_kph"]),
        windward_alignment=float(features["windward_alignment"]),
        elevation_anomaly_m=float(features["elevation_anomaly_m"]),
        slope_deg=float(features["slope_deg"]),
        aspect_deg=float(features["aspect_deg"]),
        lake_effect_signal=float(features["lake_effect_signal"]),
    )


def _effective_wind_dir_deg(features: JointQuantileFeatures) -> float:
    align = max(-1.0, min(1.0, float(features.windward_alignment)))
    return (float(features.aspect_deg) + math.degrees(math.acos(align))) % 360.0


def compute_wind_scour_factor(
    wind_kph: float,
    aspect_deg: float,
    wind_dir_deg: float,
) -> float:
    """Return snow-retention multiplier in [0.45, 1.0] accounting for ridge wind scour.

    Windward ridges (wind blowing onto the slope aspect) experience stronger scour
    above snow-transport threshold (~18 kph) than sheltered leeward aspects.
    """
    wind = max(0.0, float(wind_kph))
    if wind <= 18.0:
        return 1.0
    alignment = math.cos(math.radians(float(wind_dir_deg) - float(aspect_deg)))
    windward_exposure = 0.15 + 0.85 * max(0.0, (alignment + 1.0) * 0.5)
    wind_excess = min(1.0, (wind - 18.0) / 72.0)
    scour_loss = 0.48 * wind_excess * windward_exposure
    return round(max(0.45, min(1.0, 1.0 - scour_loss)), 4)


def compute_dgz_slr_multiplier(dgz_fraction: float, temp_c: float) -> float:
    """Compute SLR multiplier from dendritic growth zone (DGZ) overlap and temperature.

    Peak dendritic crystal growth occurs in -12 °C to -18 °C; high ``dgz_fraction``
    within that thermal window produces the strongest positive SLR boost.
    """
    dgz = max(0.0, min(1.0, float(dgz_fraction)))
    temp = float(temp_c)
    if temp >= -1.5:
        thermal_gate = 0.0
    elif temp > -12.0:
        thermal_gate = (-temp - 1.5) / 10.5
    elif temp >= -18.0:
        thermal_gate = 1.0
    else:
        thermal_gate = max(0.25, 1.0 - (-18.0 - temp) / 16.0)
    return round(1.0 + 0.28 * dgz * thermal_gate, 4)


def conformal_rank(n: int, level: float) -> int:
    """1-based order statistic ``ceil((n + 1) * level)`` of the finite-sample conformal quantile.

    A result greater than ``n`` means the calibration set is too small for ``level``: the exact
    conformal quantile is then +inf and no finite offset carries the coverage guarantee.
    """
    # The epsilon keeps products that are integers in exact arithmetic (0.7 * 10) from being
    # pushed up a whole rank by binary floating point.
    return max(1, math.ceil((n + 1) * level - 1e-9))


def min_conformal_samples(level: float) -> int:
    """Smallest calibration size ``n`` for which ``conformal_rank(n, level) <= n``."""
    n = max(1, math.ceil(level / (1.0 - level) - 1e-9))
    while conformal_rank(n, level) > n:
        n += 1
    return n


def fit_conformal_quantile_offset(
    y_true: Sequence[float] | np.ndarray,
    p10_pred: Sequence[float] | np.ndarray,
    p90_pred: Sequence[float] | np.ndarray,
    target_coverage: float = 0.80,
) -> float:
    """Fit split-conformalized quantile regression offset q_hat on holdout predictions.

    Computes the nonconformity score ``max(p10_pred - y_true, y_true - p90_pred)`` on
    validation rows and returns the finite-sample conformal quantile so adjusted
    intervals ``[p10 - q_hat, p90 + q_hat]`` achieve calibrated ``target_coverage``.

    With fewer than ``min_conformal_samples(target_coverage)`` rows the exact conformal
    quantile is +inf; the largest observed score is returned instead and a ``RuntimeWarning``
    says that the coverage guarantee does not hold.
    """
    if (
        isinstance(target_coverage, bool)
        or not math.isfinite(target_coverage)
        or not (0.0 < target_coverage < 1.0)
    ):
        raise ValueError(f"target_coverage must be finite and in (0, 1), got {target_coverage}")

    y = np.asarray(y_true, dtype=np.float64)
    lo = np.asarray(p10_pred, dtype=np.float64)
    hi = np.asarray(p90_pred, dtype=np.float64)
    if y.ndim != 1 or lo.ndim != 1 or hi.ndim != 1:
        raise ValueError("y_true, p10_pred, and p90_pred must be 1D sequences")
    n = len(y)
    if n == 0:
        raise ValueError("Cannot fit conformal quantile offset on empty validation arrays")
    if len(lo) != n or len(hi) != n:
        raise ValueError("y_true, p10_pred, and p90_pred lengths must match")
    if not (np.all(np.isfinite(y)) and np.all(np.isfinite(lo)) and np.all(np.isfinite(hi))):
        raise ValueError("y_true, p10_pred, and p90_pred must contain only finite values")

    lo_norm = np.minimum(lo, hi)
    hi_norm = np.maximum(lo, hi)
    scores = np.maximum(lo_norm - y, y - hi_norm)

    sorted_scores = np.sort(scores)
    rank = conformal_rank(n, float(target_coverage))
    if rank > n:
        warnings.warn(
            f"fit_conformal_quantile_offset: {n} calibration rows are too few for "
            f"{target_coverage:.0%} coverage (need >= "
            f"{min_conformal_samples(float(target_coverage))}); returning the largest score, "
            "which does not guarantee the requested coverage",
            RuntimeWarning,
            stacklevel=2,
        )
        rank = n
    return float(sorted_scores[rank - 1])


def apply_conformal_quantile_calibration(
    p10: float,
    p50: float,
    p90: float,
    q_hat: float,
) -> tuple[float, float, float]:
    """Apply conformal offset q_hat to (p10, p50, p90), clipped >= 0 and monotonic."""
    v10 = _require_finite_scalar(p10, "p10")
    v50 = _require_finite_scalar(p50, "p50")
    v90 = _require_finite_scalar(p90, "p90")
    offset = _require_finite_scalar(q_hat, "q_hat")
    base_p10, base_p50, base_p90 = sorted((max(0.0, v10), max(0.0, v50), max(0.0, v90)))
    cal_p10 = min(base_p50, max(0.0, base_p10 - offset))
    cal_p90 = max(base_p50, max(0.0, base_p90 + offset))
    return cal_p10, base_p50, cal_p90


def _wind_fragmentation_index(features: JointQuantileFeatures) -> float:
    wind = max(0.0, features.ridge_wind_kph)
    wind_align = max(-1.0, min(1.0, features.windward_alignment))
    slope = max(0.0, min(90.0, features.slope_deg))
    exposure = 1.0 + 0.15 * max(0.0, wind_align) + 0.10 * max(0.0, (slope - 20.0) / 25.0)
    effective_wind = wind * exposure
    base_frag = min(0.45, max(0.0, (effective_wind - 22.0) / 85.0))
    scour_loss = 1.0 - compute_wind_scour_factor(
        wind, features.aspect_deg, _effective_wind_dir_deg(features)
    )
    return min(0.50, max(base_frag, 0.75 * base_frag + 0.45 * scour_loss))


def extract_swe_feature_vector(features: JointQuantileFeatures) -> np.ndarray:
    """Convert JointQuantileFeatures into a 1D float64 vector matching SWE_FEATURE_NAMES."""
    nwp_p10 = _require_finite_scalar(features.nwp_p10_swe_mm, "nwp_p10_swe_mm")
    nwp_p50 = _require_finite_scalar(features.nwp_p50_swe_mm, "nwp_p50_swe_mm")
    nwp_p90 = _require_finite_scalar(features.nwp_p90_swe_mm, "nwp_p90_swe_mm")
    nwp_spread = _require_finite_scalar(features.nwp_model_spread_mm, "nwp_model_spread_mm")
    temp_c = _require_finite_scalar(features.temp_c, "temp_c")
    temp_700mb_c = _require_finite_scalar(features.temp_700mb_c, "temp_700mb_c")
    dgz_fraction = _require_finite_scalar(features.dgz_fraction, "dgz_fraction")
    ridge_wind_kph = _require_finite_scalar(features.ridge_wind_kph, "ridge_wind_kph")
    windward_alignment = _require_finite_scalar(features.windward_alignment, "windward_alignment")
    elevation_anomaly_m = _require_finite_scalar(
        features.elevation_anomaly_m, "elevation_anomaly_m"
    )
    slope_deg = _require_finite_scalar(features.slope_deg, "slope_deg")
    aspect_deg = _require_finite_scalar(features.aspect_deg, "aspect_deg")
    lake_effect_signal = _require_finite_scalar(features.lake_effect_signal, "lake_effect_signal")

    aspect_rad = math.radians(aspect_deg % 360.0)
    return np.array(
        [
            max(0.0, nwp_p10),
            max(0.0, nwp_p50),
            max(0.0, nwp_p90),
            max(0.0, nwp_spread),
            temp_c,
            temp_700mb_c,
            max(0.0, min(1.0, dgz_fraction)),
            max(0.0, ridge_wind_kph),
            max(-1.0, min(1.0, windward_alignment)),
            elevation_anomaly_m,
            max(0.0, min(90.0, slope_deg)),
            math.sin(aspect_rad),
            math.cos(aspect_rad),
            max(0.0, min(1.0, lake_effect_signal)),
        ],
        dtype=np.float64,
    )


def extract_slr_feature_vector(
    features: JointQuantileFeatures,
    predicted_swe_mm: float,
) -> np.ndarray:
    """Build conditioned SLR feature vector combining terrain/synoptic inputs with predicted SWE."""
    base = extract_swe_feature_vector(features)
    # max(0.0, nan) is 0.0, so validate before clamping.
    swe_mm = _require_finite_scalar(predicted_swe_mm, "predicted_swe_mm")
    frag = _wind_fragmentation_index(features)
    dgz = max(0.0, min(1.0, features.dgz_fraction))
    lake = max(0.0, min(1.0, features.lake_effect_signal))
    cold_gate = max(0.0, min(1.0, (-features.temp_c - 1.0) / 8.0))
    dgz_mult = compute_dgz_slr_multiplier(dgz, features.temp_c)
    dgz_lake = (dgz * dgz_mult + 0.6 * lake) * cold_gate
    return np.concatenate(
        [
            base,
            np.array(
                [max(0.0, swe_mm), float(frag), float(dgz_lake)],
                dtype=np.float64,
            ),
        ]
    )


def _physics_swe_quantiles(features: JointQuantileFeatures) -> tuple[float, float, float]:
    """Compute orographic & lake-effect adjusted prior SWE quantiles (p10, p50, p90)."""
    p10_in, p50_in, p90_in = sorted(
        (
            max(0.0, float(features.nwp_p10_swe_mm)),
            max(0.0, float(features.nwp_p50_swe_mm)),
            max(0.0, float(features.nwp_p90_swe_mm)),
        )
    )
    spread = max(0.0, float(features.nwp_model_spread_mm))
    lake = max(0.0, min(1.0, float(features.lake_effect_signal)))

    if p50_in <= 0.02 and p90_in <= 0.05 and lake <= 0.05:
        return 0.0, 0.0, 0.0

    wind = max(0.0, float(features.ridge_wind_kph))
    wind_align = max(-1.0, min(1.0, float(features.windward_alignment)))
    elev_factor = max(-0.30, min(0.45, float(features.elevation_anomaly_m) / 600.0))
    wind_force = min(1.5, wind / 40.0)
    orographic_mult = max(
        0.65,
        min(1.45, 1.0 + 0.22 * wind_align * max(0.2, wind_force) + 0.14 * elev_factor),
    )

    cold_gate = max(0.0, min(1.0, (-features.temp_c - 1.0) / 8.0))
    lake_swe_boost = lake * (2.5 + 0.18 * p50_in) * (0.4 + 0.6 * cold_gate)
    scour_factor = compute_wind_scour_factor(
        wind, features.aspect_deg, _effective_wind_dir_deg(features)
    )

    base_p50 = max(0.0, (p50_in * orographic_mult + lake_swe_boost) * scour_factor)
    low_span = max(
        0.20 * base_p50,
        (p50_in - p10_in) * orographic_mult * scour_factor,
        0.80 * spread,
    )
    high_span = (
        max(0.24 * base_p50, (p90_in - p50_in) * orographic_mult * scour_factor, 1.00 * spread)
        + 0.65 * lake_swe_boost
    )

    swe_p10 = max(0.0, base_p50 - low_span)
    swe_p50 = max(swe_p10, base_p50)
    swe_p90 = max(swe_p50, base_p50 + high_span)
    return swe_p10, swe_p50, swe_p90


def _physics_conditioned_slr(features: JointQuantileFeatures, predicted_swe_mm: float) -> float:
    """Compute SLR conditioned on predicted SWE, DGZ fraction, lake effect, and wind scour."""
    dgz = max(0.0, min(1.0, float(features.dgz_fraction)))
    lake = max(0.0, min(1.0, float(features.lake_effect_signal)))
    wind = max(0.0, float(features.ridge_wind_kph))

    # Storm humidity proxy rises with active DGZ or lake-effect moisture.
    rh_proxy = min(98.0, 82.0 + 10.0 * dgz + 6.0 * lake)
    t500_proxy = float(features.temp_700mb_c) - 12.0
    base_kuchera = kuchera_slr(
        temp_c=float(features.temp_c),
        rh_pct=rh_proxy,
        wind_kph=min(wind, 22.0),  # Apply wind fragmentation explicitly below with slope exposure
        temp_500hpa_proxy_c=t500_proxy,
    )
    if base_kuchera <= 0.0:
        return 0.0

    cold_gate = max(0.0, min(1.0, (-features.temp_c - 1.5) / 7.5))
    dgz_mult = compute_dgz_slr_multiplier(dgz, features.temp_c)
    lake_boost = lake * 2.4 * cold_gate

    frag_penalty = _wind_fragmentation_index(features)
    swe_compaction = min(2.0, max(0.0, (predicted_swe_mm - 18.0) / 30.0) * 1.35)

    conditioned = (base_kuchera * dgz_mult + lake_boost) * (1.0 - frag_penalty) - swe_compaction
    return max(1.0, min(26.0, conditioned))


def _dump_lgbm_trees(booster: Any) -> list[list[dict[str, Any]]]:
    dumped = booster.booster_.dump_model()
    trees: list[list[dict[str, Any]]] = []
    for tree_info in dumped.get("tree_info", []):
        flat: list[dict[str, Any]] = []
        _export_lgbm_node(tree_info["tree_structure"], flat)
        trees.append(flat)
    return trees


@dataclass
class EdgeModelV3:
    """Compact JSON tree-ensemble weights for zero-GPU edge inference (Cloudflare R2 v3)."""

    version: str = "cirque-joint-quantile-v3"
    r2_key: str = DEFAULT_EDGE_R2_KEY
    swe_features: tuple[str, ...] = SWE_FEATURE_NAMES
    slr_features: tuple[str, ...] = SLR_FEATURE_NAMES
    swe_trees: dict[str, list[list[dict[str, Any]]]] = field(default_factory=dict)
    slr_trees: dict[str, list[list[dict[str, Any]]]] = field(default_factory=dict)
    swe_blend_weight: float = 0.65
    slr_blend_weight: float = 0.70
    swe_calibration_scale: float = 1.0
    slr_spread_joint_scale: float = 0.78
    snow_calibration_scale: float = 1.0
    snow_calibration_offset_cm: float = 0.0
    swe_bias_slope: float = 1.04
    swe_spread_scale: float = 1.15
    slr_base: float = 9.2
    slr_dgz_boost: float = 5.8
    slr_wind_penalty: float = 0.09
    slr_lake_effect_boost: float = 2.4
    windward_orographic_gain: float = 0.18
    mlp: dict[str, Any] | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def is_trained(self) -> bool:
        required = ("p10", "p50", "p90")
        return all(q in self.swe_trees and self.swe_trees[q] for q in required) and all(
            q in self.slr_trees and self.slr_trees[q] for q in required
        )

    def fit(
        self,
        features: Sequence[JointQuantileFeatures],
        observed_swe_mm: Sequence[float] | np.ndarray,
        observed_slr: Sequence[float] | np.ndarray,
        *,
        n_estimators: int = 24,
        max_depth: int = 3,
        num_leaves: int = 6,
        random_state: int = 42,
    ) -> EdgeModelV3:
        """Fit joint LightGBM quantile models (alpha=0.1, 0.5, 0.9) for SWE and conditioned SLR."""
        if len(features) < 20:
            raise ValueError("Need at least 20 samples to fit EdgeModelV3")

        raw_swe = np.asarray(observed_swe_mm, dtype=np.float64)
        raw_slr = np.asarray(observed_slr, dtype=np.float64)
        if raw_swe.ndim != 1 or raw_slr.ndim != 1:
            raise ValueError("observed_swe_mm and observed_slr must be 1D sequences")
        if len(raw_swe) != len(features) or len(raw_slr) != len(features):
            raise ValueError("Feature and target lengths must match")
        if not (np.all(np.isfinite(raw_swe)) and np.all(np.isfinite(raw_slr))):
            raise ValueError("observed_swe_mm and observed_slr must contain only finite values")

        y_swe = np.maximum(0.0, raw_swe)
        y_slr = np.clip(raw_slr, 0.0, 26.0)

        X_swe = np.vstack([extract_swe_feature_vector(f) for f in features])
        if not np.all(np.isfinite(X_swe)):
            raise ValueError("features must contain only finite values")
        for knob, value in (
            ("n_estimators", n_estimators),
            ("max_depth", max_depth),
            ("num_leaves", num_leaves),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise ValueError(f"EdgeModelV3.fit {knob} must be a positive int, got {value!r}")
        if num_leaves < 2:
            raise ValueError("EdgeModelV3.fit num_leaves must be >= 2")
        if not np.any(np.ptp(X_swe, axis=0) > 0.0):
            raise ValueError(
                f"EdgeModelV3 features are all constant across the {len(features)} training rows"
            )
        for target_name, target in (("observed_swe_mm", y_swe), ("observed_slr", y_slr)):
            if float(np.ptp(target)) <= 0.0:
                raise ValueError(
                    f"EdgeModelV3 target {target_name} is constant ({float(target[0])!r}) after "
                    "clipping; nothing to learn from a single-valued training target"
                )
        phys_swe_triplets = [_physics_swe_quantiles(f) for f in features]
        phys_swe_p50 = np.array([t[1] for t in phys_swe_triplets], dtype=np.float64)
        swe_residuals = y_swe - phys_swe_p50

        quantiles = (("p10", 0.1), ("p50", 0.5), ("p90", 0.9))
        self.swe_trees = {}
        for label, alpha in quantiles:
            model = LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=n_estimators,
                max_depth=max_depth,
                num_leaves=num_leaves,
                learning_rate=0.08,
                min_child_samples=10,
                reg_alpha=0.5,
                reg_lambda=2.0,
                subsample=0.85,
                colsample_bytree=0.85,
                random_state=random_state,
                n_jobs=1,
                deterministic=True,
                verbose=-1,
            )
            model.fit(X_swe, swe_residuals)
            self.swe_trees[label] = _dump_lgbm_trees(model)

        # Stage 2: Condition SLR quantile models on predicted median SWE
        pred_swe_p50 = np.array(
            [
                max(
                    0.0,
                    phys_swe_p50[i]
                    + self.swe_blend_weight
                    * _eval_forest(self.swe_trees["p50"], X_swe[i], reduce="sum"),
                )
                for i in range(len(features))
            ],
            dtype=np.float64,
        )
        X_slr = np.vstack(
            [extract_slr_feature_vector(f, float(pred_swe_p50[i])) for i, f in enumerate(features)]
        )
        phys_slr = np.array(
            [_physics_conditioned_slr(f, float(pred_swe_p50[i])) for i, f in enumerate(features)],
            dtype=np.float64,
        )
        slr_residuals = y_slr - phys_slr

        self.slr_trees = {}
        for label, alpha in quantiles:
            model = LGBMRegressor(
                objective="quantile",
                alpha=alpha,
                n_estimators=n_estimators,
                max_depth=max_depth,
                num_leaves=num_leaves,
                learning_rate=0.08,
                min_child_samples=10,
                reg_alpha=0.5,
                reg_lambda=2.0,
                subsample=0.85,
                colsample_bytree=0.85,
                random_state=random_state,
                n_jobs=1,
                deterministic=True,
                verbose=-1,
            )
            model.fit(X_slr, slr_residuals)
            self.slr_trees[label] = _dump_lgbm_trees(model)

        # Calibrate portable scalar edge weights matching EdgeModelV3WeightsSchema
        nwp_p50_arr = np.array([f.nwp_p50_swe_mm for f in features], dtype=np.float64)
        nwp_spread_arr = np.array(
            [max(0.0, f.nwp_model_spread_mm) for f in features], dtype=np.float64
        )
        wind_align_pos = np.array(
            [max(0.0, f.windward_alignment) for f in features], dtype=np.float64
        )
        # Joint SWE bias + windward orographic gain: y_swe ~ nwp_p50 * (a + b * max(0, align))
        X_swe_edge = np.column_stack([nwp_p50_arr, nwp_p50_arr * wind_align_pos])
        swe_coef, *_ = np.linalg.lstsq(X_swe_edge, y_swe, rcond=None)
        bias_slope = float(np.clip(swe_coef[0], 0.75, 1.35))
        oro_gain = float(np.clip(swe_coef[1] / max(0.5, bias_slope), 0.0, 0.45))
        self.swe_bias_slope = round(bias_slope, 4)
        self.windward_orographic_gain = round(oro_gain, 4)

        spread_denom = float(np.mean(nwp_spread_arr))
        if spread_denom > 1e-6:
            rmse_swe = float(np.sqrt(np.mean((y_swe - pred_swe_p50) ** 2)))
            self.swe_spread_scale = round(float(np.clip(rmse_swe / spread_denom, 0.75, 1.50)), 4)

        wind_comp = np.array(
            [
                max(0.0, f.ridge_wind_kph - 18.0) * (1.0 + max(0.0, -f.temp_c) / 20.0)
                for f in features
            ],
            dtype=np.float64,
        )
        cold_adj = np.array(
            [-0.1 * min(0.0, max(-18.0, f.temp_c)) for f in features], dtype=np.float64
        )
        dgz_arr = np.array(
            [float(np.clip(f.dgz_fraction, 0.0, 1.0)) for f in features], dtype=np.float64
        )
        lake_arr = np.array(
            [float(np.clip(f.lake_effect_signal, 0.0, 1.0)) for f in features], dtype=np.float64
        )
        X_slr_edge = np.column_stack([np.ones(len(features)), dgz_arr, -wind_comp, lake_arr])
        slr_coef, *_ = np.linalg.lstsq(X_slr_edge, y_slr - cold_adj, rcond=None)
        self.slr_base = round(float(np.clip(slr_coef[0], 6.0, 14.0)), 4)
        self.slr_dgz_boost = round(float(np.clip(slr_coef[1], 0.0, 10.0)), 4)
        self.slr_wind_penalty = round(float(np.clip(slr_coef[2], 0.0, 0.25)), 4)
        self.slr_lake_effect_boost = round(float(np.clip(slr_coef[3], 0.0, 6.0)), 4)

        self.metadata = {
            **self.metadata,
            "nTrainSamples": len(features),
            "nEstimators": n_estimators,
            "maxDepth": max_depth,
        }
        return self

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "r2Key": self.r2_key,
            "sweFeatures": list(self.swe_features),
            "slrFeatures": list(self.slr_features),
            "sweTrees": self.swe_trees,
            "slrTrees": self.slr_trees,
            "sweBiasSlope": round(float(self.swe_bias_slope), 5),
            "sweSpreadScale": round(float(self.swe_spread_scale), 5),
            "slrBase": round(float(self.slr_base), 5),
            "slrDgzBoost": round(float(self.slr_dgz_boost), 5),
            "slrWindPenalty": round(float(self.slr_wind_penalty), 5),
            "slrLakeEffectBoost": round(float(self.slr_lake_effect_boost), 5),
            "windwardOrographicGain": round(float(self.windward_orographic_gain), 5),
            **({"mlp": self.mlp} if self.mlp is not None else {}),
            "calibration": {
                "sweBlendWeight": round(float(self.swe_blend_weight), 5),
                "slrBlendWeight": round(float(self.slr_blend_weight), 5),
                "sweCalibrationScale": round(float(self.swe_calibration_scale), 5),
                "slrSpreadJointScale": round(float(self.slr_spread_joint_scale), 5),
                "snowCalibrationScale": round(float(self.snow_calibration_scale), 5),
                "snowCalibrationOffsetCm": round(float(self.snow_calibration_offset_cm), 5),
            },
            "metadata": self.metadata,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> EdgeModelV3:
        if not isinstance(data, Mapping):
            raise ValueError("EdgeModelV3 payload must be a mapping")
        raw_cal = data.get("calibration")
        if raw_cal is not None and not isinstance(raw_cal, Mapping):
            raise ValueError("EdgeModelV3 'calibration' must be a mapping")
        cal: Mapping[str, Any] = raw_cal or {}

        swe_features = _require_exact_feature_names(
            data.get("sweFeatures", SWE_FEATURE_NAMES),
            SWE_FEATURE_NAMES,
            "EdgeModelV3 'sweFeatures'",
        )
        slr_features = _require_exact_feature_names(
            data.get("slrFeatures", SLR_FEATURE_NAMES),
            SLR_FEATURE_NAMES,
            "EdgeModelV3 'slrFeatures'",
        )

        raw_swe_trees = data.get("sweTrees")
        if raw_swe_trees is not None and not isinstance(raw_swe_trees, Mapping):
            raise ValueError("EdgeModelV3 'sweTrees' must be a mapping")
        swe_trees: dict[str, list[list[dict[str, Any]]]] = {}
        for q_key, trees in (raw_swe_trees or {}).items():
            swe_trees[str(q_key)] = _validate_forest(
                trees,
                n_features=len(swe_features),
                forest_label=f"sweTrees[{q_key!r}]",
            )

        raw_slr_trees = data.get("slrTrees")
        if raw_slr_trees is not None and not isinstance(raw_slr_trees, Mapping):
            raise ValueError("EdgeModelV3 'slrTrees' must be a mapping")
        slr_trees: dict[str, list[list[dict[str, Any]]]] = {}
        for q_key, trees in (raw_slr_trees or {}).items():
            slr_trees[str(q_key)] = _validate_forest(
                trees,
                n_features=len(slr_features),
                forest_label=f"slrTrees[{q_key!r}]",
            )

        # A forest set that is only partly present would make ``is_trained`` False and silently
        # downgrade every prediction to the physics prior.
        populated = [
            f"{block}[{q!r}]"
            for block, forests in (("sweTrees", swe_trees), ("slrTrees", slr_trees))
            for q in _QUANTILE_LABELS
            if forests.get(q)
        ]
        if populated and len(populated) != 2 * len(_QUANTILE_LABELS):
            raise ValueError(
                "EdgeModelV3 tree weights are incomplete: need non-empty p10/p50/p90 forests in "
                f"both 'sweTrees' and 'slrTrees', found only {populated}"
            )

        raw_mlp = data.get("mlp")
        if raw_mlp is not None and not isinstance(raw_mlp, Mapping):
            raise ValueError("EdgeModelV3 'mlp' must be a mapping")
        raw_meta = data.get("metadata")
        if raw_meta is not None and not isinstance(raw_meta, Mapping):
            raise ValueError("EdgeModelV3 'metadata' must be a mapping")

        return cls(
            version=str(data.get("version", "cirque-joint-quantile-v3")),
            r2_key=str(data.get("r2Key", DEFAULT_EDGE_R2_KEY)),
            swe_features=swe_features,
            slr_features=slr_features,
            swe_trees=swe_trees,
            slr_trees=slr_trees,
            swe_blend_weight=_require_finite_scalar(
                cal.get("sweBlendWeight", 0.65), "calibration.sweBlendWeight"
            ),
            slr_blend_weight=_require_finite_scalar(
                cal.get("slrBlendWeight", 0.70), "calibration.slrBlendWeight"
            ),
            swe_calibration_scale=_require_finite_scalar(
                cal.get("sweCalibrationScale", 1.0), "calibration.sweCalibrationScale"
            ),
            slr_spread_joint_scale=_require_finite_scalar(
                cal.get("slrSpreadJointScale", 0.78), "calibration.slrSpreadJointScale"
            ),
            snow_calibration_scale=_require_finite_scalar(
                cal.get("snowCalibrationScale", 1.0), "calibration.snowCalibrationScale"
            ),
            snow_calibration_offset_cm=_require_finite_scalar(
                cal.get("snowCalibrationOffsetCm", 0.0), "calibration.snowCalibrationOffsetCm"
            ),
            swe_bias_slope=_require_finite_scalar(data.get("sweBiasSlope", 1.04), "sweBiasSlope"),
            swe_spread_scale=_require_finite_scalar(
                data.get("sweSpreadScale", 1.15), "sweSpreadScale"
            ),
            slr_base=_require_finite_scalar(data.get("slrBase", 9.2), "slrBase"),
            slr_dgz_boost=_require_finite_scalar(data.get("slrDgzBoost", 5.8), "slrDgzBoost"),
            slr_wind_penalty=_require_finite_scalar(
                data.get("slrWindPenalty", 0.09), "slrWindPenalty"
            ),
            slr_lake_effect_boost=_require_finite_scalar(
                data.get("slrLakeEffectBoost", 2.4), "slrLakeEffectBoost"
            ),
            windward_orographic_gain=_require_finite_scalar(
                data.get("windwardOrographicGain", 0.18), "windwardOrographicGain"
            ),
            mlp=dict(data["mlp"]) if isinstance(data.get("mlp"), Mapping) else None,
            metadata=dict(data.get("metadata") or {}),
        )

    @classmethod
    def from_json_file(cls, path: Path | str) -> EdgeModelV3:
        target = Path(path)

        def _reject_constant(token: str) -> float:
            raise ValueError(f"non-finite JSON constant {token!r}")

        size_bytes = target.stat().st_size
        if size_bytes > MAX_EDGE_MODEL_FILE_BYTES:
            raise ValueError(
                f"EdgeModelV3 file {target} is {size_bytes} bytes, which exceeds the "
                f"{MAX_EDGE_MODEL_FILE_BYTES} byte limit"
            )
        try:
            raw = json.loads(target.read_text(encoding="utf-8"), parse_constant=_reject_constant)
        except ValueError as exc:
            raise ValueError(f"EdgeModelV3 file {target} is not valid JSON: {exc}") from exc
        try:
            return cls.from_dict(raw)
        except ValueError as exc:
            raise ValueError(f"Invalid EdgeModelV3 weights in {target}: {exc}") from exc


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _check_number_list(
    value: Any,
    label: str,
    *,
    length: int | None = None,
    min_length: int = 0,
    minimum: float | None = None,
    max_abs: float | None = MAX_EDGE_MLP_ABS_VALUE,
) -> list[float]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        raise ValueError(f"{label} must be a list of numbers")
    if length is not None and len(value) != length:
        raise ValueError(f"{label} must contain exactly {length} numbers, got {len(value)}")
    if len(value) < min_length:
        raise ValueError(f"{label} must contain at least {min_length} numbers, got {len(value)}")
    out: list[float] = []
    for i, item in enumerate(value):
        if not _is_number(item):
            raise ValueError(f"{label}[{i}] must be a number, got {item!r}")
        if not math.isfinite(item):
            raise ValueError(f"{label}[{i}] is not JSON compliant (non-finite value {item!r})")
        if minimum is not None and item < minimum:
            raise ValueError(f"{label}[{i}] must be >= {minimum}, got {item!r}")
        if max_abs is not None and abs(item) > max_abs:
            raise ValueError(f"{label}[{i}] magnitude must be <= {max_abs:g}, got {item!r}")
        out.append(float(item))
    return out


def _validate_edge_mlp_payload(mlp: Any) -> None:
    """Mirror ``QuantileMlpWeightsSchema`` plus the shape invariants its forward pass assumes.

    ``evaluateQuantileMlp`` indexes weights positionally without bounds checks, so a layer
    whose width disagrees with its neighbours yields NaN (or a silently-zero quantile head)
    at the edge instead of an error.
    """
    if not isinstance(mlp, Mapping):
        raise ValueError("mlp must be a mapping")
    _check_number_list(mlp.get("inputMean"), "mlp.inputMean", length=EDGE_MLP_INPUT_DIM)
    _check_number_list(
        mlp.get("inputStd"), "mlp.inputStd", length=EDGE_MLP_INPUT_DIM, minimum=0.0
    )
    offset = mlp.get("conformalOffsetCm")
    if not _is_number(offset):
        raise ValueError(f"mlp.conformalOffsetCm must be a number, got {offset!r}")
    if not math.isfinite(offset):
        raise ValueError(
            f"mlp.conformalOffsetCm is not JSON compliant (non-finite value {offset!r})"
        )
    if abs(offset) > MAX_EDGE_MLP_ABS_VALUE:
        raise ValueError(
            f"mlp.conformalOffsetCm magnitude must be <= {MAX_EDGE_MLP_ABS_VALUE:g}, "
            f"got {offset!r}"
        )

    layers = mlp.get("layers")
    if not isinstance(layers, Sequence) or isinstance(layers, (str, bytes)) or len(layers) < 2:
        raise ValueError("mlp.layers must be a list of at least 2 layers")
    if len(layers) > MAX_EDGE_MLP_LAYERS:
        raise ValueError(
            f"mlp.layers must contain at most {MAX_EDGE_MLP_LAYERS} layers, got {len(layers)}"
        )
    width = EDGE_MLP_INPUT_DIM
    n_params = 0
    for idx, layer in enumerate(layers):
        label = f"mlp.layers[{idx}]"
        if not isinstance(layer, Mapping):
            raise ValueError(f"{label} must be a mapping")
        bias = _check_number_list(layer.get("bias"), f"{label}.bias", min_length=1)
        weight = layer.get("weight")
        if not isinstance(weight, Sequence) or isinstance(weight, (str, bytes)):
            raise ValueError(f"{label}.weight must be a 2D list of numbers")
        if len(weight) != len(bias):
            raise ValueError(
                f"{label}.weight has {len(weight)} rows but {label}.bias has {len(bias)} values"
            )
        for r, row in enumerate(weight):
            _check_number_list(row, f"{label}.weight[{r}]", length=width)
        for ln_key in ("lnWeight", "lnBias"):
            if layer.get(ln_key) is not None:
                _check_number_list(layer[ln_key], f"{label}.{ln_key}", length=len(bias))
        n_params += len(bias) * (width + 1)
        if n_params > MAX_EDGE_MLP_PARAMS:
            raise ValueError(
                f"mlp exceeds the edge reader's limit of {MAX_EDGE_MLP_PARAMS} parameters "
                f"(reached {n_params} at {label})"
            )
        width = len(bias)
    if width != EDGE_MLP_OUTPUT_DIM:
        raise ValueError(
            f"mlp output layer must emit exactly {EDGE_MLP_OUTPUT_DIM} values "
            f"(p10/p50/p90 heads), got {width}"
        )

    mondrian = mlp.get("mondrianConformal")
    if mondrian is None:
        return
    if not isinstance(mondrian, Mapping):
        raise ValueError("mlp.mondrianConformal must be a mapping")
    feat_idx = mondrian.get("featureIndex")
    if (
        isinstance(feat_idx, bool)
        or not isinstance(feat_idx, int)
        or not 0 <= feat_idx < EDGE_MLP_INPUT_DIM
    ):
        raise ValueError(
            "mlp.mondrianConformal.featureIndex must be an int in "
            f"[0, {EDGE_MLP_INPUT_DIM - 1}], got {feat_idx!r}"
        )
    edges = _check_number_list(mondrian.get("binEdges"), "mlp.mondrianConformal.binEdges")
    if any(b < a for a, b in zip(edges, edges[1:], strict=False)):
        raise ValueError("mlp.mondrianConformal.binEdges must be sorted ascending")
    for key in ("lowerOffsetsCm", "upperOffsetsCm"):
        offsets = _check_number_list(
            mondrian.get(key), f"mlp.mondrianConformal.{key}", min_length=1
        )
        # One offset per regime: a shorter list makes the edge clamp every heavier storm into
        # the last surviving bin.
        if len(offsets) != len(edges) + 1:
            raise ValueError(
                f"mlp.mondrianConformal.{key} must have len(binEdges) + 1 ({len(edges) + 1}) "
                f"entries, got {len(offsets)}"
            )
    counts = mondrian.get("binCounts")
    if counts is not None:
        if not isinstance(counts, Sequence) or isinstance(counts, (str, bytes)):
            raise ValueError("mlp.mondrianConformal.binCounts must be a list of ints")
        for i, count in enumerate(counts):
            if isinstance(count, bool) or not isinstance(count, int) or count < 0:
                raise ValueError(
                    f"mlp.mondrianConformal.binCounts[{i}] must be a non-negative int, "
                    f"got {count!r}"
                )
    alpha = mondrian.get("alpha")
    if alpha is not None and (
        not _is_number(alpha) or not math.isfinite(alpha) or not 0.0 < alpha <= 1.0
    ):
        raise ValueError(f"mlp.mondrianConformal.alpha must be in (0, 1], got {alpha!r}")


def validate_edge_model_payload(payload: Any) -> None:
    """Apply the structural checks the TypeScript edge reader applies to a weights payload.

    Mirrors ``CirqueEdgeModelWeightsSchema`` in ``packages/weather-core/src/edge-ml.ts``. The
    edge loader swallows a failed parse and silently serves the next fallback model, so a
    payload that fails here would never be used in production. Raises ``ValueError`` naming
    the offending key.
    """
    if not isinstance(payload, Mapping):
        raise ValueError("Edge model payload must be a JSON object")
    version = payload.get("version")
    if not isinstance(version, str) or not version:
        raise ValueError(f"Edge model 'version' must be a non-empty string, got {version!r}")
    if len(version) > MAX_EDGE_VERSION_LENGTH:
        raise ValueError(
            f"Edge model 'version' must be at most {MAX_EDGE_VERSION_LENGTH} characters, "
            f"got {len(version)}"
        )
    if payload.get("sweFeatures") is not None:
        # The Worker assembles its 14 inputs positionally and rejects any other column order.
        _require_exact_feature_names(
            payload["sweFeatures"], SWE_FEATURE_NAMES, "Edge model 'sweFeatures'"
        )
    for key, strictly_positive in (
        ("sweBiasSlope", True),
        ("sweSpreadScale", True),
        ("slrBase", True),
        ("slrDgzBoost", False),
        ("slrWindPenalty", False),
        ("slrLakeEffectBoost", False),
        ("windwardOrographicGain", False),
    ):
        value = payload.get(key)
        if not _is_number(value):
            raise ValueError(f"Edge model '{key}' must be a number, got {value!r}")
        if not math.isfinite(value):
            raise ValueError(
                f"Edge model '{key}' is not JSON compliant (non-finite value {value!r})"
            )
        if strictly_positive and value <= 0:
            raise ValueError(f"Edge model '{key}' must be > 0, got {value!r}")
        if not strictly_positive and value < 0:
            raise ValueError(f"Edge model '{key}' must be >= 0, got {value!r}")
        if value > MAX_EDGE_SCALAR_WEIGHT:
            raise ValueError(
                f"Edge model '{key}' must be <= {MAX_EDGE_SCALAR_WEIGHT:g}, got {value!r}"
            )
    if payload.get("mlp") is not None:
        _validate_edge_mlp_payload(payload["mlp"])


def export_edge_model_v3(
    output_path: Path | str,
    model: EdgeModelV3 | None = None,
    *,
    max_bytes: int = MAX_EDGE_MODEL_BYTES,
) -> Path:
    """Serialize EdgeModelV3 to compact JSON (< 400 KB) for Cloudflare R2 edge deployment.

    The payload is validated against the edge reader's schema and round-tripped through
    ``EdgeModelV3.from_dict`` before anything touches disk, then written atomically; a failed
    export leaves any existing file at ``output_path`` untouched.
    """
    out = Path(output_path)
    target = model if model is not None else EdgeModelV3()
    document = target.to_dict()
    validate_edge_model_payload(document)
    payload = json.dumps(
        document,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    )
    size_bytes = len(payload.encode("utf-8"))
    if size_bytes > max_bytes:
        raise ValueError(
            f"Exported EdgeModelV3 JSON ({size_bytes} bytes) exceeds {max_bytes} byte limit"
        )
    try:
        EdgeModelV3.from_dict(json.loads(payload))
    except ValueError as exc:
        raise ValueError(f"Refusing to export EdgeModelV3 that cannot be reloaded: {exc}") from exc
    atomic_write_text(out, payload)
    return out


def predict_joint_quantile_snow(
    features: JointQuantileFeatures | Mapping[str, float],
    weights: EdgeModelV3 | None = None,
) -> JointQuantilePrediction:
    """Predict calibrated monotonic SWE, conditioned SLR, and snowfall quantiles (p10/p50/p90)."""
    feat = _coerce_features(features)
    model = weights
    # Validate up front: the physics priors clamp with max()/min(), which would otherwise turn
    # a NaN ensemble input into a confident "0 cm" forecast.
    extract_swe_feature_vector(feat)

    phys_swe_p10, phys_swe_p50, phys_swe_p90 = _physics_swe_quantiles(feat)
    if model is not None and model.is_trained and phys_swe_p90 > 0.0:
        x_swe = extract_swe_feature_vector(feat)
        w_swe = max(0.0, min(1.0, model.swe_blend_weight))
        scale_swe = max(0.5, model.swe_calibration_scale)
        res_p10 = _eval_forest(model.swe_trees["p10"], x_swe, reduce="sum")
        res_p50 = _eval_forest(model.swe_trees["p50"], x_swe, reduce="sum")
        res_p90 = _eval_forest(model.swe_trees["p90"], x_swe, reduce="sum")

        raw_swe_p10 = max(0.0, (phys_swe_p10 + w_swe * res_p10) * scale_swe)
        raw_swe_p50 = max(0.0, (phys_swe_p50 + w_swe * res_p50) * scale_swe)
        raw_swe_p90 = max(0.0, (phys_swe_p90 + w_swe * res_p90) * scale_swe)
        swe_p10, swe_p50, swe_p90 = sorted((raw_swe_p10, raw_swe_p50, raw_swe_p90))
    else:
        swe_p10, swe_p50, swe_p90 = phys_swe_p10, phys_swe_p50, phys_swe_p90

    # Jointly condition SLR on predicted SWE quantiles, DGZ fraction, lake effect, and wind scour
    slr_phys_at_p50 = _physics_conditioned_slr(feat, swe_p50)
    if slr_phys_at_p50 <= 0.0:
        return JointQuantilePrediction(
            swe_p10_mm=round(swe_p10, 3),
            swe_p50_mm=round(swe_p50, 3),
            swe_p90_mm=round(swe_p90, 3),
            slr_p10=0.0,
            slr_p50=0.0,
            slr_p90=0.0,
            snow_p10_cm=0.0,
            snow_p50_cm=0.0,
            snow_p90_cm=0.0,
        )

    joint_scale = model.slr_spread_joint_scale if model is not None else 0.78
    lake = max(0.0, min(1.0, feat.lake_effect_signal))
    wind = max(0.0, feat.ridge_wind_kph)
    rel_slr_spread = (0.11 + 0.05 * lake + 0.04 * min(1.5, wind / 60.0)) * joint_scale
    half_slr_span = max(0.8, slr_phys_at_p50 * rel_slr_spread)

    # Conditioning at the quantile SWE endpoints accounts for SWE-driven overburden settling
    slr_phys_low_swe = _physics_conditioned_slr(feat, swe_p10)
    slr_phys_high_swe = _physics_conditioned_slr(feat, swe_p90)
    phys_slr_p10 = max(1.0, min(slr_phys_at_p50, slr_phys_high_swe) - half_slr_span)
    phys_slr_p90 = min(26.0, max(slr_phys_at_p50, slr_phys_low_swe) + half_slr_span)

    if model is not None and model.is_trained:
        w_slr = max(0.0, min(1.0, model.slr_blend_weight))
        x_slr_10 = extract_slr_feature_vector(feat, swe_p10)
        x_slr_50 = extract_slr_feature_vector(feat, swe_p50)
        x_slr_90 = extract_slr_feature_vector(feat, swe_p90)

        cand_10 = float(
            np.clip(
                phys_slr_p10 + w_slr * _eval_forest(model.slr_trees["p10"], x_slr_10, reduce="sum"),
                1.0,
                26.0,
            )
        )
        cand_50 = float(
            np.clip(
                slr_phys_at_p50
                + w_slr * _eval_forest(model.slr_trees["p50"], x_slr_50, reduce="sum"),
                1.0,
                26.0,
            )
        )
        cand_90 = float(
            np.clip(
                phys_slr_p90 + w_slr * _eval_forest(model.slr_trees["p90"], x_slr_90, reduce="sum"),
                1.0,
                26.0,
            )
        )
        slr_p10, slr_p50, slr_p90 = sorted((cand_10, cand_50, cand_90))
    else:
        slr_p10, slr_p50, slr_p90 = sorted((phys_slr_p10, slr_phys_at_p50, phys_slr_p90))

    cal_scale = model.snow_calibration_scale if model is not None else 1.0
    cal_offset = model.snow_calibration_offset_cm if (model is not None and swe_p50 > 0.05) else 0.0

    raw_snow_10 = max(0.0, cal_scale * ((swe_p10 * slr_p10) / 10.0) + cal_offset)
    raw_snow_50 = max(0.0, cal_scale * ((swe_p50 * slr_p50) / 10.0) + cal_offset)
    raw_snow_90 = max(0.0, cal_scale * ((swe_p90 * slr_p90) / 10.0) + cal_offset)
    snow_p10, snow_p50, snow_p90 = sorted((raw_snow_10, raw_snow_50, raw_snow_90))

    # Round and preserve non-decreasing invariant after rounding
    s_swe_10 = round(swe_p10, 3)
    s_swe_50 = max(s_swe_10, round(swe_p50, 3))
    s_swe_90 = max(s_swe_50, round(swe_p90, 3))

    s_slr_10 = round(slr_p10, 2)
    s_slr_50 = max(s_slr_10, round(slr_p50, 2))
    s_slr_90 = max(s_slr_50, round(slr_p90, 2))

    s_snow_10 = round(snow_p10, 2)
    s_snow_50 = max(s_snow_10, round(snow_p50, 2))
    s_snow_90 = max(s_snow_50, round(snow_p90, 2))

    return JointQuantilePrediction(
        swe_p10_mm=s_swe_10,
        swe_p50_mm=s_swe_50,
        swe_p90_mm=s_swe_90,
        slr_p10=s_slr_10,
        slr_p50=s_slr_50,
        slr_p90=s_slr_90,
        snow_p10_cm=s_snow_10,
        snow_p50_cm=s_snow_50,
        snow_p90_cm=s_snow_90,
    )


def _extract_record_field(rec: Mapping[str, Any] | Any, *keys: str) -> float:
    for key in keys:
        if isinstance(rec, Mapping):
            if key in rec and rec[key] is not None:
                return float(rec[key])
        elif hasattr(rec, key):
            val = getattr(rec, key)
            if val is not None:
                return float(val)
    raise KeyError(f"Record missing required keys {keys}")


def _optional_record_field(rec: Mapping[str, Any] | Any, *keys: str) -> float | None:
    for key in keys:
        if isinstance(rec, Mapping):
            if key in rec and rec[key] is not None:
                return float(rec[key])
        elif hasattr(rec, key):
            val = getattr(rec, key)
            if val is not None:
                return float(val)
    return None


def _exceedance_prob(p10: float, p50: float, p90: float, threshold_cm: float) -> float:
    if not (math.isfinite(p10) and math.isfinite(p50) and math.isfinite(p90)):
        # max(0.5, nan) is 0.5: a NaN bound would otherwise give a plausible-looking probability.
        raise ValueError(
            f"Exceedance probability needs finite quantiles, got p10={p10!r}, p50={p50!r}, "
            f"p90={p90!r}"
        )
    width = p90 - p10
    if width <= 1e-4:
        return 1.0 if p50 >= threshold_cm else 0.0
    sigma = max(0.5, width / 2.563103)
    return float(1.0 - norm.cdf((threshold_cm - p50) / sigma))


def evaluate_probabilistic_skill(
    records: Sequence[Mapping[str, Any] | ProbabilisticEvalRecord | Any],
) -> ProbabilisticSkillReport:
    """Compute MAE, RMSE, Bias, quantile pinball CRPS, Brier (6in/12in), and 80% coverage."""
    if not records:
        raise ValueError("Cannot evaluate probabilistic skill on empty records")

    obs = np.array(
        [_extract_record_field(r, "observed_snow_cm", "obs_snow_cm", "y_true") for r in records],
        dtype=np.float64,
    )
    p10 = np.array(
        [_extract_record_field(r, "snow_p10_cm", "p10_cm", "p10") for r in records],
        dtype=np.float64,
    )
    p50 = np.array(
        [_extract_record_field(r, "snow_p50_cm", "p50_cm", "p50") for r in records],
        dtype=np.float64,
    )
    p90 = np.array(
        [_extract_record_field(r, "snow_p90_cm", "p90_cm", "p90") for r in records],
        dtype=np.float64,
    )

    for name, arr in (("observed", obs), ("p10", p10), ("p50", p50), ("p90", p90)):
        if not np.all(np.isfinite(arr)):
            bad = int(np.flatnonzero(~np.isfinite(arr))[0])
            raise ValueError(
                f"Cannot evaluate probabilistic skill: {name} snow value at record {bad} is "
                "not finite"
            )

    p_6in = np.empty(len(records), dtype=np.float64)
    p_12in = np.empty(len(records), dtype=np.float64)
    for i, rec in enumerate(records):
        opt_6 = _optional_record_field(rec, "prob_6in", "prob_15cm")
        opt_12 = _optional_record_field(rec, "prob_12in", "prob_30cm")
        p_6in[i] = (
            float(np.clip(opt_6, 0.0, 1.0))
            if opt_6 is not None
            else _exceedance_prob(float(p10[i]), float(p50[i]), float(p90[i]), THRESHOLD_6IN_CM)
        )
        p_12in[i] = (
            float(np.clip(opt_12, 0.0, 1.0))
            if opt_12 is not None
            else _exceedance_prob(float(p10[i]), float(p50[i]), float(p90[i]), THRESHOLD_12IN_CM)
        )

    coverage_80 = float(np.mean((obs >= p10 - 1e-9) & (obs <= p90 + 1e-9)))

    return ProbabilisticSkillReport(
        mae_cm=mae(obs, p50),
        rmse_cm=rmse(obs, p50),
        bias_cm=bias_error(obs, p50),
        crps_cm=crps_quantiles(obs, p10, p50, p90),
        brier_6in=brier_score_threshold(obs, p_6in, threshold_cm=THRESHOLD_6IN_CM),
        brier_12in=brier_score_threshold(obs, p_12in, threshold_cm=THRESHOLD_12IN_CM),
        coverage_80pct=round(coverage_80, 4),
    )
