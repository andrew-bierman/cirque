"""Clean-room Random Forest + LightGBM SLR predictor with JSON weight export.

Methodology inspired by Pletcher et al. (2024) & Veals et al. (2025) Little Cottonwood
Canyon automated snow-to-liquid ratio studies, implemented clean-room using Cirque
meteorological features and falling back to the Kuchera physics baseline.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from lightgbm import LGBMRegressor
from scipy.optimize import minimize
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


def _require_finite_scalar(value: Any, name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(parsed):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return parsed


def _require_int(value: Any, name: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"{name} must be an int, got {value!r}")
    return value


def _validate_flat_tree(
    nodes: Any,
    n_features: int,
    tree_label: str = "tree",
) -> list[dict[str, Any]]:
    """Validate serialized flat tree structure, indices, thresholds, values, and acyclicity."""
    if not isinstance(nodes, Sequence) or isinstance(nodes, (str, bytes)) or len(nodes) == 0:
        raise ValueError(f"{tree_label} must be a non-empty list of node dicts")

    n_nodes = len(nodes)
    normalized: list[dict[str, Any]] = []
    required_keys = ("f", "t", "l", "r", "v")
    for idx, node in enumerate(nodes):
        if not isinstance(node, Mapping):
            raise ValueError(f"{tree_label}[{idx}] must be a mapping")
        for key in required_keys:
            if key not in node:
                raise ValueError(f"{tree_label}[{idx}] missing required key {key!r}")
        feat = _require_int(node["f"], f"{tree_label}[{idx}]['f']")
        thresh = _require_finite_scalar(node["t"], f"{tree_label}[{idx}]['t']")
        left = _require_int(node["l"], f"{tree_label}[{idx}]['l']")
        right = _require_int(node["r"], f"{tree_label}[{idx}]['r']")
        val = _require_finite_scalar(node["v"], f"{tree_label}[{idx}]['v']")
        if feat != -1:
            if feat < 0 or feat >= n_features:
                raise ValueError(
                    f"{tree_label}[{idx}] feature index {feat} out of bounds [0, {n_features})"
                )
            if left < 0 or left >= n_nodes:
                raise ValueError(
                    f"{tree_label}[{idx}] left child {left} out of bounds [0, {n_nodes})"
                )
            if right < 0 or right >= n_nodes:
                raise ValueError(
                    f"{tree_label}[{idx}] right child {right} out of bounds [0, {n_nodes})"
                )
        normalized.append({"f": feat, "t": thresh, "l": left, "r": right, "v": val})

    # Detect cycles reachable from root (node 0) using iterative 3-color DFS.
    state = [0] * n_nodes  # 0=unvisited, 1=visiting, 2=visited
    stack: list[tuple[int, bool]] = [(0, False)]
    while stack:
        curr, expanded = stack.pop()
        if expanded:
            state[curr] = 2
            continue
        if state[curr] == 2:
            continue
        if state[curr] == 1:
            raise ValueError(f"{tree_label}: cycle detected at node {curr}")
        state[curr] = 1
        stack.append((curr, True))
        node = normalized[curr]
        if node["f"] != -1:
            for child in (node["l"], node["r"]):
                if state[child] == 1:
                    raise ValueError(f"{tree_label}: cycle detected at node {child}")
                if state[child] == 0:
                    stack.append((child, False))

    return normalized


def _validate_forest(
    trees: Any,
    n_features: int,
    forest_label: str = "forest",
) -> list[list[dict[str, Any]]]:
    if not isinstance(trees, Sequence) or isinstance(trees, (str, bytes)):
        raise ValueError(f"{forest_label} must be a list of trees")
    return [
        _validate_flat_tree(tree, n_features=n_features, tree_label=f"{forest_label}[{i}]")
        for i, tree in enumerate(trees)
    ]


def _eval_flat_tree(nodes: list[dict[str, Any]], x: np.ndarray) -> float:
    """Evaluate a serialized flat tree on a 1D feature vector."""
    if not nodes:
        raise ValueError("Cannot evaluate empty flat tree")
    if x.ndim != 1:
        raise ValueError(f"Expected 1D feature vector, got shape {x.shape}")

    n_nodes = len(nodes)
    n_features = x.shape[0]
    idx = 0
    for _ in range(n_nodes):
        if not isinstance(idx, int) or isinstance(idx, bool) or idx < 0 or idx >= n_nodes:
            raise ValueError(f"Tree node index {idx!r} out of bounds [0, {n_nodes})")
        node = nodes[idx]
        if not isinstance(node, Mapping):
            raise ValueError(f"Tree node {idx} must be a mapping")
        feat = node.get("f")
        if not isinstance(feat, int) or isinstance(feat, bool):
            raise ValueError(f"Invalid feature index {feat!r} at tree node {idx}")
        if feat == -1:
            val = _require_finite_scalar(node.get("v"), f"node[{idx}]['v']")
            return val
        if feat < 0 or feat >= n_features:
            raise ValueError(
                f"Feature index {feat} out of bounds for feature vector of length {n_features}"
            )
        x_val = float(x[feat])
        if not math.isfinite(x_val):
            raise ValueError(f"Feature value at index {feat} must be finite, got {x_val!r}")
        thresh = _require_finite_scalar(node.get("t"), f"node[{idx}]['t']")
        next_idx = node.get("l") if x_val <= thresh else node.get("r")
        if (
            not isinstance(next_idx, int)
            or isinstance(next_idx, bool)
            or next_idx < 0
            or next_idx >= n_nodes
        ):
            raise ValueError(f"Tree child index {next_idx!r} out of bounds [0, {n_nodes})")
        idx = next_idx

    raise ValueError(f"Cycle or non-terminating traversal in flat tree of {n_nodes} nodes")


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

    version: str = "slr-rf-lgbm-v2"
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
        n_estimators_rf: int = 40,
        max_depth_rf: int = 6,
        n_estimators_lgbm: int = 45,
        max_depth_lgbm: int = 3,
    ) -> SlrEnsembleModel:
        """Fit Random Forest and L1-regularized LightGBM regressors and serialize trees."""
        if X.shape[0] < 10:
            raise ValueError("Need at least 10 training samples to fit SlrEnsembleModel")
        if not (np.all(np.isfinite(X)) and np.all(np.isfinite(y))):
            raise ValueError(
                "SlrEnsembleModel training arrays X and y must contain only finite values"
            )

        rf = RandomForestRegressor(
            n_estimators=n_estimators_rf,
            max_depth=max_depth_rf,
            min_samples_leaf=8,
            random_state=random_state,
            n_jobs=1,
        )
        rf.fit(X, y)

        lgbm = LGBMRegressor(
            objective="regression_l1",
            n_estimators=n_estimators_lgbm,
            max_depth=max_depth_lgbm,
            num_leaves=min(6, max(4, 2**max_depth_lgbm - 1)),
            learning_rate=0.05,
            min_child_samples=15,
            reg_alpha=1.0,
            reg_lambda=3.0,
            subsample=0.85,
            colsample_bytree=0.85,
            random_state=random_state,
            n_jobs=1,
            deterministic=True,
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

    def tune_blend_weights(
        self,
        val_samples: Sequence[StormFeatureInput],
        val_y: np.ndarray,
    ) -> SlrEnsembleModel:
        """Optimize (rf_weight, lgbm_weight, physics_blend_weight) strictly on validation split."""
        if not self.is_trained or len(val_samples) < 10:
            return self

        y_true = np.asarray(val_y, dtype=np.float64)
        X_val = extract_feature_matrix(val_samples)
        rf_preds = np.array(
            [_eval_forest(self.rf_trees, X_val[i], reduce="mean") for i in range(X_val.shape[0])],
            dtype=np.float64,
        )
        lgbm_preds = np.array(
            [_eval_forest(self.lgbm_trees, X_val[i], reduce="sum") for i in range(X_val.shape[0])],
            dtype=np.float64,
        )
        physics = np.array(
            [
                kuchera_slr(
                    temp_c=s.temp_c,
                    rh_pct=s.rh_pct,
                    wind_kph=s.wind_kph,
                    temp_500hpa_proxy_c=s.temp_500hpa_proxy,
                )
                for s in val_samples
            ],
            dtype=np.float64,
        )

        def _val_mae(rf_w: float, phys_w: float) -> float:
            ml = np.clip(rf_w * rf_preds + (1.0 - rf_w) * lgbm_preds, 0.0, 26.0)
            blended = np.clip((1.0 - phys_w) * ml + phys_w * physics, 0.0, 25.0)
            blended = np.where(physics <= 0.0, 0.0, blended)
            return float(np.mean(np.abs(blended - y_true)))

        best_rf_w = self.rf_weight
        best_phys_w = self.physics_blend_weight
        best_loss = _val_mae(best_rf_w, best_phys_w)

        for rf_w in np.linspace(0.0, 1.0, 41):
            for phys_w in np.linspace(0.0, 0.50, 21):
                loss = _val_mae(float(rf_w), float(phys_w))
                if loss < best_loss - 1e-9:
                    best_loss = loss
                    best_rf_w = float(rf_w)
                    best_phys_w = float(phys_w)

        res = minimize(
            lambda params: _val_mae(float(params[0]), float(params[1])),
            x0=np.array([best_rf_w, best_phys_w], dtype=np.float64),
            method="SLSQP",
            bounds=[(0.0, 1.0), (0.0, 0.50)],
        )
        if res.success:
            cand_rf = float(np.clip(res.x[0], 0.0, 1.0))
            cand_phys = float(np.clip(res.x[1], 0.0, 0.50))
            cand_loss = _val_mae(cand_rf, cand_phys)
            if cand_loss < best_loss - 1e-9:
                best_rf_w = cand_rf
                best_phys_w = cand_phys

        self.rf_weight = round(best_rf_w, 4)
        self.lgbm_weight = round(1.0 - self.rf_weight, 4)
        self.physics_blend_weight = round(best_phys_w, 4)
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

    def predict_batch(self, samples: Sequence[StormFeatureInput]) -> np.ndarray:
        """Predict SLR for a sequence of StormFeatureInput records."""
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
        if not isinstance(data, Mapping):
            raise ValueError("SlrEnsembleModel payload must be a mapping")
        raw_features = data.get("features")
        if raw_features is not None:
            if (
                not isinstance(raw_features, Sequence)
                or isinstance(raw_features, (str, bytes))
                or not all(isinstance(f, str) for f in raw_features)
            ):
                raise ValueError("SlrEnsembleModel 'features' must be a list of strings")
            if len(raw_features) != len(FEATURE_NAMES):
                raise ValueError(
                    f"SlrEnsembleModel expected {len(FEATURE_NAMES)} features, "
                    f"got {len(raw_features)}"
                )

        rf_weight = _require_finite_scalar(data.get("rfWeight", 0.45), "rfWeight")
        lgbm_weight = _require_finite_scalar(data.get("lgbmWeight", 0.55), "lgbmWeight")
        physics_blend_weight = _require_finite_scalar(
            data.get("physicsBlendWeight", 0.15), "physicsBlendWeight"
        )
        rf_trees = _validate_forest(
            data.get("rfTrees", []),
            n_features=len(FEATURE_NAMES),
            forest_label="rfTrees",
        )
        lgbm_trees = _validate_forest(
            data.get("lgbmTrees", []),
            n_features=len(FEATURE_NAMES),
            forest_label="lgbmTrees",
        )
        return cls(
            version=str(data.get("version", "slr-rf-lgbm-v1")),
            rf_weight=rf_weight,
            lgbm_weight=lgbm_weight,
            physics_blend_weight=physics_blend_weight,
            rf_trees=rf_trees,
            lgbm_trees=lgbm_trees,
        )

    @classmethod
    def from_weights_file(cls, path: Path | str) -> SlrEnsembleModel:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        slr_block = raw.get("slrModel", raw)
        return cls.from_dict(slr_block)
