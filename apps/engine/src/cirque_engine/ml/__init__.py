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
from cirque_engine.ml.joint_quantile import (
    SLR_FEATURE_NAMES,
    SWE_FEATURE_NAMES,
    EdgeModelV3,
    JointQuantileFeatures,
    JointQuantilePrediction,
    ProbabilisticEvalRecord,
    ProbabilisticSkillReport,
    evaluate_probabilistic_skill,
    export_edge_model_v3,
    predict_joint_quantile_snow,
)
from cirque_engine.ml.slr_model import SlrEnsembleModel

__all__ = [
    "FEATURE_NAMES",
    "SLR_FEATURE_NAMES",
    "SWE_FEATURE_NAMES",
    "BiasBlendConfig",
    "EdgeModelV3",
    "JointQuantileFeatures",
    "JointQuantilePrediction",
    "ModelBiasParams",
    "ProbabilisticEvalRecord",
    "ProbabilisticSkillReport",
    "SlrEnsembleModel",
    "StormFeatureInput",
    "apply_precip_bias_correction",
    "blend_model_precip",
    "calibrate_snow_quantiles",
    "default_bias_blend_config",
    "estimate_temp_500hpa_proxy",
    "evaluate_probabilistic_skill",
    "export_edge_model_v3",
    "extract_feature_matrix",
    "extract_feature_vector",
    "fit_bias_blend_config",
    "predict_joint_quantile_snow",
]
