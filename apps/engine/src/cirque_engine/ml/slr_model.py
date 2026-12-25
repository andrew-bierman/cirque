"""Clean-room Random Forest + LightGBM SLR predictor with JSON weight export.

Methodology inspired by Pletcher et al. (2024) & Veals et al. (2025) Little Cottonwood
Canyon automated snow-to-liquid ratio studies, implemented clean-room using Cirque
meteorological features and falling back to the Kuchera physics baseline.
"""

from __future__ import annotations

import json
import math
import warnings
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

    decision_type = node.get("decision_type", "<=")
    if decision_type != "<=":
        raise ValueError(
            f"Unsupported LightGBM split decision_type {decision_type!r}; the portable flat-tree "
            "format only encodes numeric '<=' splits (no categorical features)"
        )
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


# tune_blend_weights rounds both weights to 4 decimals, so a trained pair is within 1e-4 of 1.
_BLEND_WEIGHT_SUM_TOLERANCE = 1e-3


def _require_unit_interval(value: Any, name: str) -> float:
    parsed = _require_finite_scalar(value, name)
    if not 0.0 <= parsed <= 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {value!r}")
    return parsed


def _require_exact_feature_names(raw: Any, expected: Sequence[str], label: str) -> tuple[str, ...]:
    """Require a serialized feature-name list to equal ``expected`` (same names, same order).

    Tree nodes address features by column index, so weights trained against a different
    column order would load cleanly and then silently predict garbage.
    """
    if (
        not isinstance(raw, Sequence)
        or isinstance(raw, (str, bytes))
        or not all(isinstance(f, str) for f in raw)
    ):
        raise ValueError(f"{label} must be a list of feature-name strings")
    if len(raw) != len(expected):
        raise ValueError(f"{label} must contain {len(expected)} feature names, got {len(raw)}")
    names = tuple(raw)
    if names != tuple(expected):
        mismatches = [
            f"[{i}] {got!r} != {want!r}"
            for i, (got, want) in enumerate(zip(names, expected, strict=True))
            if got != want
        ]
        raise ValueError(
            f"{label} do not match the feature order this engine extracts "
            f"({'; '.join(mismatches[:4])}); refusing to load mis-ordered weights"
        )
    return names


def _validate_training_arrays(
    X: Any,
    y: Any,
    *,
    n_features: int,
    min_samples: int,
    model_label: str,
) -> tuple[np.ndarray, np.ndarray]:
    """Validate a regression design matrix/target pair before fitting tree ensembles."""
    X_arr = np.asarray(X, dtype=np.float64)
    y_arr = np.asarray(y, dtype=np.float64)
    if X_arr.ndim != 2:
        raise ValueError(f"{model_label} X must be a 2D (n_samples, n_features) array")
    if y_arr.ndim != 1:
        raise ValueError(f"{model_label} y must be a 1D array")
    if X_arr.shape[0] < min_samples:
        raise ValueError(f"Need at least {min_samples} training samples to fit {model_label}")
    if X_arr.shape[1] != n_features:
        raise ValueError(
            f"{model_label} expects {n_features} feature columns, got {X_arr.shape[1]}"
        )
    if y_arr.shape[0] != X_arr.shape[0]:
        raise ValueError(
            f"{model_label} X has {X_arr.shape[0]} rows but y has {y_arr.shape[0]} values"
        )
    if not (np.all(np.isfinite(X_arr)) and np.all(np.isfinite(y_arr))):
        raise ValueError(f"{model_label} training arrays X and y must contain only finite values")
    if float(np.ptp(y_arr)) <= 0.0:
        raise ValueError(
            f"{model_label} target is constant ({float(y_arr[0])!r}); nothing to learn from a "
            "single-valued training target"
        )
    if not np.any(np.ptp(X_arr, axis=0) > 0.0):
        raise ValueError(
            f"{model_label} features are all constant across the {X_arr.shape[0]} training rows"
        )
    return X_arr, y_arr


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
        X, y = _validate_training_arrays(
            X,
            y,
            n_features=len(FEATURE_NAMES),
            min_samples=10,
            model_label="SlrEnsembleModel",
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
        if self.lgbm_trees and all(len(tree) == 1 for tree in self.lgbm_trees):
            # Fewer than 2 * min_child_samples rows: LightGBM cannot split even once and
            # returns a constant, so the "ensemble" is the random forest plus an offset.
            warnings.warn(
                f"SlrEnsembleModel: LightGBM learned no splits from {X.shape[0]} training rows "
                "(needs >= 30); the boosted half of the ensemble is a constant",
                RuntimeWarning,
                stacklevel=2,
            )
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
        if y_true.shape != (len(val_samples),):
            raise ValueError(
                f"tune_blend_weights got {len(val_samples)} validation samples but val_y has "
                f"shape {y_true.shape}"
            )
        if not np.all(np.isfinite(y_true)):
            raise ValueError("tune_blend_weights val_y must contain only finite values")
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
        X = np.asarray(X, dtype=np.float64)
        if X.ndim != 2 or X.shape[1] != len(FEATURE_NAMES):
            raise ValueError(
                f"SlrEnsembleModel expects a 2D matrix with {len(FEATURE_NAMES)} feature "
                f"columns, got shape {X.shape}"
            )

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
            _require_exact_feature_names(
                raw_features, FEATURE_NAMES, "SlrEnsembleModel 'features'"
            )

        raw_rf, raw_lgbm = data.get("rfWeight"), data.get("lgbmWeight")
        if raw_rf is None and raw_lgbm is None:
            rf_weight, lgbm_weight = 0.45, 0.55
        elif raw_lgbm is None:
            # Only one half of the pair was serialized: the other is its complement, not the
            # unrelated legacy default (which would make the pair sum to something else).
            rf_weight = _require_unit_interval(raw_rf, "rfWeight")
            lgbm_weight = 1.0 - rf_weight
        elif raw_rf is None:
            lgbm_weight = _require_unit_interval(raw_lgbm, "lgbmWeight")
            rf_weight = 1.0 - lgbm_weight
        else:
            rf_weight = _require_unit_interval(raw_rf, "rfWeight")
            lgbm_weight = _require_unit_interval(raw_lgbm, "lgbmWeight")
        # predict_raw_ml computes rf_weight * rf + lgbm_weight * lgbm, so the pair is a convex
        # blend; anything else rescales every predicted SLR.
        if abs(rf_weight + lgbm_weight - 1.0) > _BLEND_WEIGHT_SUM_TOLERANCE:
            raise ValueError(
                f"rfWeight ({rf_weight}) and lgbmWeight ({lgbm_weight}) must sum to 1, got "
                f"{rf_weight + lgbm_weight}"
            )
        physics_blend_weight = _require_unit_interval(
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
        if bool(rf_trees) != bool(lgbm_trees):
            raise ValueError(
                "SlrEnsembleModel weights are incomplete: 'rfTrees' has "
                f"{len(rf_trees)} trees but 'lgbmTrees' has {len(lgbm_trees)}; both forests are "
                "required (or both empty for the physics-only fallback)"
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
        raw = read_weights_json(path)
        slr_block = raw.get("slrModel", raw)
        try:
            return cls.from_dict(slr_block)
        except ValueError as exc:
            raise ValueError(f"Invalid SLR model weights in {path}: {exc}") from exc


SUPPORTED_WEIGHTS_SCHEMA_VERSIONS: frozenset[int] = frozenset({1})

# Trained artifacts are a few hundred KB; refuse to slurp anything wildly larger into memory.
MAX_WEIGHTS_FILE_BYTES = 16 * 1024 * 1024


def read_weights_json(path: Path | str) -> dict[str, Any]:
    """Read a ``model_weights.json`` artifact, rejecting non-JSON, non-object, or NaN payloads.

    A top-level ``schemaVersion`` (when present) must be one this engine understands; files
    without it are treated as bare legacy blocks.
    """
    target = Path(path)

    def _reject_constant(token: str) -> float:
        raise ValueError(f"non-finite JSON constant {token!r}")

    size_bytes = target.stat().st_size
    if size_bytes > MAX_WEIGHTS_FILE_BYTES:
        raise ValueError(
            f"Model weights file {target} is {size_bytes} bytes, which exceeds the "
            f"{MAX_WEIGHTS_FILE_BYTES} byte limit"
        )
    try:
        raw = json.loads(target.read_text(encoding="utf-8"), parse_constant=_reject_constant)
    except ValueError as exc:
        raise ValueError(f"Model weights file {target} is not valid JSON: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError(
            f"Model weights file {target} must contain a JSON object, got {type(raw).__name__}"
        )
    version = raw.get("schemaVersion")
    if version is not None and (
        isinstance(version, bool)
        or not isinstance(version, int)
        or version not in SUPPORTED_WEIGHTS_SCHEMA_VERSIONS
    ):
        raise ValueError(
            f"Model weights file {target} has unsupported schemaVersion {version!r}; "
            f"this engine reads {sorted(SUPPORTED_WEIGHTS_SCHEMA_VERSIONS)}"
        )
    return raw
