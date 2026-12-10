"""Machine learning feature engineering, SLR ensemble, bias correction, and training."""

from cirque_engine.ml.bias_blend import (
    BiasBlendConfig,
    ModelBiasParams,
    apply_precip_bias_correction,
    blend_model_precip,
    calibrate_snow_quantiles,
    default_bias_blend_config,
    fit_bias_blend_config,
)
from cirque_engine.ml.features import (
    FEATURE_NAMES,
    StormFeatureInput,
    estimate_temp_500hpa_proxy,
    extract_feature_matrix,
    extract_feature_vector,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel

__all__ = [
    "FEATURE_NAMES",
    "BiasBlendConfig",
    "ModelBiasParams",
    "SlrEnsembleModel",
    "StormFeatureInput",
    "apply_precip_bias_correction",
    "blend_model_precip",
    "calibrate_snow_quantiles",
    "default_bias_blend_config",
    "estimate_temp_500hpa_proxy",
    "extract_feature_matrix",
    "extract_feature_vector",
    "fit_bias_blend_config",
]
