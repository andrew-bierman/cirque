"""Feature engineering for mountain SLR and snow accumulation models."""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from cirque_engine.physics.elevation import wet_bulb_temp_c
from cirque_engine.physics.snow_quality import kuchera_slr

FEATURE_NAMES: tuple[str, ...] = (
    "temp_c",
    "rh_pct",
    "wind_kph",
    "precip_mm",
    "lapse_rate",
    "elevation_m",
    "aspect_sin",
    "aspect_cos",
    "slope_deg",
    "temp_500hpa_proxy",
    "storm_intensity",
    "wet_bulb_c",
    "dgz_proximity",
    "wind_compaction",
    "dewpoint_depression_c",
    "kuchera_prior",
)


@dataclass(frozen=True, slots=True)
class StormFeatureInput:
    temp_c: float
    rh_pct: float
    wind_kph: float
    precip_mm: float
    lapse_rate: float
    elevation_m: float
    aspect_deg: float = 330.0
    slope_deg: float = 22.0
    temp_500hpa_proxy: float | None = None
    storm_intensity: float | None = None


def _finite(value: object, name: str) -> float:
    """Coerce a feature input to float, rejecting NaN/inf/None/bool with the field name."""
    if isinstance(value, bool) or value is None:
        raise ValueError(f"StormFeatureInput.{name} must be a finite number, got {value!r}")
    try:
        parsed = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"StormFeatureInput.{name} must be a finite number, got {value!r}"
        ) from exc
    if not math.isfinite(parsed):
        raise ValueError(f"StormFeatureInput.{name} must be finite, got {value!r}")
    return parsed


def estimate_temp_500hpa_proxy(
    temp_c: float,
    elevation_m: float,
    lapse_rate: float = 6.2,
) -> float:
    """Estimate 500 hPa (~5,570 m) air temperature when upper-air sounding is unavailable."""
    dz_km = max(0.0, (5570.0 - elevation_m) / 1000.0)
    # Environmental upper-troposphere lapse rate is typically ~0.4 C/km steeper than surface band.
    upper_lapse = max(5.5, min(7.4, lapse_rate + 0.35))
    return round(temp_c - upper_lapse * dz_km, 2)


def compute_storm_intensity(precip_mm: float, wind_kph: float, rh_pct: float) -> float:
    """Dimensionless storm forcing proxy combining precip rate, wind transport, and moisture."""
    moisture = max(0.0, min(1.0, (rh_pct - 40.0) / 60.0))
    return round(precip_mm * (1.0 + wind_kph / 60.0) * (0.5 + 0.5 * moisture), 4)


def extract_feature_vector(sample: StormFeatureInput) -> np.ndarray:
    """Convert a StormFeatureInput into a 1D float64 vector matching FEATURE_NAMES."""
    temp_c = _finite(sample.temp_c, "temp_c")
    rh_pct = _finite(sample.rh_pct, "rh_pct")
    wind_kph = _finite(sample.wind_kph, "wind_kph")
    precip_mm = _finite(sample.precip_mm, "precip_mm")
    lapse_rate = _finite(sample.lapse_rate, "lapse_rate")
    elevation_m = _finite(sample.elevation_m, "elevation_m")
    aspect_deg = _finite(sample.aspect_deg, "aspect_deg")
    slope_deg = _finite(sample.slope_deg, "slope_deg")

    aspect_rad = math.radians(aspect_deg % 360.0)
    t500 = (
        _finite(sample.temp_500hpa_proxy, "temp_500hpa_proxy")
        if sample.temp_500hpa_proxy is not None
        else estimate_temp_500hpa_proxy(temp_c, elevation_m, lapse_rate)
    )
    intensity = (
        _finite(sample.storm_intensity, "storm_intensity")
        if sample.storm_intensity is not None
        else compute_storm_intensity(precip_mm, wind_kph, rh_pct)
    )
    wet_bulb_c = wet_bulb_temp_c(temp_c, rh_pct)
    # z * z (not z ** 2) so absurd temperatures give 0.0 instead of OverflowError.
    dgz_z = (temp_c + 14.0) / 4.5
    dgz_proximity = math.exp(-(dgz_z * dgz_z))
    wind_compaction = max(0.0, wind_kph - 18.0) * (1.0 + max(0.0, -temp_c) / 20.0)
    dewpoint_depression_c = max(0.0, (100.0 - rh_pct) / 5.0)
    kuchera_prior = kuchera_slr(
        temp_c=temp_c,
        rh_pct=rh_pct,
        wind_kph=wind_kph,
        temp_500hpa_proxy_c=t500,
    )
    vector = np.array(
        [
            temp_c,
            rh_pct,
            wind_kph,
            precip_mm,
            lapse_rate,
            elevation_m,
            math.sin(aspect_rad),
            math.cos(aspect_rad),
            slope_deg,
            float(t500),
            float(intensity),
            float(wet_bulb_c),
            float(dgz_proximity),
            float(wind_compaction),
            float(dewpoint_depression_c),
            float(kuchera_prior),
        ],
        dtype=np.float64,
    )
    if vector.shape != (len(FEATURE_NAMES),):
        raise RuntimeError(
            f"Feature vector has {vector.shape[0]} values but FEATURE_NAMES lists "
            f"{len(FEATURE_NAMES)}"
        )
    if not np.all(np.isfinite(vector)):
        bad = [FEATURE_NAMES[i] for i in np.flatnonzero(~np.isfinite(vector))]
        raise ValueError(f"Derived storm features are non-finite (overflow?): {bad}")
    return vector


def extract_feature_matrix(samples: Sequence[StormFeatureInput]) -> np.ndarray:
    """Convert a sequence of StormFeatureInput objects into an (N, 16) feature matrix."""
    if not samples:
        return np.empty((0, len(FEATURE_NAMES)), dtype=np.float64)
    return np.vstack([extract_feature_vector(s) for s in samples])
