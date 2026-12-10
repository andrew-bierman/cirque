"""Clean-room Random Forest + LightGBM SLR predictor with JSON weight export.

Methodology inspired by Pletcher et al. (2024) & Veals et al. (2025) Little Cottonwood
Canyon automated snow-to-liquid ratio studies, implemented clean-room using Cirque
meteorological features and falling back to the Kuchera physics baseline.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from lightgbm import LGBMRegressor
from sklearn.ensemble import RandomForestRegressor

from cirque_engine.ml.features import FEATURE_NAMES, StormFeatureInput, extract_feature_matrix
from cirque_engine.physics.snow_quality import kuchera_slr


def _export_sklearn_tree(tree_: Any) -> list[dict[str, Any]]:
    """Serialize an sklearn DecisionTreeRegressor internal tree_ into flat node dicts."""
    nodes: list[dict[str, Any]] = []
    for idx in range(tree_.node_count):
        left = int(tree_.children_left[idx])
        right = int(tree_.children_right[idx])
        is_leaf = left == -1 and right == -1
        nodes.append(
            {
                "f": -1 if is_leaf else int(tree_.feature[idx]),
                "t": 0.0 if is_leaf else round(float(tree_.threshold[idx]), 6),
                "l": left,
                "r": right,
                "v": round(float(tree_.value[idx][0][0]), 6) if is_leaf else 0.0,
            }
        )
    return nodes


def _export_lgbm_node(node: dict[str, Any], out: list[dict[str, Any]]) -> int:
    """Recursively flatten a LightGBM dump_model tree node into flat node dicts."""
    idx = len(out)
    if "leaf_value" in node:
        out.append(
            {
                "f": -1,
                "t": 0.0,
                "l": -1,
                "r": -1,
                "v": round(float(node["leaf_value"]), 6),
            }
        )
        return idx

    # Reserve slot before recursing so indices remain valid.
    out.append({"f": 0, "t": 0.0, "l": -1, "r": -1, "v": 0.0})
    left_idx = _export_lgbm_node(node["left_child"], out)
    right_idx = _export_lgbm_node(node["right_child"], out)
    out[idx] = {
        "f": int(node["split_feature"]),
        "t": round(float(node["threshold"]), 6),
        "l": left_idx,
        "r": right_idx,
        "v": 0.0,
    }
    return idx


def _eval_flat_tree(nodes: list[dict[str, Any]], x: np.ndarray) -> float:
    """Evaluate a serialized flat tree on a 1D feature vector."""
    idx = 0
    while True:
        node = nodes[idx]
        feat = node["f"]
        if feat == -1:
            return float(node["v"])
        idx = node["l"] if float(x[feat]) <= float(node["t"]) else node["r"]


def _eval_forest(trees: list[list[dict[str, Any]]], x: np.ndarray, reduce: str) -> float:
    if not trees:
        return 0.0
    preds = [_eval_flat_tree(tree, x) for tree in trees]
    if reduce == "mean":
        return float(sum(preds) / len(preds))
    return float(sum(preds))


@dataclass
class SlrEnsembleModel:
    """Random Forest + LightGBM SLR ensemble with portable JSON tree weights."""

    version: str = "slr-rf-lgbm-v1"
    rf_weight: float = 0.45
    lgbm_weight: float = 0.55
    physics_blend_weight: float = 0.15
    rf_trees: list[list[dict[str, Any]]] = field(default_factory=list)
    lgbm_trees: list[list[dict[str, Any]]] = field(default_factory=list)
    _rf_estimator: RandomForestRegressor | None = field(default=None, repr=False)
    _lgbm_estimator: LGBMRegressor | None = field(default=None, repr=False)

    @property
    def is_trained(self) -> bool:
        return bool(self.rf_trees and self.lgbm_trees)

    def fit(
        self,
        X: np.ndarray,
        y: np.ndarray,
        random_state: int = 42,
        n_estimators_rf: int = 20,
        max_depth_rf: int = 6,
        n_estimators_lgbm: int = 28,
        max_depth_lgbm: int = 4,
    ) -> SlrEnsembleModel:
        """Fit Random Forest and LightGBM regressors and serialize trees to portable JSON."""
        if X.shape[0] < 10:
            raise ValueError("Need at least 10 training samples to fit SlrEnsembleModel")

        rf = RandomForestRegressor(
            n_estimators=n_estimators_rf,
            max_depth=max_depth_rf,
            min_samples_leaf=4,
            random_state=random_state,
            n_jobs=1,
        )
        rf.fit(X, y)

        lgbm = LGBMRegressor(
            n_estimators=n_estimators_lgbm,
            max_depth=max_depth_lgbm,
            num_leaves=15,
            learning_rate=0.09,
            min_child_samples=8,
            subsample=0.85,
            colsample_bytree=0.9,
            random_state=random_state,
            n_jobs=1,
            verbose=-1,
        )
        lgbm.fit(X, y)

        self._rf_estimator = rf
        self._lgbm_estimator = lgbm
        self.rf_trees = [_export_sklearn_tree(est.tree_) for est in rf.estimators_]

        dumped = lgbm.booster_.dump_model()
        self.lgbm_trees = []
        for tree_info in dumped.get("tree_info", []):
            flat: list[dict[str, Any]] = []
            _export_lgbm_node(tree_info["tree_structure"], flat)
            self.lgbm_trees.append(flat)
        return self

    def predict_raw_ml(self, X: np.ndarray) -> np.ndarray:
        """Predict pure ML ensemble SLR using JSON-serialized trees."""
        if not self.is_trained:
            raise RuntimeError("SlrEnsembleModel has no trained weights loaded.")

        out = np.empty(X.shape[0], dtype=np.float64)
        for i in range(X.shape[0]):
            row = X[i]
            rf_pred = _eval_forest(self.rf_trees, row, reduce="mean")
            lgbm_pred = _eval_forest(self.lgbm_trees, row, reduce="sum")
            out[i] = self.rf_weight * rf_pred + self.lgbm_weight * lgbm_pred
        return np.clip(out, 0.0, 26.0)

    def predict_sample(self, sample: StormFeatureInput) -> float:
        """Predict SLR for a single meteorological sample, falling back to Kuchera physics."""
        physics = kuchera_slr(
            temp_c=sample.temp_c,
            rh_pct=sample.rh_pct,
            wind_kph=sample.wind_kph,
            temp_500hpa_proxy_c=sample.temp_500hpa_proxy,
        )
        if physics <= 0.0 or not self.is_trained:
            return physics

        X = extract_feature_matrix([sample])
        ml_pred = float(self.predict_raw_ml(X)[0])
        blended = (1.0 - self.physics_blend_weight) * ml_pred + self.physics_blend_weight * physics
        return round(max(0.0, min(25.0, blended)), 2)

    def predict_batch(self, samples: list[StormFeatureInput]) -> np.ndarray:
        """Predict SLR for a list of StormFeatureInput records."""
        if not samples:
            return np.empty(0, dtype=np.float64)

        physics = np.array(
            [
                kuchera_slr(
                    temp_c=s.temp_c,
                    rh_pct=s.rh_pct,
                    wind_kph=s.wind_kph,
                    temp_500hpa_proxy_c=s.temp_500hpa_proxy,
                )
                for s in samples
            ],
            dtype=np.float64,
        )
        if not self.is_trained:
            return physics

        X = extract_feature_matrix(samples)
        ml_pred = self.predict_raw_ml(X)
        blended = (1.0 - self.physics_blend_weight) * ml_pred + self.physics_blend_weight * physics
        blended = np.where(physics <= 0.0, 0.0, blended)
        return np.round(np.clip(blended, 0.0, 25.0), 2)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "features": list(FEATURE_NAMES),
            "rfWeight": self.rf_weight,
            "lgbmWeight": self.lgbm_weight,
            "physicsBlendWeight": self.physics_blend_weight,
            "rfTrees": self.rf_trees,
            "lgbmTrees": self.lgbm_trees,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> SlrEnsembleModel:
        return cls(
            version=str(data.get("version", "slr-rf-lgbm-v1")),
            rf_weight=float(data.get("rfWeight", 0.45)),
            lgbm_weight=float(data.get("lgbmWeight", 0.55)),
            physics_blend_weight=float(data.get("physicsBlendWeight", 0.15)),
            rf_trees=list(data.get("rfTrees", [])),
            lgbm_trees=list(data.get("lgbmTrees", [])),
        )

    @classmethod
    def from_weights_file(cls, path: Path | str) -> SlrEnsembleModel:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        slr_block = raw.get("slrModel", raw)
        return cls.from_dict(slr_block)
