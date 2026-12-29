#!/usr/bin/env python3
"""Colab GPU trainer & causal walk-forward backtester for Cirque-3.3-Global / MH.

Aligned with ``cirque#555`` (terrain-cleared upper-air inversion lapse rate & real 700 hPa
synoptic Edge ML input) and ``cirque#559`` (column-aware DGZ & Arctic cold-crystal compaction,
warm-nose riming suppression, windward/leeward sub-grid orographics, continuous ridge wind
scour, frontal-passage phase-consistent aggregation, NRCS-style SNOTEL ultrasonic SNWD
despiking, proper Winkler80/CRPS/MAE scoring, and strictly causal online calibration replay).

Importing this module never shells out to pip, touches the network, or changes directories so
offline unit tests in ``apps/engine/tests/`` can exercise every physics, QC, backtest, and
export helper directly.
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import os
import random
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.model_selection import GroupKFold

# Allow running directly as `python apps/engine/scripts/colab_train_global_v33.py`
# without pre-setting PYTHONPATH.
_ENGINE_SRC = Path(__file__).resolve().parents[1] / "src"
if _ENGINE_SRC.is_dir() and str(_ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(_ENGINE_SRC))

from cirque_engine.eval.metrics import (  # noqa: E402
    bias_error,
    brier_score_threshold,
    crps_quantiles,
    mae,
    rmse,
)
from cirque_engine.ml import scientific_eval as se  # noqa: E402
from cirque_engine.ml.joint_quantile import (  # noqa: E402
    SWE_FEATURE_NAMES,
    THRESHOLD_6IN_CM,
    THRESHOLD_12IN_CM,
    conformal_rank,
    validate_edge_model_payload,
)
from cirque_engine.ml.tracking import atomic_write_text  # noqa: E402
from cirque_engine.physics.elevation import wet_bulb_temp_c  # noqa: E402

# --------------------------------------------------------------------------------------
# Model & physics constants (synced with packages/weather-core/src/{edge-ml,physics,snotel,
# calibration,backtest}.ts)
# --------------------------------------------------------------------------------------

MODEL_VERSION_GLOBAL = "cirque-3.3-global"
MODEL_VERSION_MH = "cirque-3.3-global-mh"
PHYSICS_REVISION = "cirque-555+559"
MH_HORIZONS: tuple[int, ...] = (24, 48, 72)
DEFAULT_SEEDS: tuple[int, ...] = (42, 108, 208, 314, 512, 777, 1024)
MAX_EDGE_MODEL_BYTES = 300 * 1024
STORM_GAP_HOURS = 72.0

# Default scalar fallback weights matching DEFAULT_CIRQUE_EDGE_MODEL in edge-ml.ts.
DEFAULT_SCALAR_WEIGHTS: dict[str, float] = {
    "sweBiasSlope": 1.04,
    "sweSpreadScale": 1.15,
    "slrBase": 9.2,
    "slrDgzBoost": 5.8,
    "slrWindPenalty": 0.09,
    "slrLakeEffectBoost": 2.4,
    "windwardOrographicGain": 0.18,
}

# Upper-air pressure-level altitudes (m MSL) & terrain clearance (cirque#555).
PRESSURE_850MB_STANDARD_M = 1460.0
PRESSURE_700MB_STANDARD_M = 3010.0
UPPER_AIR_CLEARANCE_M = 100.0
BASE_MELTING_LAYER_M = 120.0

# SNOTEL ultrasonic SNWD despiking constants (cirque#559 snotel.ts).
DEFAULT_BOUNDARY_TOLERANCE_MS = 3 * 3600_000
MAX_INTERIOR_SPIKE_SPAN_MS = 6 * 3600_000
MAX_EDGE_SPIKE_SPAN_MS = 2 * 3600_000
INTERIOR_SPIKE_DEVIATION_CM = 25.0
INTERIOR_NEIGHBOR_CONSISTENCY_CM = 15.0
EDGE_SPIKE_DEVIATION_CM = 35.0
EDGE_NEIGHBOR_CONSISTENCY_CM = 10.0
AWDB_SENTINEL_FLOOR = -99.0

# Online empirical-Bayes calibration constants (cirque#559 calibration.ts).
DAY_MS = 24 * 3600_000
SNOW_EVENT_THRESHOLD_CM = 1.5
SNOW_DAY_THRESHOLD_CM = 2.5
DRY_EVENT_WEIGHT = 0.2
BIAS_PRIOR_PSEUDO_CM = 25.0
BIAS_SHRINKAGE_K = 10.0
SPREAD_SHRINKAGE_K = 12.0
MIN_BIAS_MULTIPLIER = 0.75
MAX_BIAS_MULTIPLIER = 1.30
MIN_SPREAD_SCALE = 0.75
MAX_SPREAD_SCALE = 1.45

# Teacher feature columns appended after SWE_FEATURE_NAMES (14 -> 25 features).
V33_TEACHER_EXTRA_FEATURES: tuple[str, ...] = (
    "wet_bulb_c",
    "snow_fraction",
    "column_dgz_eff",
    "warm_nose_penalty",
    "cold_column_penalty",
    "learned_slr_v33",
    "physics_snow_cm",
    "orographic_gradient_per_km",
    "ridge_scour_factor",
    "horizon_hours",
    "lapse_rate_c_per_km",
)

V33_TEACHER_FEATURE_NAMES: tuple[str, ...] = (
    *SWE_FEATURE_NAMES,
    *V33_TEACHER_EXTRA_FEATURES,
)


def _clamp(value: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, value))


def _finite_or(value: Any, fallback: float) -> float:
    if isinstance(value, bool) or value is None:
        return fallback
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    return parsed if math.isfinite(parsed) else fallback


# --------------------------------------------------------------------------------------
# 1. NRCS-style SNOTEL ultrasonic SNWD despiking & QC (cirque#559 parity)
# --------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class SnotelPoint:
    """Timestamped SNOTEL reading (ms since epoch, metric value)."""

    timestamp_ms: int
    value: float


def despike_snow_depth_series(series: Sequence[SnotelPoint]) -> list[SnotelPoint]:
    """Reject isolated single-sample ultrasonic SNWD glitches without distorting storm ramps.

    Mirrors ``despikeSnowDepthSeries`` in ``packages/weather-core/src/snotel.ts``:
    - Preserves series with fewer than 3 readings untouched.
    - Drops interior spikes (> 25 cm from both neighbors within <= 6 h when neighbors agree
      within <= 15 cm).
    - Drops leading/trailing boundary dropouts (> 35 cm jump within <= 2 h when the next
      pair agrees within <= 10 cm over <= 6 h).
    """
    n = len(series)
    if n < 3:
        return list(series)

    kept: list[SnotelPoint] = []
    for i, curr in enumerate(series):
        if 0 < i < n - 1:
            prev = series[i - 1]
            nxt = series[i + 1]
            dt_prev = curr.timestamp_ms - prev.timestamp_ms
            dt_next = nxt.timestamp_ms - curr.timestamp_ms
            if (
                0 < dt_prev <= MAX_INTERIOR_SPIKE_SPAN_MS
                and 0 < dt_next <= MAX_INTERIOR_SPIKE_SPAN_MS
                and abs(curr.value - prev.value) > INTERIOR_SPIKE_DEVIATION_CM
                and abs(curr.value - nxt.value) > INTERIOR_SPIKE_DEVIATION_CM
                and abs(nxt.value - prev.value) <= INTERIOR_NEIGHBOR_CONSISTENCY_CM
            ):
                continue
        elif i == 0:
            nxt = series[1]
            nxt2 = series[2]
            dt1 = nxt.timestamp_ms - curr.timestamp_ms
            dt2 = nxt2.timestamp_ms - nxt.timestamp_ms
            if (
                0 < dt1 <= MAX_EDGE_SPIKE_SPAN_MS
                and 0 < dt2 <= MAX_INTERIOR_SPIKE_SPAN_MS
                and abs(curr.value - nxt.value) > EDGE_SPIKE_DEVIATION_CM
                and abs(nxt2.value - nxt.value) <= EDGE_NEIGHBOR_CONSISTENCY_CM
            ):
                continue
        else:
            prev = series[i - 1]
            prev2 = series[i - 2]
            dt1 = curr.timestamp_ms - prev.timestamp_ms
            dt2 = prev.timestamp_ms - prev2.timestamp_ms
            if (
                0 < dt1 <= MAX_EDGE_SPIKE_SPAN_MS
                and 0 < dt2 <= MAX_INTERIOR_SPIKE_SPAN_MS
                and abs(curr.value - prev.value) > EDGE_SPIKE_DEVIATION_CM
                and abs(prev.value - prev2.value) <= EDGE_NEIGHBOR_CONSISTENCY_CM
            ):
                continue
        kept.append(curr)
    return kept


def find_nearest_series_value(
    series: Sequence[SnotelPoint],
    target_ms: int,
    max_offset_ms: int = DEFAULT_BOUNDARY_TOLERANCE_MS,
) -> SnotelPoint | None:
    """Return the point closest to ``target_ms`` within ``max_offset_ms``."""
    best: SnotelPoint | None = None
    best_diff = math.inf
    for pt in series:
        diff = abs(pt.timestamp_ms - target_ms)
        if diff <= max_offset_ms and diff < best_diff:
            best = pt
            best_diff = diff
    return best


def compute_window_depth_delta_cm(
    snwd_cm: Sequence[SnotelPoint],
    window_start_ms: int,
    window_end_ms: int,
    *,
    max_offset_ms: int = DEFAULT_BOUNDARY_TOLERANCE_MS,
) -> float | None:
    """Compute non-negative snow depth change (cm) on despiked SNOTEL depth telemetry."""
    if window_end_ms <= window_start_ms:
        return None
    cleaned = despike_snow_depth_series(snwd_cm)
    start_pt = find_nearest_series_value(cleaned, window_start_ms, max_offset_ms)
    end_pt = find_nearest_series_value(cleaned, window_end_ms, max_offset_ms)
    if start_pt is None or end_pt is None or end_pt.timestamp_ms <= start_pt.timestamp_ms:
        return None
    return round(max(0.0, end_pt.value - start_pt.value), 2)


def compute_window_swe_delta_mm(
    wteq_mm: Sequence[SnotelPoint],
    window_start_ms: int,
    window_end_ms: int,
    *,
    max_offset_ms: int = DEFAULT_BOUNDARY_TOLERANCE_MS,
) -> float | None:
    """Compute non-negative snow water equivalent (SWE) gain (mm) over a window."""
    if window_end_ms <= window_start_ms:
        return None
    start_pt = find_nearest_series_value(wteq_mm, window_start_ms, max_offset_ms)
    end_pt = find_nearest_series_value(wteq_mm, window_end_ms, max_offset_ms)
    if start_pt is None or end_pt is None or end_pt.timestamp_ms <= start_pt.timestamp_ms:
        return None
    return round(max(0.0, end_pt.value - start_pt.value), 2)


def filter_snotel_qc_rows(
    rows: Sequence[Mapping[str, Any]],
    *,
    max_snow_cm: float = 250.0,
    max_swe_mm: float = 350.0,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Apply NRCS SNOTEL sentinel + SLR consistency QC and return ``(clean_rows, stats)``.

    Removes AWDB missing-data sentinels (``<= -99``), non-finite targets, physically
    impossible daily jumps, and storm rows with implausible SLR outside ``[3.0, 30.0]`` when
    both ``obs_swe_mm >= 2.0`` and ``obs_snow_cm >= 1.5``.
    """
    bounds = se.SNOTEL_QC_BOUNDS
    stats = {
        "input_rows": len(rows),
        "dropped_nonfinite_or_sentinel": 0,
        "dropped_out_of_range": 0,
        "dropped_slr_qc": 0,
        "kept_rows": 0,
    }
    clean: list[dict[str, Any]] = []
    for raw in rows:
        snow = _finite_or(raw.get("obs_snow_cm"), math.nan)
        temp = _finite_or(raw.get("temp_c"), math.nan)
        swe = _finite_or(raw.get("obs_swe_mm"), math.nan) if "obs_swe_mm" in raw else None

        if not (math.isfinite(snow) and math.isfinite(temp)):
            stats["dropped_nonfinite_or_sentinel"] += 1
            continue
        if snow <= AWDB_SENTINEL_FLOOR or temp <= AWDB_SENTINEL_FLOOR:
            stats["dropped_nonfinite_or_sentinel"] += 1
            continue
        if swe is not None and (not math.isfinite(swe) or swe <= AWDB_SENTINEL_FLOOR):
            stats["dropped_nonfinite_or_sentinel"] += 1
            continue
        if snow < 0.0 or snow > max_snow_cm or temp < -60.0 or temp > 40.0:
            stats["dropped_out_of_range"] += 1
            continue
        if swe is not None and (swe < 0.0 or swe > max_swe_mm):
            stats["dropped_out_of_range"] += 1
            continue
        if (
            swe is not None
            and swe >= bounds["min_delta_swe_mm"]
            and snow >= bounds["min_delta_snow_cm"]
        ):
            implied_slr = (snow * 10.0) / swe
            if not (bounds["min_slr"] <= implied_slr <= bounds["max_slr"]):
                stats["dropped_slr_qc"] += 1
                continue
        clean.append(dict(raw))

    stats["kept_rows"] = len(clean)
    return clean, stats


# --------------------------------------------------------------------------------------
# 2. cirque#555 + cirque#559 column-aware physics & frontal feature aggregation
# --------------------------------------------------------------------------------------


def compute_snow_fraction(wet_bulb_c: float) -> float:
    """Smooth logistic rain/snow partitioning centered at Tw = 0.8 C (physics.ts parity)."""
    if not math.isfinite(wet_bulb_c):
        return 0.0
    if wet_bulb_c <= -0.8:
        return 1.0
    if wet_bulb_c >= 2.8:
        return 0.0
    return _clamp(1.0 / (1.0 + math.exp((wet_bulb_c - 0.8) / 0.45)), 0.0, 1.0)


def resolve_temp_700mb_c(
    temp_700mb_c: float | None,
    temp_c: float,
    elevation_m: float = 2500.0,
) -> float:
    """Return real 700 hPa air temperature when finite, else standard lapse fallback (#555)."""
    if (
        temp_700mb_c is not None
        and not isinstance(temp_700mb_c, bool)
        and math.isfinite(float(temp_700mb_c))
    ):
        return _clamp(float(temp_700mb_c), -150.0, 150.0)
    return float(temp_c) - 6.2 * max(0.0, 3.01 - float(elevation_m) / 1000.0)


def compute_effective_lapse_rate_c_per_km(
    grid_temp_c: float,
    rh_pct: float,
    precip_mm: float,
    *,
    wind_kph: float | None = None,
    temp_850mb_c: float | None = None,
    temp_700mb_c: float | None = None,
    grid_elev_m: float | None = None,
) -> tuple[float, bool]:
    """Compute effective lapse rate (C/km, negative for cooling) and inversion flag (#555).

    Pressure levels below or within 100 m of ``grid_elev_m`` are ignored so high-elevation
    resorts do not trigger false inversions from subterranean 850 hPa / 700 hPa levels.
    """
    is_moist = precip_mm > 0.1 or rh_pct >= 85.0
    base_lapse = -5.9 if is_moist else -6.8
    elev = (
        float(grid_elev_m)
        if grid_elev_m is not None
        and not isinstance(grid_elev_m, bool)
        and math.isfinite(float(grid_elev_m))
        else None
    )

    upper_candidates: list[float] = []
    if (
        temp_850mb_c is not None
        and not isinstance(temp_850mb_c, bool)
        and math.isfinite(float(temp_850mb_c))
        and (elev is None or elev + UPPER_AIR_CLEARANCE_M < PRESSURE_850MB_STANDARD_M)
    ):
        upper_candidates.append(float(temp_850mb_c))
    if (
        temp_700mb_c is not None
        and not isinstance(temp_700mb_c, bool)
        and math.isfinite(float(temp_700mb_c))
        and (elev is None or elev + UPPER_AIR_CLEARANCE_M < PRESSURE_700MB_STANDARD_M)
    ):
        upper_candidates.append(float(temp_700mb_c))

    inversion_strength = max(0.0, max(upper_candidates) - grid_temp_c) if upper_candidates else 0.0
    if inversion_strength > 0.0 and precip_mm <= 0.2:
        inverted = _clamp(base_lapse + inversion_strength * 1.8, base_lapse, 3.5)
        return round(inverted, 2), True

    if (
        wind_kph is not None
        and not isinstance(wind_kph, bool)
        and math.isfinite(float(wind_kph))
        and float(wind_kph) < 15.0
        and precip_mm <= 0.1
        and grid_temp_c <= 0.0
    ):
        calm_factor = _clamp((15.0 - float(wind_kph)) / 15.0, 0.0, 1.0)
        damped = base_lapse * (1.0 - 0.65 * calm_factor)
        return round(damped, 2), calm_factor >= 0.35

    return base_lapse, False


def compute_column_dgz_and_penalties(
    temp_c: float,
    temp_700mb_c: float | None,
    rh_pct: float,
    elevation_m: float,
) -> tuple[float, float, float]:
    """Return ``(effective_dgz, warm_nose_penalty, cold_column_penalty)`` (#559 physics.ts)."""
    surface_dgz = math.exp(-(((temp_c + 14.0) / 4.5) ** 2))
    effective_dgz = surface_dgz
    warm_nose_penalty = 0.0

    t700_usable = (
        float(temp_700mb_c)
        if temp_700mb_c is not None
        and not isinstance(temp_700mb_c, bool)
        and math.isfinite(float(temp_700mb_c))
        and elevation_m - 150.0 <= PRESSURE_700MB_STANDARD_M
        else None
    )
    if t700_usable is not None:
        aloft_dgz = math.exp(-(((t700_usable + 14.0) / 4.5) ** 2))
        moisture_gate = _clamp((rh_pct - 55.0) / 35.0, 0.25, 1.0)
        sub_cloud_gate = _clamp((1.0 - temp_c) / 3.0, 0.0, 1.0)
        aloft_contrib = aloft_dgz * moisture_gate * sub_cloud_gate
        if aloft_contrib > surface_dgz:
            effective_dgz = 0.45 * surface_dgz + 0.55 * aloft_contrib
        if t700_usable > temp_c + 2.0 and t700_usable > -6.0:
            warm_nose_penalty = _clamp((t700_usable - max(-6.0, temp_c + 2.0)) * 0.45, 0.0, 2.5)

    cold_column_penalty = 0.24 * min(20.0, -18.0 - temp_c) if temp_c < -18.0 else 0.0
    return effective_dgz, warm_nose_penalty, cold_column_penalty


def compute_learned_slr_v33(
    temp_c: float,
    wind_kph: float,
    rh_pct: float,
    elevation_m: float,
    precip_mm: float,
    snow_fraction: float,
    *,
    temp_700mb_c: float | None = None,
) -> float:
    """Column-aware SLR mirroring ``computeLearnedSlr`` in ``packages/weather-core/src/physics.ts``.

    Captures aloft 700 hPa dendritic feeder-cloud enhancement, warm-nose riming suppression,
    and Arctic cold-column crystal compaction below -18 C.
    """
    if not math.isfinite(snow_fraction) or snow_fraction <= 0.05 or not math.isfinite(temp_c):
        return 0.0

    wind = max(0.0, _finite_or(wind_kph, 0.0))
    rh = _finite_or(rh_pct, 75.0)
    elev = _finite_or(elevation_m, 2000.0)
    precip = max(0.0, _finite_or(precip_mm, 0.0))
    sf = _clamp(snow_fraction, 0.0, 1.0)

    tw_c = wet_bulb_temp_c(temp_c, _clamp(rh, 5.0, 100.0))
    eff_dgz, warm_nose_pen, cold_col_pen = compute_column_dgz_and_penalties(
        temp_c, temp_700mb_c, rh, elev
    )

    dendritic_term = 6.4 * eff_dgz
    cold_term = -0.14 * min(0.0, max(-18.0, temp_c)) + -0.08 * min(0.0, max(-18.0, tw_c))
    wind_compaction = max(0.0, wind - 18.0) * (1.0 + max(0.0, -max(-22.0, temp_c)) / 20.0)
    wind_penalty = 0.08 * wind_compaction
    dewpoint_depression = max(0.0, (100.0 - _clamp(rh, 10.0, 100.0)) / 5.0)
    depression_penalty = 0.12 * dewpoint_depression
    rh_term = 0.026 * (_clamp(rh, 30.0, 100.0) - 75.0)
    elev_term = 0.55 * (elev / 1000.0 - 2.0)
    rate_penalty = 0.18 * max(0.0, precip - 2.0)

    raw_slr = (
        8.6
        + dendritic_term
        + cold_term
        - cold_col_pen
        - warm_nose_pen
        - wind_penalty
        - depression_penalty
        + rh_term
        + elev_term
        - rate_penalty
    )
    phase_adjusted = raw_slr * (0.45 + 0.55 * sf)
    return round(_clamp(phase_adjusted, 4.5, 22.0), 1)


def compute_orographic_gradient_per_km(
    wind_kph: float,
    windward_alignment: float,
    slope_deg: float = 20.0,
) -> float:
    """Windward upslope / leeward rain-shadow sub-grid elevation precip gradient (/km, #559)."""
    if not math.isfinite(wind_kph) or wind_kph <= 5.0:
        return 0.15
    align = _clamp(_finite_or(windward_alignment, 0.0), -1.0, 1.0)
    slope_norm = min(1.0, _clamp(_finite_or(slope_deg, 20.0), 0.0, 45.0) / 35.0)
    wind_norm = _clamp(wind_kph / 55.0, 0.0, 1.0)
    return _clamp(0.15 + 0.18 * align * slope_norm * wind_norm, 0.03, 0.35)


def compute_orographic_precip_mm(
    grid_precip_mm: float,
    grid_elev_m: float,
    band_elev_m: float,
    *,
    wind_kph: float | None = None,
    windward_alignment: float | None = None,
    slope_deg: float = 20.0,
) -> float:
    """Sub-grid orographic precip scaling with zero double-counting at deltaKm == 0 (#559)."""
    if not math.isfinite(grid_precip_mm) or grid_precip_mm <= 0.0:
        return 0.0
    delta_km = _finite_or(band_elev_m - grid_elev_m, 0.0) / 1000.0
    grad = (
        compute_orographic_gradient_per_km(wind_kph, windward_alignment, slope_deg)
        if wind_kph is not None and windward_alignment is not None
        else 0.15
    )
    max_factor = 1.65 if grad > 0.15 else 1.60
    factor = _clamp(1.0 + grad * delta_km, 0.68, max_factor)
    return round(max(0.0, grid_precip_mm * factor), 2)


def compute_ridge_wind_scour_factor(
    band_key: str,
    wind_gust_kph: float,
    *,
    temp_c: float | None = None,
    windward_alignment: float | None = None,
) -> float:
    """Continuous, cohesion- and aspect-aware summit ridge wind scour factor (#559)."""
    if band_key != "summit" or not math.isfinite(wind_gust_kph) or wind_gust_kph <= 55.0:
        return 1.0
    excess = _clamp((wind_gust_kph - 55.0) / 50.0, 0.0, 1.0)

    cohesion = 1.0
    if temp_c is not None and math.isfinite(temp_c):
        if temp_c >= 0.0:
            cohesion = 0.5
        elif temp_c <= -10.0:
            cohesion = 1.15
        elif temp_c >= -5.0:
            cohesion = 0.5 + ((-temp_c) / 5.0) * 0.5
        else:
            cohesion = 1.0 + ((-5.0 - temp_c) / 5.0) * 0.15

    exposure = 1.0
    if windward_alignment is not None and math.isfinite(windward_alignment):
        align = _clamp(windward_alignment, -1.0, 1.0)
        exposure = _clamp(0.85 + 0.3 * align, 0.55, 1.15)

    scour_loss = 0.22 * excess * cohesion * exposure
    return round(_clamp(1.0 - scour_loss, 0.72, 1.0), 3)


def compute_snow_line_m(
    freezing_level_m: float,
    band_temp_c: float,
    rh_pct: float,
    band_elev_m: float,
    *,
    precip_mm: float = 0.0,
    lapse_rate_c_per_km: float | None = None,
) -> int:
    """Diabatic melting-layer & lapse-aware wet-bulb snow line in meters (#559)."""
    rh = _clamp(_finite_or(rh_pct, 70.0), 10.0, 100.0)
    tw_c = wet_bulb_temp_c(band_temp_c, rh)
    if not math.isfinite(tw_c) or not math.isfinite(band_elev_m):
        return int(round(max(0.0, _finite_or(freezing_level_m, 0.0))))
    lapse_mag = (
        _clamp(abs(lapse_rate_c_per_km), 4.5, 8.5)
        if lapse_rate_c_per_km is not None
        and math.isfinite(lapse_rate_c_per_km)
        and lapse_rate_c_per_km < -0.5
        else 6.2
    )
    precip = max(0.0, _finite_or(precip_mm, 0.0))
    diabatic_drop_m = _clamp((precip - 1.0) * 32.0, 0.0, 160.0) if precip > 1.0 else 0.0
    evap_drop_m = (max(0.0, band_temp_c - tw_c) / lapse_mag) * 1000.0
    total_drop_m = _clamp(
        BASE_MELTING_LAYER_M + evap_drop_m + diabatic_drop_m,
        BASE_MELTING_LAYER_M,
        650.0,
    )
    local_est = band_elev_m + ((tw_c - 0.8) / lapse_mag) * 1000.0 - diabatic_drop_m * 0.5
    blended = (
        0.7 * (freezing_level_m - total_drop_m) + 0.3 * local_est
        if math.isfinite(freezing_level_m)
        else local_est
    )
    return int(round(max(0.0, blended)))


def _weighted_circular_mean_deg(angles_deg: Sequence[float], weights: Sequence[float]) -> float:
    sin_sum = 0.0
    cos_sum = 0.0
    for deg, w in zip(angles_deg, weights, strict=True):
        if w <= 0.0 or not math.isfinite(deg):
            continue
        rad = math.radians(deg % 360.0)
        sin_sum += w * math.sin(rad)
        cos_sum += w * math.cos(rad)
    if abs(sin_sum) < 1e-12 and abs(cos_sum) < 1e-12:
        return float(angles_deg[0] % 360.0) if angles_deg else 270.0
    return math.degrees(math.atan2(sin_sum, cos_sum)) % 360.0


def aggregate_frontal_window_features(hourly_rows: Sequence[Mapping[str, Any]]) -> dict[str, float]:
    """Aggregate hourly NWP points using frontal-passage phase consistency (#559 forecast.ts).

    Computes hourly wet-bulb ``snow_fraction`` *before* window averaging and weights snow
    microphysics (``temp_c``, ``rh_pct``, ``wind_kph``, ``wind_dir_deg``, ``temp_700mb_c``)
    by ``precip_t * snow_fraction_t`` so rain-to-snow fronts neither double-count warm rain
    nor wipe out late cold-front snow bursts.
    """
    if not hourly_rows:
        raise ValueError("hourly_rows must be non-empty")

    hourly_sf: list[float] = []
    precip_sum = 0.0
    snow_precip_sum = 0.0
    sf_mean_sum = 0.0

    for pt in hourly_rows:
        p = max(0.0, _finite_or(pt.get("precip_mm"), 0.0))
        t = _finite_or(pt.get("temp_c"), 0.0)
        rh = _clamp(_finite_or(pt.get("rh_pct"), 78.0), 10.0, 100.0)
        sf = compute_snow_fraction(wet_bulb_temp_c(t, rh))
        hourly_sf.append(sf)
        precip_sum += p
        snow_precip_sum += p * sf
        sf_mean_sum += sf

    use_snow_precip_w = snow_precip_sum > 0.0
    use_precip_w = (not use_snow_precip_w) and precip_sum > 0.0

    w_sum = 0.0
    temp_sum = 0.0
    rh_sum = 0.0
    wind_sum = 0.0
    t700_sum = 0.0
    t700_w_sum = 0.0
    wind_dirs: list[float] = []
    wind_weights: list[float] = []

    for pt, sf in zip(hourly_rows, hourly_sf, strict=True):
        p = max(0.0, _finite_or(pt.get("precip_mm"), 0.0))
        w = p * sf if use_snow_precip_w else (p if use_precip_w else 1.0)
        w_sum += w
        temp_sum += _finite_or(pt.get("temp_c"), 0.0) * w
        rh_sum += _clamp(_finite_or(pt.get("rh_pct"), 78.0), 10.0, 100.0) * w
        wind_sum += max(0.0, _finite_or(pt.get("wind_kph"), 15.0)) * w
        raw_t700 = pt.get("temp_700mb_c")
        if (
            raw_t700 is not None
            and not isinstance(raw_t700, bool)
            and math.isfinite(float(raw_t700))
        ):
            t700_sum += float(raw_t700) * w
            t700_w_sum += w
        wind_dirs.append(_finite_or(pt.get("wind_dir_deg"), 290.0))
        wind_weights.append(w)

    denom = w_sum if w_sum > 0.0 else float(len(hourly_rows))
    temp_c = temp_sum / denom
    rh_pct = _clamp(rh_sum / denom, 10.0, 100.0)
    wind_kph = max(0.0, wind_sum / denom)
    wind_dir_deg = _weighted_circular_mean_deg(wind_dirs, wind_weights)
    snow_fraction = (
        _clamp(snow_precip_sum / precip_sum, 0.0, 1.0)
        if precip_sum > 0.0
        else _clamp(sf_mean_sum / len(hourly_rows), 0.0, 1.0)
    )
    out: dict[str, float] = {
        "precip_mm": round(precip_sum, 3),
        "snow_precip_mm": round(snow_precip_sum, 3),
        "temp_c": round(temp_c, 3),
        "rh_pct": round(rh_pct, 2),
        "wind_kph": round(wind_kph, 2),
        "wind_dir_deg": round(wind_dir_deg, 1),
        "snow_fraction": round(snow_fraction, 4),
    }
    if t700_w_sum > 0.0:
        out["temp_700mb_c"] = round(t700_sum / t700_w_sum, 3)
    return out


def extract_v33_features(
    rows: Sequence[Mapping[str, Any]] | Any,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extract ``(x_edge_14, x_teacher_25, physics_baseline_cm)`` aligned with #555 + #559.

    ``x_edge_14`` strictly matches ``SWE_FEATURE_NAMES`` / ``EDGE_MLP_FEATURE_NAMES`` in
    ``packages/weather-core/src/edge-ml.ts`` so exported MLPs serve without column drift.
    """
    if hasattr(rows, "to_dict"):
        records: list[Mapping[str, Any]] = rows.to_dict(orient="records")
    else:
        records = list(rows)
    if not records:
        return (
            np.empty((0, len(SWE_FEATURE_NAMES)), dtype=np.float64),
            np.empty((0, len(V33_TEACHER_FEATURE_NAMES)), dtype=np.float64),
            np.empty((0,), dtype=np.float64),
        )

    edge_rows: list[list[float]] = []
    extra_rows: list[list[float]] = []
    baselines: list[float] = []

    for r in records:
        swe_p10 = max(0.0, _finite_or(r.get("nwp_p10_swe_mm"), 0.0))
        swe_p50 = max(0.0, _finite_or(r.get("nwp_p50_swe_mm"), 0.0))
        swe_p90 = max(swe_p50, _finite_or(r.get("nwp_p90_swe_mm"), swe_p50))
        spread = max(0.0, _finite_or(r.get("nwp_model_spread_mm"), 0.0))
        temp_c = _finite_or(r.get("temp_c"), 0.0)
        elev_m = _finite_or(r.get("elevation_m"), 2500.0)
        elev_anom = _finite_or(r.get("elevation_anomaly_m"), 0.0)
        rh_pct = _clamp(_finite_or(r.get("rh_pct"), 82.0), 10.0, 100.0)
        ridge_wind = max(0.0, _finite_or(r.get("ridge_wind_kph"), 15.0))
        align = _clamp(_finite_or(r.get("windward_alignment"), 0.0), -1.0, 1.0)
        slope_deg = _clamp(_finite_or(r.get("slope_deg"), 20.0), 0.0, 90.0)
        aspect_rad = math.radians(_finite_or(r.get("aspect_deg"), 330.0) % 360.0)
        lake_sig = _clamp(_finite_or(r.get("lake_effect_signal"), 0.0), 0.0, 1.0)
        horizon_h = max(1.0, _finite_or(r.get("horizon_hours"), 24.0))

        raw_t700 = r.get("temp_700mb_c")
        t700 = resolve_temp_700mb_c(raw_t700, temp_c, elev_m)
        raw_t850 = r.get("temp_850mb_c")

        eff_dgz, warm_nose_pen, cold_col_pen = compute_column_dgz_and_penalties(
            temp_c, t700, rh_pct, elev_m
        )
        raw_dgz = r.get("dgz_fraction")
        dgz_edge = (
            _clamp(float(raw_dgz), 0.0, 1.0)
            if raw_dgz is not None
            and not isinstance(raw_dgz, bool)
            and math.isfinite(float(raw_dgz))
            else eff_dgz
        )

        tw_c = wet_bulb_temp_c(temp_c, rh_pct)
        raw_sf = r.get("snow_fraction")
        sf = (
            _clamp(float(raw_sf), 0.0, 1.0)
            if raw_sf is not None
            and not isinstance(raw_sf, bool)
            and math.isfinite(float(raw_sf))
            else compute_snow_fraction(tw_c)
        )

        precip_rate = swe_p50 / max(1.0, horizon_h / 24.0)
        slr_v33 = compute_learned_slr_v33(
            temp_c=temp_c,
            wind_kph=ridge_wind,
            rh_pct=rh_pct,
            elevation_m=elev_m,
            precip_mm=precip_rate / 6.0,
            snow_fraction=sf,
            temp_700mb_c=t700,
        )
        oro_grad = compute_orographic_gradient_per_km(ridge_wind, align, slope_deg)
        oro_precip = compute_orographic_precip_mm(
            swe_p50,
            elev_m - elev_anom,
            elev_m,
            wind_kph=ridge_wind,
            windward_alignment=align,
            slope_deg=slope_deg,
        )
        band_key = str(r.get("band_key", "summit" if elev_anom > 250.0 else "mid"))
        gust_kph = _finite_or(r.get("wind_gust_kph"), ridge_wind * 1.35)
        scour = compute_ridge_wind_scour_factor(
            band_key, gust_kph, temp_c=temp_c, windward_alignment=align
        )
        lapse_rate, _ = compute_effective_lapse_rate_c_per_km(
            grid_temp_c=temp_c,
            rh_pct=rh_pct,
            precip_mm=precip_rate / 24.0,
            wind_kph=ridge_wind,
            temp_850mb_c=raw_t850,
            temp_700mb_c=t700,
            grid_elev_m=elev_m - elev_anom,
        )
        physics_snow = (
            max(0.0, oro_precip * 0.1 * sf * slr_v33 * scour)
            if oro_precip > 0.0 and sf > 0.05
            else 0.0
        )

        edge_rows.append(
            [
                swe_p10,
                swe_p50,
                swe_p90,
                spread,
                temp_c,
                t700,
                dgz_edge,
                ridge_wind,
                align,
                elev_anom,
                slope_deg,
                math.sin(aspect_rad),
                math.cos(aspect_rad),
                lake_sig,
            ]
        )
        extra_rows.append(
            [
                tw_c,
                sf,
                eff_dgz,
                warm_nose_pen,
                cold_col_pen,
                slr_v33,
                physics_snow,
                oro_grad,
                scour,
                horizon_h,
                lapse_rate,
            ]
        )
        baselines.append(physics_snow)

    x_edge = np.asarray(edge_rows, dtype=np.float64)
    x_extra = np.asarray(extra_rows, dtype=np.float64)
    x_teacher = np.hstack([x_edge, x_extra])
    baseline_cm = np.asarray(baselines, dtype=np.float64)
    if not (np.all(np.isfinite(x_edge)) and np.all(np.isfinite(x_teacher))):
        raise ValueError("extract_v33_features encountered non-finite values")
    return x_edge, x_teacher, baseline_cm


# --------------------------------------------------------------------------------------
# 3. Proper scoring rules & strictly causal walk-forward backtest (cirque#559 parity)
# --------------------------------------------------------------------------------------


def _pinball_loss_scalar(quantile: float, forecast: float, observed: float) -> float:
    err = observed - forecast
    return quantile * err if err >= 0.0 else (quantile - 1.0) * err


def compute_pinball_crps_cm(p10: float, p50: float, p90: float, observed: float) -> float:
    """Mean pinball loss over {0.1, 0.5, 0.9} in cm (matches backtest.ts)."""
    l10 = _pinball_loss_scalar(0.1, p10, observed)
    l50 = _pinball_loss_scalar(0.5, p50, observed)
    l90 = _pinball_loss_scalar(0.9, p90, observed)
    return round((l10 + l50 + l90) / 3.0, 3)


def crps_from_mean_pinball_cm(mean_pinball_cm: float) -> float:
    """Convert mean pinball loss to full CRPS scale (2x pinball, matching deterministic MAE)."""
    return round(2.0 * mean_pinball_cm, 3)


def compute_winkler_score_80(
    p10: float,
    p90: float,
    observed: float,
    *,
    alpha: float = 0.20,
) -> float:
    """Proper Winkler interval score for an 80% interval (exact backtest.ts parity)."""
    lo = min(p10, p90)
    hi = max(p10, p90)
    width = hi - lo
    penalty = 2.0 / _clamp(alpha, 0.01, 0.99)
    below = penalty * (lo - observed) if observed < lo else 0.0
    above = penalty * (observed - hi) if observed > hi else 0.0
    return round(width + below + above, 3)


def estimate_exceedance_probability(
    threshold: float,
    p10: float,
    p50: float,
    p90: float,
) -> float:
    """Continuous P(Y >= threshold) anchored at p10->0.90, p50->0.50, p90->0.10 (#559)."""
    if not (math.isfinite(threshold) and math.isfinite(p50)):
        return 0.0
    safe_p50 = max(0.0, p50)
    safe_p10 = _clamp(p10, 0.0, safe_p50) if math.isfinite(p10) else safe_p50
    safe_p90 = max(safe_p50, p90) if math.isfinite(p90) else safe_p50

    if threshold <= 0.0:
        return 1.0
    if safe_p90 <= 0.0:
        return 0.0

    if threshold <= safe_p10:
        if threshold == safe_p10:
            return 0.9
        lower_scale = max(2.0, safe_p50 - safe_p10)
        return _clamp(1.0 - 0.1 * math.exp(-(safe_p10 - threshold) / lower_scale), 0.9, 1.0)
    if threshold <= safe_p50:
        span = safe_p50 - safe_p10
        if span <= 1e-9:
            return 0.5
        return _clamp(0.9 - 0.4 * ((threshold - safe_p10) / span), 0.5, 0.9)
    if threshold <= safe_p90:
        span = safe_p90 - safe_p50
        if span <= 1e-9:
            return 0.1
        return _clamp(0.5 - 0.4 * ((threshold - safe_p50) / span), 0.1, 0.5)
    upper_scale = max(2.0, safe_p90 - safe_p50)
    return _clamp(0.1 * math.exp(-(threshold - safe_p90) / upper_scale), 0.0, 0.1)


def classify_storm_intensity_regime(observed_snow_cm: float) -> str:
    """Stratify storms into dry / light / moderate / heavy regimes (backtest.ts parity)."""
    if not math.isfinite(observed_snow_cm) or observed_snow_cm < SNOW_DAY_THRESHOLD_CM:
        return "dry"
    if observed_snow_cm < 10.0:
        return "light"
    if observed_snow_cm < 25.0:
        return "moderate"
    return "heavy"


def compute_v33_metrics(y_true: np.ndarray, q_preds: np.ndarray) -> dict[str, Any]:
    """Compute MAE, RMSE, Bias, CRPS, Winkler80, Coverage80, Brier 6\"/12\", and heavy tail."""
    t = np.asarray(y_true, dtype=np.float64)
    q_raw = np.asarray(q_preds, dtype=np.float64)
    if (
        t.ndim != 1
        or q_raw.ndim != 2
        or q_raw.shape[1] != 3
        or len(t) == 0
        or len(t) != len(q_raw)
    ):
        raise ValueError("y_true must be non-empty 1D and q_preds must have matching shape (N, 3)")
    if not (np.all(np.isfinite(t)) and np.all(np.isfinite(q_raw))):
        raise ValueError("y_true and q_preds must contain only finite values")

    q = np.sort(np.maximum(0.0, q_raw), axis=1)
    p10, p50, p90 = q[:, 0], q[:, 1], q[:, 2]
    winkler_vals = np.array(
        [
            compute_winkler_score_80(float(lo), float(hi), float(obs))
            for lo, hi, obs in zip(p10, p90, t, strict=True)
        ],
        dtype=np.float64,
    )
    p6 = np.array(
        [
            estimate_exceedance_probability(THRESHOLD_6IN_CM, float(a), float(b), float(c))
            for a, b, c in zip(p10, p50, p90, strict=True)
        ],
        dtype=np.float64,
    )
    p12 = np.array(
        [
            estimate_exceedance_probability(THRESHOLD_12IN_CM, float(a), float(b), float(c))
            for a, b, c in zip(p10, p50, p90, strict=True)
        ],
        dtype=np.float64,
    )

    covered = (t >= p10 - 1e-9) & (t <= p90 + 1e-9)
    lower_miss = t < p10 - 1e-9
    upper_miss = t > p90 + 1e-9
    snow_day = np.maximum(t, p50) >= SNOW_DAY_THRESHOLD_CM
    heavy = t >= 30.0

    return {
        "n": int(len(t)),
        "mae_cm": mae(t, p50),
        "rmse_cm": rmse(t, p50),
        "bias_cm": bias_error(t, p50),
        "crps_cm": crps_quantiles(t, p10, p50, p90),
        "winkler80_cm": round(float(np.mean(winkler_vals)), 4),
        "coverage_80pct": round(float(np.mean(covered)), 4),
        "lower_miss_rate": round(float(np.mean(lower_miss)), 4),
        "upper_miss_rate": round(float(np.mean(upper_miss)), 4),
        "mean_width_cm": round(float(np.mean(np.maximum(0.0, p90 - p10))), 4),
        "brier_6in": brier_score_threshold(t, p6, THRESHOLD_6IN_CM),
        "brier_12in": brier_score_threshold(t, p12, THRESHOLD_12IN_CM),
        "snow_day_count": int(np.sum(snow_day)),
        "snow_day_mae_cm": (
            round(float(np.mean(np.abs(p50[snow_day] - t[snow_day]))), 4)
            if int(np.sum(snow_day)) > 0
            else None
        ),
        "heavy_30cm_n": int(np.sum(heavy)),
        "heavy_30cm_coverage": (
            round(float(np.mean(covered[heavy])), 4) if int(np.sum(heavy)) > 0 else 0.0
        ),
    }


@dataclass(frozen=True, slots=True)
class WalkForwardRecord:
    """Single forecast-observation window for strictly causal walk-forward evaluation."""

    station_id: str
    horizon_hours: int
    issued_at_ms: int
    target_window_end_ms: int
    observed_snow_cm: float
    p10_cm: float
    p50_cm: float
    p90_cm: float
    truth_source: str = "station"


def _resolve_horizon_bucket(horizon_hours: int) -> str:
    if horizon_hours <= 24:
        return "short"
    if horizon_hours <= 48:
        return "mid"
    return "extended"


def _kish_effective_sample_size(weights: Sequence[float]) -> float:
    sum_w = 0.0
    sum_w2 = 0.0
    for w in weights:
        if math.isfinite(w) and w > 0.0:
            sum_w += w
            sum_w2 += w * w
    return (sum_w * sum_w) / sum_w2 if sum_w2 > 0.0 else 0.0


def fit_online_calibration_profile(
    records: Sequence[WalkForwardRecord],
    *,
    as_of_ms: int,
    station_id: str | None = None,
    half_life_days: float = 14.0,
    max_age_days: float = 90.0,
    min_effective_samples: float = 5.0,
    min_spread_effective_samples: float = 8.0,
    station_only: bool = True,
    target_coverage: float = 0.80,
) -> dict[str, dict[str, Any]]:
    """Fit causal empirical-Bayes bias & spread calibration per horizon bucket (#559)."""
    buckets: dict[str, list[tuple[WalkForwardRecord, float, float, bool]]] = {
        "short": [],
        "mid": [],
        "extended": [],
    }
    for rec in records:
        if station_id is not None and rec.station_id != station_id:
            continue
        if station_only and rec.truth_source == "model_analysis":
            continue
        if rec.target_window_end_ms > as_of_ms:
            continue
        age_days = (as_of_ms - rec.target_window_end_ms) / DAY_MS
        if age_days < 0.0 or age_days > max_age_days:
            continue
        recency_w = 0.5 ** (age_days / max(1.0, half_life_days))
        is_snow = max(rec.observed_snow_cm, rec.p50_cm) >= SNOW_EVENT_THRESHOLD_CM
        event_w = recency_w * (1.0 if is_snow else DRY_EVENT_WEIGHT)
        buckets[_resolve_horizon_bucket(rec.horizon_hours)].append(
            (rec, recency_w, event_w, is_snow)
        )

    out: dict[str, dict[str, Any]] = {}
    for bucket, items in buckets.items():
        if not items:
            out[bucket] = {
                "sample_count": 0,
                "effective_sample_size": 0.0,
                "snow_effective_sample_size": 0.0,
                "bias_multiplier": 1.0,
                "spread_scale": 1.0,
                "active": False,
            }
            continue

        all_w = [it[2] for it in items]
        snow_items = [it for it in items if it[3]]
        snow_w = [it[1] for it in snow_items]
        n_eff = _kish_effective_sample_size(all_w)
        snow_n_eff = _kish_effective_sample_size(snow_w)

        w_sum = sum(all_w)
        cov_num = sum(
            ew * (1.0 if (rec.p10_cm <= rec.observed_snow_cm <= rec.p90_cm) else 0.0)
            for rec, _, ew, _ in items
        )
        emp_cov = cov_num / w_sum if w_sum > 0.0 else None

        bias_mult = 1.0
        if snow_n_eff >= min_effective_samples:
            obs_sum = sum(rw * max(0.0, rec.observed_snow_cm) for rec, rw, _, _ in snow_items)
            pred_sum = sum(rw * max(0.0, rec.p50_cm) for rec, rw, _, _ in snow_items)
            raw_ratio = (obs_sum + BIAS_PRIOR_PSEUDO_CM) / (pred_sum + BIAS_PRIOR_PSEUDO_CM)
            shrink = snow_n_eff / (snow_n_eff + BIAS_SHRINKAGE_K)
            bias_mult = round(
                _clamp(1.0 + shrink * (raw_ratio - 1.0), MIN_BIAS_MULTIPLIER, MAX_BIAS_MULTIPLIER),
                4,
            )

        spread_scale = 1.0
        if emp_cov is not None and n_eff >= min_spread_effective_samples:
            cov_gap = target_coverage - emp_cov
            shrink_sp = n_eff / (n_eff + SPREAD_SHRINKAGE_K)
            spread_scale = round(
                _clamp(math.exp(1.25 * cov_gap * shrink_sp), MIN_SPREAD_SCALE, MAX_SPREAD_SCALE),
                4,
            )

        out[bucket] = {
            "sample_count": len(items),
            "effective_sample_size": round(n_eff, 2),
            "snow_effective_sample_size": round(snow_n_eff, 2),
            "bias_multiplier": bias_mult,
            "spread_scale": spread_scale,
            "active": bias_mult != 1.0 or spread_scale != 1.0,
        }
    return out


def apply_calibrated_snow_range(
    p10_cm: float,
    p50_cm: float,
    p90_cm: float,
    profile: Mapping[str, Mapping[str, Any]] | None,
    horizon_hours: int,
) -> tuple[float, float, float]:
    """Apply online empirical-Bayes bias & spread calibration preserving monotonicity."""
    safe_p50 = max(0.0, p50_cm) if math.isfinite(p50_cm) else 0.0
    safe_p10 = _clamp(p10_cm, 0.0, safe_p50) if math.isfinite(p10_cm) else 0.0
    safe_p90 = max(safe_p50, p90_cm) if math.isfinite(p90_cm) else safe_p50
    if profile is None or safe_p50 <= 0.0:
        return round(safe_p10, 2), round(safe_p50, 2), round(safe_p90, 2)

    adj = profile.get(_resolve_horizon_bucket(horizon_hours))
    if not adj or not adj.get("active"):
        return round(safe_p10, 2), round(safe_p50, 2), round(safe_p90, 2)

    bias_mult = _clamp(
        _finite_or(adj.get("bias_multiplier"), 1.0), MIN_BIAS_MULTIPLIER, MAX_BIAS_MULTIPLIER
    )
    spread_scale = _clamp(
        _finite_or(adj.get("spread_scale"), 1.0), MIN_SPREAD_SCALE, MAX_SPREAD_SCALE
    )
    out_p50 = max(0.0, safe_p50 * bias_mult)
    lower_half = max(0.0, safe_p50 - safe_p10) * bias_mult * spread_scale
    upper_half = max(0.0, safe_p90 - safe_p50) * bias_mult * spread_scale
    out_p10 = _clamp(out_p50 - lower_half, 0.0, out_p50)
    out_p90 = max(out_p50, out_p50 + upper_half)
    return round(out_p10, 2), round(out_p50, 2), round(out_p90, 2)


def run_causal_walk_forward_backtest(
    records: Sequence[WalkForwardRecord],
    *,
    allow_pooled_fallback: bool = True,
    station_only: bool = True,
    half_life_days: float = 14.0,
    max_age_days: float = 90.0,
    min_effective_samples: float = 5.0,
    min_spread_effective_samples: float = 8.0,
) -> dict[str, Any]:
    """Replay forecast windows strictly causally with zero future leakage (#559 parity).

    At each issuance time ``t``, online calibration uses ONLY observations whose
    ``target_window_end_ms <= t`` (and ``truth_source != 'model_analysis'`` when
    ``station_only=True``). Returns overall, per-horizon, and per-regime metrics plus
    paired CRPS z-score.
    """
    eligible = sorted(
        (r for r in records if not (station_only and r.truth_source == "model_analysis")),
        key=lambda r: (r.issued_at_ms, r.target_window_end_ms, r.station_id),
    )
    if not eligible:
        raise ValueError("No eligible WalkForwardRecord entries for walk-forward backtest")

    base_y: list[float] = []
    base_q: list[list[float]] = []
    cal_q: list[list[float]] = []
    horizons: list[int] = []
    crps_diffs: list[float] = []
    calibrated_count = 0

    for idx, rec in enumerate(eligible):
        # Strictly causal prefix: only already-closed windows before forecast issuance.
        causal_hist = [
            prior for prior in eligible[:idx] if prior.target_window_end_ms <= rec.issued_at_ms
        ]
        bucket = _resolve_horizon_bucket(rec.horizon_hours)
        profile = fit_online_calibration_profile(
            causal_hist,
            as_of_ms=rec.issued_at_ms,
            station_id=rec.station_id,
            half_life_days=half_life_days,
            max_age_days=max_age_days,
            min_effective_samples=min_effective_samples,
            min_spread_effective_samples=min_spread_effective_samples,
            station_only=station_only,
        )
        if not profile[bucket]["active"] and allow_pooled_fallback:
            profile = fit_online_calibration_profile(
                causal_hist,
                as_of_ms=rec.issued_at_ms,
                station_id=None,
                half_life_days=half_life_days,
                max_age_days=max_age_days,
                min_effective_samples=min_effective_samples,
                min_spread_effective_samples=min_spread_effective_samples,
                station_only=station_only,
            )

        if profile[bucket]["active"]:
            calibrated_count += 1

        c10, c50, c90 = apply_calibrated_snow_range(
            rec.p10_cm, rec.p50_cm, rec.p90_cm, profile, rec.horizon_hours
        )
        base_y.append(max(0.0, rec.observed_snow_cm))
        base_q.append([rec.p10_cm, rec.p50_cm, rec.p90_cm])
        cal_q.append([c10, c50, c90])
        horizons.append(rec.horizon_hours)

        base_crps = crps_from_mean_pinball_cm(
            compute_pinball_crps_cm(rec.p10_cm, rec.p50_cm, rec.p90_cm, rec.observed_snow_cm)
        )
        cal_crps = crps_from_mean_pinball_cm(
            compute_pinball_crps_cm(c10, c50, c90, rec.observed_snow_cm)
        )
        crps_diffs.append(base_crps - cal_crps)

    y_arr = np.asarray(base_y, dtype=np.float64)
    q_base_arr = np.asarray(base_q, dtype=np.float64)
    q_cal_arr = np.asarray(cal_q, dtype=np.float64)
    h_arr = np.asarray(horizons, dtype=np.int64)

    baseline_overall = compute_v33_metrics(y_arr, q_base_arr)
    calibrated_overall = compute_v33_metrics(y_arr, q_cal_arr)

    paired_z: float | None = None
    if len(crps_diffs) >= 5:
        diffs = np.asarray(crps_diffs, dtype=np.float64)
        mean_diff = float(np.mean(diffs))
        se_diff = float(np.std(diffs, ddof=1)) / math.sqrt(len(diffs))
        if se_diff > 1e-9:
            paired_z = round(mean_diff / se_diff, 3)

    by_horizon: dict[str, Any] = {}
    for h_val in sorted(set(horizons)):
        mask = h_arr == h_val
        by_horizon[f"{h_val}h"] = {
            "n": int(np.sum(mask)),
            "baseline": compute_v33_metrics(y_arr[mask], q_base_arr[mask]),
            "calibrated": compute_v33_metrics(y_arr[mask], q_cal_arr[mask]),
        }

    regimes = np.array([classify_storm_intensity_regime(float(v)) for v in y_arr], dtype=object)
    by_regime: dict[str, Any] = {}
    for regime in ("dry", "light", "moderate", "heavy"):
        mask = regimes == regime
        if int(np.sum(mask)) > 0:
            by_regime[regime] = {
                "n": int(np.sum(mask)),
                "baseline": compute_v33_metrics(y_arr[mask], q_base_arr[mask]),
                "calibrated": compute_v33_metrics(y_arr[mask], q_cal_arr[mask]),
            }
        else:
            by_regime[regime] = None

    return {
        "evaluated_count": len(eligible),
        "calibrated_window_count": calibrated_count,
        "calibrated_window_fraction": round(calibrated_count / len(eligible), 4),
        "baseline": baseline_overall,
        "calibrated": calibrated_overall,
        "comparison": {
            "delta_mae_cm": round(calibrated_overall["mae_cm"] - baseline_overall["mae_cm"], 4),
            "delta_crps_cm": round(
                calibrated_overall["crps_cm"] - baseline_overall["crps_cm"], 4
            ),
            "delta_winkler80_cm": round(
                calibrated_overall["winkler80_cm"] - baseline_overall["winkler80_cm"], 4
            ),
            "delta_abs_bias_cm": round(
                abs(calibrated_overall["bias_cm"]) - abs(baseline_overall["bias_cm"]), 4
            ),
            "coverage_before": baseline_overall["coverage_80pct"],
            "coverage_after": calibrated_overall["coverage_80pct"],
            "paired_crps_z_score": paired_z,
        },
        "by_horizon": by_horizon,
        "by_regime": by_regime,
        "calibrated_predictions": q_cal_arr,
    }


# --------------------------------------------------------------------------------------
# 4. Asymmetric Quintile Mondrian conformal + 3-family residual teacher + GPU MLP
# --------------------------------------------------------------------------------------


def fit_quintile_mondrian_conformal(
    cal_preds: np.ndarray,
    y_cal: np.ndarray,
    cal_cond: np.ndarray,
    *,
    feature_index: int = 2,
    base_alpha: float = 0.20,
    heavy_alpha: float = 0.12,
) -> dict[str, Any]:
    """Fit asymmetric Mondrian conformal offsets over calibration quintiles.

    Uses the exact finite-sample conformal order statistic ``ceil((n + 1) * (1 - alpha / 2))``
    with heavy-tail tightening (``heavy_alpha``) on the top quintile and pooled fallback for
    any empty bin caused by tied bin edges.
    """
    q = np.asarray(cal_preds, dtype=np.float64)
    y = np.asarray(y_cal, dtype=np.float64)
    cond = np.asarray(cal_cond, dtype=np.float64)
    if q.ndim != 2 or q.shape[1] != 3 or y.ndim != 1 or cond.ndim != 1:
        raise ValueError("cal_preds must be (N, 3); y_cal and cal_cond must be 1D")
    if len(q) == 0 or len(q) != len(y) or len(q) != len(cond):
        raise ValueError("calibration arrays must be non-empty and of equal length")
    if not (np.all(np.isfinite(q)) and np.all(np.isfinite(y)) and np.all(np.isfinite(cond))):
        raise ValueError("calibration arrays must contain only finite values")

    s_lo = q[:, 0] - y
    s_hi = y - q[:, 2]
    edges = np.quantile(cond, [0.2, 0.4, 0.6, 0.8]).tolist()

    def _order_stat(scores: np.ndarray, alpha_b: float) -> float:
        n = len(scores)
        level = 1.0 - alpha_b / 2.0
        rank = min(n, conformal_rank(n, level))
        return round(max(0.0, float(np.sort(scores)[rank - 1])), 4)

    lower_offs: list[float] = []
    upper_offs: list[float] = []
    counts: list[int] = []
    for b in range(5):
        lo_e = -math.inf if b == 0 else edges[b - 1]
        hi_e = math.inf if b == 4 else edges[b]
        mask = (cond >= lo_e) & (cond < hi_e)
        cnt = int(np.sum(mask))
        counts.append(cnt)
        if cnt == 0:
            mask = np.ones(len(cond), dtype=bool)
        alpha_b = heavy_alpha if b == 4 else base_alpha
        lower_offs.append(_order_stat(s_lo[mask], alpha_b))
        upper_offs.append(_order_stat(s_hi[mask], alpha_b))

    return {
        "featureIndex": int(feature_index),
        "binEdges": [round(float(e), 4) for e in edges],
        "lowerOffsetsCm": lower_offs,
        "upperOffsetsCm": upper_offs,
        "binCounts": counts,
        "alpha": float(base_alpha),
    }


def _has_cuda() -> bool:
    try:
        import torch

        return bool(torch.cuda.is_available())
    except ImportError:
        return False


def train_residual_3family_teacher_oof(
    x_teacher: np.ndarray,
    y_true: np.ndarray,
    baseline_cm: np.ndarray,
    groups: np.ndarray,
    *,
    seed: int = 330,
    n_splits: int = 5,
    families: tuple[str, ...] = ("catboost", "lightgbm", "xgboost"),
    fast_smoke: bool = False,
) -> np.ndarray:
    """5-fold station-grouped residual teacher predicting signed residuals over v3.3 physics."""
    import lightgbm as lgb

    y_res = y_true - baseline_cm
    unique_groups = np.unique(groups)
    effective_splits = min(n_splits, len(unique_groups))
    if effective_splits < 2:
        raise ValueError(
            f"Need at least 2 unique stations for GroupKFold, got {len(unique_groups)}"
        )
    gkf = GroupKFold(n_splits=effective_splits)

    active_families: list[str] = []
    catboost_cls: Any = None
    xgb_mod: Any = None
    if "catboost" in families:
        try:
            from catboost import CatBoostRegressor

            catboost_cls = CatBoostRegressor
            active_families.append("catboost")
        except ImportError:
            if not fast_smoke:
                raise
    if "lightgbm" in families:
        active_families.append("lightgbm")
    if "xgboost" in families:
        try:
            import xgboost as xgb

            xgb_mod = xgb
            active_families.append("xgboost")
        except ImportError:
            if not fast_smoke:
                raise
    if not active_families:
        raise RuntimeError("No teacher model families available")

    use_cuda = _has_cuda()
    oof_by_family: dict[str, np.ndarray] = {
        fam: np.zeros((len(y_true), 3), dtype=np.float64) for fam in active_families
    }

    cb_iters = 80 if fast_smoke else 900
    lgb_iters = 40 if fast_smoke else 600
    xgb_iters = 40 if fast_smoke else 550

    for fold, (tr_idx, va_idx) in enumerate(gkf.split(x_teacher, y_res, groups)):
        if "catboost" in oof_by_family and catboost_cls is not None:
            # CatBoost MultiQuantile is CPU-only by upstream design.
            cb = catboost_cls(
                loss_function="MultiQuantile:alpha=0.1,0.5,0.9",
                iterations=cb_iters,
                learning_rate=0.045,
                depth=5 if fast_smoke else 7,
                random_seed=seed + fold,
                task_type="CPU",
                thread_count=4 if fast_smoke else 8,
                verbose=0,
            )
            cb.fit(x_teacher[tr_idx], y_res[tr_idx])
            oof_by_family["catboost"][va_idx] = cb.predict(x_teacher[va_idx])

        for q_idx, alpha in enumerate((0.1, 0.5, 0.9)):
            if "lightgbm" in oof_by_family:
                lgbm = lgb.LGBMRegressor(
                    objective="quantile",
                    alpha=alpha,
                    n_estimators=lgb_iters,
                    learning_rate=0.04,
                    num_leaves=15 if fast_smoke else 47,
                    min_child_samples=10 if fast_smoke else 40,
                    subsample=0.85,
                    colsample_bytree=0.85,
                    n_jobs=2 if fast_smoke else 8,
                    random_state=seed + fold * 10 + q_idx,
                    verbose=-1,
                )
                lgbm.fit(x_teacher[tr_idx], y_res[tr_idx])
                oof_by_family["lightgbm"][va_idx, q_idx] = lgbm.predict(x_teacher[va_idx])

            if "xgboost" in oof_by_family and xgb_mod is not None:
                xgbm = xgb_mod.XGBRegressor(
                    objective="reg:quantileerror",
                    quantile_alpha=alpha,
                    n_estimators=xgb_iters,
                    learning_rate=0.04,
                    max_depth=4 if fast_smoke else 6,
                    subsample=0.85,
                    colsample_bytree=0.85,
                    tree_method="hist",
                    device="cuda" if use_cuda else "cpu",
                    random_state=seed + fold * 10 + q_idx,
                )
                xgbm.fit(x_teacher[tr_idx], y_res[tr_idx])
                oof_by_family["xgboost"][va_idx, q_idx] = xgbm.predict(x_teacher[va_idx])

    raw_weights = {"catboost": 0.40, "lightgbm": 0.35, "xgboost": 0.25}
    w_sum = sum(raw_weights[f] for f in active_families)
    res_oof = np.zeros((len(y_true), 3), dtype=np.float64)
    for fam in active_families:
        res_oof += (raw_weights[fam] / w_sum) * oof_by_family[fam]

    q_oof = np.maximum(0.0, baseline_cm[:, None] + res_oof)
    q_oof.sort(axis=1)
    return q_oof


def _fit_numpy_smoke_mlp(
    x_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int = 42,
) -> tuple[dict[str, Any], float]:
    """Deterministic compact MLP exported via pure NumPy for offline smoke tests without torch."""
    rng = np.random.default_rng(seed)
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = (x_tr - mean_x) / std_x

    # 2-layer compact projection (14 -> 16 -> 3) initialized from ridge regression on teacher.
    h_dim = 16
    w1 = rng.normal(0.0, 0.25, size=(h_dim, x_tr.shape[1]))
    b1 = np.zeros(h_dim, dtype=np.float64)
    z1 = x_tr_s @ w1.T + b1
    h1 = se._gelu_np(se._layernorm_np(z1))

    # Map softplus-inverse targets: q10, max(eps, q50 - q10), max(eps, q90 - q50)
    t_delta = np.column_stack(
        [
            np.maximum(0.05, teacher_oof[:, 0]),
            np.maximum(0.05, teacher_oof[:, 1] - teacher_oof[:, 0]),
            np.maximum(0.05, teacher_oof[:, 2] - teacher_oof[:, 1]),
        ]
    )
    t_logits = np.log(np.expm1(np.clip(t_delta, 0.05, 18.0)))
    design = np.column_stack([h1, np.ones(len(h1))])
    reg = 1e-2 * np.eye(design.shape[1])
    reg[-1, -1] = 0.0
    coef = np.linalg.solve(design.T @ design + reg, design.T @ t_logits)
    w2 = coef[:-1, :].T
    b2 = coef[-1, :]

    mlp_dict: dict[str, Any] = {
        "inputMean": np.round(mean_x, 6).tolist(),
        "inputStd": np.round(std_x, 6).tolist(),
        "conformalOffsetCm": 0.0,
        "layers": [
            {
                "weight": np.round(w1, 6).tolist(),
                "bias": np.round(b1, 6).tolist(),
                "lnWeight": [1.0] * h_dim,
                "lnBias": [0.0] * h_dim,
            },
            {
                "weight": np.round(w2, 6).tolist(),
                "bias": np.round(b2, 6).tolist(),
            },
        ],
    }
    q_cal_raw = se.evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
    crps_cal = se.per_sample_crps_quantiles(
        y_cal, q_cal_raw[:, 0], q_cal_raw[:, 1], q_cal_raw[:, 2]
    )
    val_pinball = float(0.5 * np.mean(crps_cal))
    mlp_dict["mondrianConformal"] = fit_quintile_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 2], feature_index=2
    )
    return mlp_dict, val_pinball


def train_distilled_quantile_mlp(
    x_tr: np.ndarray,
    y_tr: np.ndarray,
    teacher_oof: np.ndarray,
    x_cal: np.ndarray,
    y_cal: np.ndarray,
    *,
    seed: int = 42,
    epochs: int = 65,
    batch_size: int = 512,
    allow_numpy_smoke: bool = False,
) -> tuple[dict[str, Any], float]:
    """Train GPU monotonic DistilledQuantileMLP (14->128->64->32->3) + Mondrian conformal."""
    try:
        import torch
        import torch.nn as nn
    except ImportError:
        if allow_numpy_smoke:
            return _fit_numpy_smoke_mlp(x_tr, teacher_oof, x_cal, y_cal, seed=seed)
        raise

    class _DistilledQuantileMLP(nn.Module):
        def __init__(self, in_dim: int = 14) -> None:
            super().__init__()
            self.net = nn.Sequential(
                nn.Linear(in_dim, 128),
                nn.LayerNorm(128),
                nn.GELU(),
                nn.Linear(128, 64),
                nn.LayerNorm(64),
                nn.GELU(),
                nn.Linear(64, 32),
                nn.LayerNorm(32),
                nn.GELU(),
                nn.Linear(32, 3),
            )
            self.softplus = nn.Softplus()

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            h = self.net(x)
            q10 = self.softplus(h[:, 0:1])
            q50 = q10 + self.softplus(h[:, 1:2])
            q90 = q50 + self.softplus(h[:, 2:3])
            return torch.cat([q10, q50, q90], dim=1)

    def _pinball_loss(preds: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
        qs = torch.tensor([0.1, 0.5, 0.9], device=preds.device, dtype=preds.dtype).view(1, 3)
        err = target.unsqueeze(1) - preds
        return torch.mean(torch.maximum(qs * err, (qs - 1.0) * err))

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    mean_x = x_tr.mean(axis=0)
    std_x = np.maximum(1e-6, x_tr.std(axis=0))
    x_tr_s = torch.tensor((x_tr - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_tr_t = torch.tensor(y_tr, dtype=torch.float32, device=dev)
    t_oof_t = torch.tensor(teacher_oof, dtype=torch.float32, device=dev)
    x_cal_s = torch.tensor((x_cal - mean_x) / std_x, dtype=torch.float32, device=dev)
    y_cal_t = torch.tensor(y_cal, dtype=torch.float32, device=dev)

    torch.manual_seed(seed)
    mlp = _DistilledQuantileMLP(x_tr.shape[1]).to(dev)
    ema_mlp = copy.deepcopy(mlp).to(dev)
    opt = torch.optim.AdamW(mlp.parameters(), lr=2.5e-3, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs))
    huber = nn.SmoothL1Loss(beta=1.5)
    ds = torch.utils.data.TensorDataset(x_tr_s, y_tr_t, t_oof_t)
    loader = torch.utils.data.DataLoader(ds, batch_size=min(batch_size, len(x_tr)), shuffle=True)

    best_val = math.inf
    best_state: dict[str, torch.Tensor] | None = None
    patience = 0

    for _epoch in range(epochs):
        mlp.train()
        for xb, yb, tb in loader:
            opt.zero_grad()
            preds = mlp(xb)
            loss = 0.55 * _pinball_loss(preds, yb) + 0.45 * huber(preds, tb)
            loss.backward()
            opt.step()
            with torch.no_grad():
                for p_ema, p in zip(ema_mlp.parameters(), mlp.parameters(), strict=True):
                    p_ema.mul_(0.995).add_(p, alpha=0.005)
        scheduler.step()

        ema_mlp.eval()
        with torch.no_grad():
            val_loss = float(_pinball_loss(ema_mlp(x_cal_s), y_cal_t).item())
        if math.isfinite(val_loss) and val_loss < best_val - 1e-4:
            best_val = val_loss
            best_state = {k: v.detach().cpu().clone() for k, v in ema_mlp.state_dict().items()}
            patience = 0
        else:
            patience += 1
            if patience >= 12:
                break

    if best_state is None or not math.isfinite(best_val):
        raise RuntimeError(f"Seed {seed} diverged without a finite calibration pinball loss")

    mlp_cpu = _DistilledQuantileMLP(x_tr.shape[1])
    mlp_cpu.load_state_dict(best_state)
    mlp_cpu.eval()

    linears = [m for m in mlp_cpu.net if isinstance(m, nn.Linear)]
    norms = [m for m in mlp_cpu.net if isinstance(m, nn.LayerNorm)]
    layers: list[dict[str, Any]] = []
    for i, lin in enumerate(linears):
        entry: dict[str, Any] = {
            "weight": np.round(lin.weight.detach().cpu().numpy(), 6).tolist(),
            "bias": np.round(lin.bias.detach().cpu().numpy(), 6).tolist(),
        }
        if i < len(norms):
            entry["lnWeight"] = np.round(norms[i].weight.detach().cpu().numpy(), 6).tolist()
            entry["lnBias"] = np.round(norms[i].bias.detach().cpu().numpy(), 6).tolist()
        layers.append(entry)

    mlp_dict: dict[str, Any] = {
        "inputMean": np.round(mean_x, 6).tolist(),
        "inputStd": np.round(std_x, 6).tolist(),
        "conformalOffsetCm": 0.0,
        "layers": layers,
    }
    q_cal_raw = se.evaluate_exported_mlp(x_cal, mlp_dict, apply_conformal=False)
    mlp_dict["mondrianConformal"] = fit_quintile_mondrian_conformal(
        q_cal_raw, y_cal, x_cal[:, 2], feature_index=2
    )
    return mlp_dict, best_val


# --------------------------------------------------------------------------------------
# 5. Edge ML export, synthetic smoke corpus, and end-to-end GlobalV33Trainer
# --------------------------------------------------------------------------------------


def export_v33_edge_artifact(
    output_path: Path | str,
    mlp_dict: dict[str, Any],
    *,
    version: str = MODEL_VERSION_GLOBAL,
    scalar_weights: Mapping[str, float] | None = None,
    metadata: Mapping[str, Any] | None = None,
    synthetic_only: bool = False,
    max_bytes: int = MAX_EDGE_MODEL_BYTES,
) -> tuple[Path, int]:
    """Validate against ``edge-ml.ts`` schema + <300 KB budget and write atomically."""
    dst = Path(output_path)
    if synthetic_only and not dst.name.endswith(".synthetic.json"):
        dst = dst.with_name(dst.stem + ".synthetic.json")

    scalars = dict(DEFAULT_SCALAR_WEIGHTS)
    if scalar_weights:
        for key in DEFAULT_SCALAR_WEIGHTS:
            if key in scalar_weights:
                scalars[key] = float(scalar_weights[key])

    resolved_version = (
        f"{version}-synthetic"
        if synthetic_only and not version.endswith("-synthetic")
        else version
    )
    artifact: dict[str, Any] = {
        "version": resolved_version,
        **scalars,
        "sweFeatures": list(SWE_FEATURE_NAMES),
        "mlp": mlp_dict,
        "metadata": {
            "physicsRevision": PHYSICS_REVISION,
            "syntheticOnly": bool(synthetic_only),
            "exportedAt": datetime.now(UTC).isoformat(),
            **(dict(metadata) if metadata else {}),
        },
    }
    validate_edge_model_payload(artifact)

    # Verify round-trip forward pass through the Python parity evaluator.
    probe = np.zeros((2, len(SWE_FEATURE_NAMES)), dtype=np.float64)
    probe_preds = se.evaluate_exported_mlp(probe, artifact["mlp"], apply_conformal=True)
    if not np.all(np.isfinite(probe_preds)) or np.any(np.diff(probe_preds, axis=1) < -1e-9):
        raise ValueError("Exported MLP failed monotonic finite forward-pass parity check")

    payload = json.dumps(artifact, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
    size_bytes = len(payload.encode("utf-8"))
    if size_bytes >= max_bytes:
        raise ValueError(
            f"Exported artifact {dst.name} is {size_bytes / 1024.0:.1f} KB, over the "
            f"{max_bytes / 1024.0:.0f} KB live edge budget"
        )
    atomic_write_text(dst, payload)
    return dst, size_bytes


def build_synthetic_v33_corpus(
    *,
    n_stations: int = 20,
    seasons: Sequence[int] = (2022, 2023, 2024, 2025),
    events_per_season: int = 90,
    horizons: Sequence[int] = MH_HORIZONS,
    seed: int = 330,
) -> list[dict[str, Any]]:
    """Generate a realistic multi-horizon smoke-test corpus exercising #555 & #559 physics.

    Weights trained on this generator are strictly tagged ``syntheticOnly=True`` and never
    shippable to Cloudflare R2.
    """
    rng = np.random.default_rng(seed)
    stations = [f"SNTL_SYN_{i:03d}" for i in range(n_stations)]
    regions = ["North America", "Europe Alps", "Japan", "Southern Alps"]
    st_elev = rng.uniform(1650.0, 3350.0, size=n_stations)
    st_anom = rng.normal(150.0, 220.0, size=n_stations)
    st_slope = rng.uniform(8.0, 34.0, size=n_stations)
    st_aspect = rng.uniform(0.0, 360.0, size=n_stations)
    st_lake = rng.beta(0.6, 3.5, size=n_stations)

    rows: list[dict[str, Any]] = []
    for season in seasons:
        season_start = datetime(season - 1, 11, 15, 12, tzinfo=UTC)
        for ev in range(events_per_season):
            st_idx = int(ev % n_stations)
            horizon_h = int(horizons[ev % len(horizons)])
            end_dt = season_start + timedelta(hours=int(ev * 42 + horizon_h))
            issued_dt = end_dt - timedelta(hours=horizon_h)
            temp_c = float(rng.uniform(-24.0, 2.0))
            rh_pct = float(rng.uniform(62.0, 98.0))
            # Include realistic 700 hPa synoptic variation (warm noses & cold feeder clouds).
            elev_m = float(st_elev[st_idx])
            lapse_est = temp_c - 6.2 * max(0.0, 3.01 - elev_m / 1000.0)
            temp_700 = float(lapse_est + rng.normal(0.0, 3.2))
            ridge_wind = float(rng.uniform(8.0, 82.0))
            wind_dir = float(rng.uniform(210.0, 355.0))
            align = math.cos(math.radians(wind_dir - float(st_aspect[st_idx])))
            eff_dgz, _, _ = compute_column_dgz_and_penalties(temp_c, temp_700, rh_pct, elev_m)
            lake_sig = float(
                _clamp(
                    st_lake[st_idx] * max(0.0, (-temp_c - 2.0) / 10.0) * rng.uniform(0.3, 1.0),
                    0.0,
                    1.0,
                )
            )
            horizon_scale = horizon_h / 24.0
            nwp_p50 = float(rng.gamma(2.0, 7.5 * horizon_scale))
            spread = float(max(0.5, nwp_p50 * rng.uniform(0.12, 0.35)))
            nwp_p10 = max(0.0, nwp_p50 - 0.8 * spread)
            nwp_p90 = nwp_p50 + 0.9 * spread

            tw_c = wet_bulb_temp_c(temp_c, rh_pct)
            sf = compute_snow_fraction(tw_c)
            oro_swe = compute_orographic_precip_mm(
                nwp_p50,
                elev_m - float(st_anom[st_idx]),
                elev_m,
                wind_kph=ridge_wind,
                windward_alignment=align,
                slope_deg=float(st_slope[st_idx]),
            )
            slr = compute_learned_slr_v33(
                temp_c=temp_c,
                wind_kph=ridge_wind,
                rh_pct=rh_pct,
                elevation_m=elev_m,
                precip_mm=max(0.1, oro_swe / max(1.0, horizon_h / 4.0)),
                snow_fraction=sf,
                temp_700mb_c=temp_700,
            )
            scour = compute_ridge_wind_scour_factor(
                "summit" if st_anom[st_idx] > 250.0 else "mid",
                ridge_wind * 1.35,
                temp_c=temp_c,
                windward_alignment=align,
            )
            obs_swe = max(0.0, oro_swe * (1.0 + 0.08 * lake_sig) + rng.normal(0.0, 1.5))
            obs_snow = max(
                0.0,
                obs_swe * 0.1 * sf * max(4.5, slr + 1.8 * lake_sig) * scour
                + rng.normal(0.0, 1.2 * math.sqrt(horizon_scale)),
            )
            rows.append(
                {
                    "station_id": stations[st_idx],
                    "macro_region": regions[st_idx % len(regions)],
                    "season": int(season),
                    "horizon_hours": horizon_h,
                    "issued_at": issued_dt.isoformat(),
                    "target_window_end": end_dt.isoformat(),
                    "date": end_dt.date().isoformat(),
                    "truth_source": "station",
                    "elevation_m": round(elev_m, 1),
                    "elevation_anomaly_m": round(float(st_anom[st_idx]), 1),
                    "slope_deg": round(float(st_slope[st_idx]), 1),
                    "aspect_deg": round(float(st_aspect[st_idx]), 1),
                    "nwp_p10_swe_mm": round(nwp_p10, 3),
                    "nwp_p50_swe_mm": round(nwp_p50, 3),
                    "nwp_p90_swe_mm": round(nwp_p90, 3),
                    "nwp_model_spread_mm": round(spread, 3),
                    "temp_c": round(temp_c, 2),
                    "temp_700mb_c": round(temp_700, 2),
                    "rh_pct": round(rh_pct, 1),
                    "dgz_fraction": round(eff_dgz, 4),
                    "ridge_wind_kph": round(ridge_wind, 2),
                    "windward_alignment": round(align, 4),
                    "lake_effect_signal": round(lake_sig, 4),
                    "obs_swe_mm": round(obs_swe, 2),
                    "obs_snow_cm": round(obs_snow, 2),
                }
            )
    rows.sort(key=lambda r: (r["target_window_end"], r["station_id"]))
    return rows


def _parse_iso_ms(raw: Any, fallback_ms: int) -> int:
    if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw):
        return int(raw)
    if isinstance(raw, datetime):
        dt = raw if raw.tzinfo is not None else raw.replace(tzinfo=UTC)
        return int(dt.timestamp() * 1000)
    if isinstance(raw, str) and raw.strip():
        text = raw.strip().replace("Z", "+00:00")
        if len(text) == 10:
            text = f"{text}T12:00:00+00:00"
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return int(dt.timestamp() * 1000)
    return fallback_ms


def _verify_chronological_splits(
    train_rows: Sequence[Mapping[str, Any]],
    cal_rows: Sequence[Mapping[str, Any]],
    holdout_rows: Sequence[Mapping[str, Any]],
    *,
    min_gap_hours: float = STORM_GAP_HOURS,
) -> tuple[float, float]:
    """Fail fast on empty splits or storm-window boundary leakage (< 72 h)."""
    for name, part in (("train", train_rows), ("calibration", cal_rows), ("holdout", holdout_rows)):
        if len(part) == 0:
            raise ValueError(
                f"Empty {name} split. Expected seasons: "
                "train <= 2023, cal == 2024, holdout == 2025."
            )

    def _bounds(part: Sequence[Mapping[str, Any]]) -> tuple[int, int]:
        stamps = [
            _parse_iso_ms(r.get("target_window_end") or r.get("date"), idx * DAY_MS)
            for idx, r in enumerate(part)
        ]
        return min(stamps), max(stamps)

    _, tr_max = _bounds(train_rows)
    cal_min, cal_max = _bounds(cal_rows)
    ev_min, _ = _bounds(holdout_rows)
    gap_tr_cal_h = (cal_min - tr_max) / 3600_000.0
    gap_cal_ev_h = (ev_min - cal_max) / 3600_000.0
    if gap_tr_cal_h < min_gap_hours:
        raise ValueError(
            f"Train/Cal storm-window leakage: gap={gap_tr_cal_h:.1f}h < {min_gap_hours}h"
        )
    if gap_cal_ev_h < min_gap_hours:
        raise ValueError(
            f"Cal/Holdout storm-window leakage: gap={gap_cal_ev_h:.1f}h < {min_gap_hours}h"
        )
    return round(gap_tr_cal_h, 1), round(gap_cal_ev_h, 1)


class GlobalV33Trainer:
    """Modular trainer + causal walk-forward evaluator for Cirque-3.3-Global / MH."""

    def __init__(
        self,
        *,
        version: str = MODEL_VERSION_GLOBAL,
        seeds: Sequence[int] = DEFAULT_SEEDS,
        horizons: Sequence[int] = MH_HORIZONS,
        epochs: int = 65,
        fast_smoke: bool = False,
        allow_numpy_smoke: bool = False,
    ) -> None:
        self.version = version
        self.seeds = tuple(seeds)
        self.horizons = tuple(horizons)
        self.epochs = epochs
        self.fast_smoke = fast_smoke
        self.allow_numpy_smoke = allow_numpy_smoke

    def fit(
        self,
        train_rows: Sequence[Mapping[str, Any]],
        cal_rows: Sequence[Mapping[str, Any]],
        holdout_rows: Sequence[Mapping[str, Any]],
    ) -> dict[str, Any]:
        """Train residual 3-family teacher, distill monotonic GPU MLP, and run causal backtest."""
        gap_tr_cal_h, gap_cal_ev_h = _verify_chronological_splits(
            train_rows, cal_rows, holdout_rows
        )
        x_tr_14, x_tr_teacher, base_tr = extract_v33_features(train_rows)
        x_cal_14, _, _ = extract_v33_features(cal_rows)
        x_ev_14, _, base_ev = extract_v33_features(holdout_rows)

        y_tr = np.maximum(0.0, np.array([float(r["obs_snow_cm"]) for r in train_rows]))
        y_cal = np.maximum(0.0, np.array([float(r["obs_snow_cm"]) for r in cal_rows]))
        y_ev = np.maximum(0.0, np.array([float(r["obs_snow_cm"]) for r in holdout_rows]))
        g_tr = np.array([str(r["station_id"]) for r in train_rows])

        teacher_oof = train_residual_3family_teacher_oof(
            x_tr_teacher,
            y_tr,
            base_tr,
            g_tr,
            seed=self.seeds[0] + 288,
            n_splits=3 if self.fast_smoke else 5,
            fast_smoke=self.fast_smoke,
        )
        teacher_oof_metrics = compute_v33_metrics(y_tr, teacher_oof)

        best_mlp: dict[str, Any] | None = None
        best_val = math.inf
        best_seed = self.seeds[0]
        seed_history: list[dict[str, Any]] = []
        for seed in self.seeds:
            mlp_dict, val_pinball = train_distilled_quantile_mlp(
                x_tr_14,
                y_tr,
                teacher_oof,
                x_cal_14,
                y_cal,
                seed=seed,
                epochs=12 if self.fast_smoke else self.epochs,
                allow_numpy_smoke=self.allow_numpy_smoke,
            )
            seed_history.append({"seed": int(seed), "cal_pinball": round(float(val_pinball), 5)})
            if val_pinball < best_val:
                best_val = val_pinball
                best_mlp = mlp_dict
                best_seed = seed

        if best_mlp is None:
            raise RuntimeError("No student seed produced a finite calibration pinball loss")

        holdout_preds = se.evaluate_exported_mlp(x_ev_14, best_mlp, apply_conformal=True)
        physics_q = np.column_stack(
            [np.maximum(0.0, base_ev * 0.72), base_ev, base_ev * 1.32]
        )
        physics_metrics = compute_v33_metrics(y_ev, physics_q)
        holdout_metrics = compute_v33_metrics(y_ev, holdout_preds)

        wf_records: list[WalkForwardRecord] = []
        for idx, (row, pred) in enumerate(zip(holdout_rows, holdout_preds, strict=True)):
            h_val = int(_finite_or(row.get("horizon_hours"), 24))
            end_ms = _parse_iso_ms(row.get("target_window_end") or row.get("date"), idx * DAY_MS)
            issued_ms = _parse_iso_ms(row.get("issued_at"), end_ms - h_val * 3600_000)
            wf_records.append(
                WalkForwardRecord(
                    station_id=str(row["station_id"]),
                    horizon_hours=h_val,
                    issued_at_ms=issued_ms,
                    target_window_end_ms=end_ms,
                    observed_snow_cm=max(0.0, float(row["obs_snow_cm"])),
                    p10_cm=float(pred[0]),
                    p50_cm=float(pred[1]),
                    p90_cm=float(pred[2]),
                    truth_source=str(row.get("truth_source", "station")),
                )
            )
        walk_forward = run_causal_walk_forward_backtest(wf_records)
        wf_summary = {k: v for k, v in walk_forward.items() if k != "calibrated_predictions"}

        return {
            "version": self.version,
            "best_seed": int(best_seed),
            "best_val_pinball": round(float(best_val), 5),
            "seed_history": seed_history,
            "boundary_gaps_hours": {"train_to_cal": gap_tr_cal_h, "cal_to_holdout": gap_cal_ev_h},
            "teacher_oof": teacher_oof_metrics,
            "physics_baseline_holdout": physics_metrics,
            "holdout_raw_mlp": holdout_metrics,
            "walk_forward": wf_summary,
            "mlp": best_mlp,
            "holdout_predictions": holdout_preds,
            "walk_forward_calibrated_predictions": walk_forward["calibrated_predictions"],
        }


def format_v33_markdown_report(
    result: Mapping[str, Any],
    *,
    artifact_kb: float,
    qc_stats: Mapping[str, int] | None = None,
    synthetic_only: bool = False,
) -> str:
    """Format a concise Markdown report comparing Physics Baseline, v3.3 MLP, and Causal Cal."""
    phys = result["physics_baseline_holdout"]
    raw = result["holdout_raw_mlp"]
    wf = result["walk_forward"]
    cal = wf["calibrated"]
    comp = wf["comparison"]

    data_mode = "SYNTHETIC SMOKE (NOT SHIPPABLE)" if synthetic_only else "REAL CORPUS"
    lines = [
        f"# {result['version']} ({PHYSICS_REVISION}) Training & Walk-Forward Report",
        "",
        f"- **Data Mode**: `{data_mode}`",
        (
            f"- **Best Seed**: `{result['best_seed']}` "
            f"(cal pinball `{result['best_val_pinball']:.5f}`)"
        ),
        f"- **Artifact Size**: `{artifact_kb:.2f} KB` (budget `< 300 KB`)",
        (
            f"- **Split Gaps**: train->cal `{result['boundary_gaps_hours']['train_to_cal']:.1f}h`, "
            f"cal->holdout `{result['boundary_gaps_hours']['cal_to_holdout']:.1f}h`"
        ),
    ]
    if qc_stats:
        lines.append(
            f"- **SNOTEL QC**: kept `{qc_stats['kept_rows']:,}` / `{qc_stats['input_rows']:,}` "
            f"(dropped sentinel={qc_stats['dropped_nonfinite_or_sentinel']}, "
            f"range={qc_stats['dropped_out_of_range']}, slr={qc_stats['dropped_slr_qc']})"
        )
    lines.extend(
        [
            "",
            "## Holdout Proper Scoring Comparison",
            "",
            "| Model | MAE (cm) | CRPS (cm) | Winkler80 (cm) | 80% Cov | Brier 6\" | Brier 12\" |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
            (
                f"| Physics v3.3 Baseline | {phys['mae_cm']:.3f} | {phys['crps_cm']:.3f} | "
                f"{phys['winkler80_cm']:.3f} | {phys['coverage_80pct'] * 100:.1f}% | "
                f"{phys['brier_6in']:.4f} | {phys['brier_12in']:.4f} |"
            ),
            (
                f"| {result['version']} (MLP + Mondrian) | {raw['mae_cm']:.3f} | "
                f"{raw['crps_cm']:.3f} | {raw['winkler80_cm']:.3f} | "
                f"{raw['coverage_80pct'] * 100:.1f}% | {raw['brier_6in']:.4f} | "
                f"{raw['brier_12in']:.4f} |"
            ),
            (
                f"| {result['version']} + Causal Online Cal | {cal['mae_cm']:.3f} | "
                f"{cal['crps_cm']:.3f} | {cal['winkler80_cm']:.3f} | "
                f"{cal['coverage_80pct'] * 100:.1f}% | {cal['brier_6in']:.4f} | "
                f"{cal['brier_12in']:.4f} |"
            ),
            "",
            (
                f"- **Walk-Forward Causal Delta**: `dMAE={comp['delta_mae_cm']:+.3f} cm`, "
                f"`dCRPS={comp['delta_crps_cm']:+.3f} cm`, "
                f"`dWinkler80={comp['delta_winkler80_cm']:+.3f} cm`, "
                f"`paired CRPS z={comp['paired_crps_z_score']}` "
                f"({wf['calibrated_window_count']}/{wf['evaluated_count']} calibrated causally)"
            ),
            "",
        ]
    )
    return "\n".join(lines)


def _load_corpus_rows(parquet_path: Path) -> list[dict[str, Any]]:
    import pandas as pd

    if not parquet_path.is_file():
        raise FileNotFoundError(f"Corpus Parquet not found: {parquet_path}")
    df = pd.read_parquet(parquet_path)
    return df.to_dict(orient="records")


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Train and walk-forward evaluate Cirque-3.3-Global / Multi-Horizon models."
    )
    parser.add_argument(
        "--corpus",
        type=Path,
        default=None,
        help="Path to aligned storm Parquet (or set CIRQUE_CORPUS_PARQUET).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path(os.environ.get("CIRQUE_ARTIFACTS_DIR") or "artifacts"),
        help="Directory for exported edge JSON and benchmark reports.",
    )
    parser.add_argument(
        "--base-model",
        type=Path,
        default=None,
        help="Optional prior edge JSON whose scalar weights are inherited.",
    )
    parser.add_argument(
        "--mode",
        choices=("global", "multi-horizon", "both"),
        default="both",
        help="Train 24h global, 24/48/72h multi-horizon, or both.",
    )
    parser.add_argument("--seed", type=int, default=42, help="Primary random seed.")
    parser.add_argument(
        "--smoke",
        action="store_true",
        help="Run a fast synthetic smoke benchmark (outputs .synthetic.json, never shippable).",
    )
    parser.add_argument(
        "--allow-numpy-smoke",
        action="store_true",
        help="Allow pure-NumPy MLP export in smoke mode when PyTorch is unavailable.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    random.seed(args.seed)
    np.random.seed(args.seed)
    try:
        import torch

        torch.manual_seed(args.seed)
    except ImportError:
        pass

    corpus_env = os.environ.get("CIRQUE_CORPUS_PARQUET")
    corpus_path = args.corpus or (Path(corpus_env) if corpus_env else None)
    synthetic_only = args.smoke or corpus_path is None
    if synthetic_only and corpus_path is not None:
        synthetic_only = True

    if corpus_path is not None and not args.smoke:
        raw_rows = _load_corpus_rows(corpus_path)
    else:
        raw_rows = build_synthetic_v33_corpus(seed=args.seed)

    clean_rows, qc_stats = filter_snotel_qc_rows(raw_rows)
    scalar_weights: Mapping[str, float] | None = None
    if args.base_model is not None:
        base_payload = json.loads(args.base_model.read_text(encoding="utf-8"))
        validate_edge_model_payload(base_payload)
        scalar_weights = base_payload

    args.output_dir.mkdir(parents=True, exist_ok=True)
    modes = ("global", "multi-horizon") if args.mode == "both" else (args.mode,)
    seeds = (args.seed, args.seed + 66) if args.smoke else DEFAULT_SEEDS

    for mode in modes:
        is_mh = mode == "multi-horizon"
        horizons = MH_HORIZONS if is_mh else (24,)
        subset = [
            r for r in clean_rows if int(_finite_or(r.get("horizon_hours"), 24)) in horizons
        ]
        train_rows = [r for r in subset if int(r["season"]) <= 2023]
        cal_rows = [r for r in subset if int(r["season"]) == 2024]
        holdout_rows = [r for r in subset if int(r["season"]) == 2025]

        version = MODEL_VERSION_MH if is_mh else MODEL_VERSION_GLOBAL
        trainer = GlobalV33Trainer(
            version=version,
            seeds=seeds,
            horizons=horizons,
            fast_smoke=args.smoke,
            allow_numpy_smoke=args.allow_numpy_smoke or args.smoke,
        )
        res = trainer.fit(train_rows, cal_rows, holdout_rows)
        out_name = f"{version}.json"
        artifact_path, size_bytes = export_v33_edge_artifact(
            args.output_dir / out_name,
            res["mlp"],
            version=version,
            scalar_weights=scalar_weights,
            metadata={
                "horizons": list(horizons),
                "bestSeed": res["best_seed"],
                "bestValPinball": res["best_val_pinball"],
                "holdoutMetrics": res["holdout_raw_mlp"],
                "walkForwardComparison": res["walk_forward"]["comparison"],
                "qcStats": qc_stats,
            },
            synthetic_only=synthetic_only,
        )
        size_kb = round(size_bytes / 1024.0, 2)
        report_payload = {
            "generated_at": datetime.now(UTC).isoformat(),
            "version": version,
            "physics_revision": PHYSICS_REVISION,
            "synthetic_only": synthetic_only,
            "artifact_path": str(artifact_path),
            "artifact_kb": size_kb,
            "qc_stats": qc_stats,
            **{
                k: v
                for k, v in res.items()
                if k not in ("mlp", "holdout_predictions", "walk_forward_calibrated_predictions")
            },
        }
        atomic_write_text(
            args.output_dir / f"scientific_benchmark_{version.replace('-', '_')}.json",
            json.dumps(report_payload, indent=2),
        )
        atomic_write_text(
            args.output_dir / f"scientific_benchmark_{version.replace('-', '_')}.md",
            format_v33_markdown_report(
                res, artifact_kb=size_kb, qc_stats=qc_stats, synthetic_only=synthetic_only
            ),
        )
        print(
            f"[{version}] artifact={artifact_path.name} ({size_kb:.1f} KB) | "
            f"MAE={res['holdout_raw_mlp']['mae_cm']:.3f} | "
            f"CRPS={res['holdout_raw_mlp']['crps_cm']:.3f} | "
            f"Winkler80={res['holdout_raw_mlp']['winkler80_cm']:.3f} | "
            f"Cov80={res['holdout_raw_mlp']['coverage_80pct'] * 100:.1f}%",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
