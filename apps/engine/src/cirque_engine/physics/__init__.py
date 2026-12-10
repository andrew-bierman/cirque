"""Mountain meteorology physics: lapse-rate downscaling, snow line, orography, and SLR."""

from cirque_engine.physics.elevation import (
    apparent_temperature_c,
    downscale_band_meteorology,
    downscale_temperature_c,
    effective_lapse_rate_c_per_km,
    freezing_and_snow_line_m,
    orographic_precip_factor,
    scale_ridge_wind,
    wet_bulb_temp_c,
)
from cirque_engine.physics.snow_quality import (
    classify_snow_quality,
    compute_powder_score,
    compute_wind_hold_risk,
    kuchera_slr,
)

__all__ = [
    "apparent_temperature_c",
    "classify_snow_quality",
    "compute_powder_score",
    "compute_wind_hold_risk",
    "downscale_band_meteorology",
    "downscale_temperature_c",
    "effective_lapse_rate_c_per_km",
    "freezing_and_snow_line_m",
    "kuchera_slr",
    "orographic_precip_factor",
    "scale_ridge_wind",
    "wet_bulb_temp_c",
]
