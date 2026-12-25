"""Edge-inference artifacts: parity-fixture drift, export-schema agreement, shipped weights.

The Worker (``packages/weather-core/src/edge-ml.ts``) is tested against
``packages/weather-core/tests/fixtures/edge-parity.json``. That file is only trustworthy if
it is exactly what ``scripts/gen_edge_parity_fixture.py`` produces from today's Python
reference, so these tests regenerate it and compare.
"""

from __future__ import annotations

import importlib.util
import json
import math
import shutil
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import numpy as np
import pytest

from cirque_engine.ml import scientific_eval as se
from cirque_engine.ml.features import FEATURE_NAMES
from cirque_engine.ml.joint_quantile import (
    SWE_FEATURE_NAMES,
    EdgeModelV3,
    validate_edge_model_payload,
)
from cirque_engine.ml.train import validate_weights_artifact

ENGINE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ENGINE_ROOT.parents[1]
GENERATOR = ENGINE_ROOT / "scripts" / "gen_edge_parity_fixture.py"
FIXTURE = REPO_ROOT / "packages" / "weather-core" / "tests" / "fixtures" / "edge-parity.json"
SHIPPED_WEIGHTS = ENGINE_ROOT / "artifacts" / "model_weights.json"
REGENERATE = "cd apps/engine && uv run python scripts/gen_edge_parity_fixture.py"


@pytest.fixture(scope="module")
def gen() -> ModuleType:
    spec = importlib.util.spec_from_file_location("gen_edge_parity_fixture", GENERATOR)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return _strict_json(FIXTURE.read_text(encoding="utf-8"))


def _strict_json(text: str) -> Any:
    def _reject(token: str) -> float:
        raise ValueError(f"non-finite JSON constant {token!r}")

    return json.loads(text, parse_constant=_reject)


def _diff(a: Any, b: Any, path: str = "$") -> str | None:
    """First difference between two JSON trees; floats may differ by BLAS-level noise only."""
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None:
        return None if a is b else f"{path}: {a!r} != {b!r}"
    if isinstance(a, float) or isinstance(b, float):
        if not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
            return f"{path}: {a!r} != {b!r}"
        return None if math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12) else f"{path}: {a} != {b}"
    if type(a) is not type(b):
        return f"{path}: {type(a).__name__} != {type(b).__name__}"
    if isinstance(a, dict):
        if list(a) != list(b):
            return f"{path}: keys {list(a)} != {list(b)}"
        return next((d for k in a if (d := _diff(a[k], b[k], f"{path}.{k}"))), None)
    if isinstance(a, list):
        if len(a) != len(b):
            return f"{path}: length {len(a)} != {len(b)}"
        return next((d for i in range(len(a)) if (d := _diff(a[i], b[i], f"{path}[{i}]"))), None)
    return None if a == b else f"{path}: {a!r} != {b!r}"


def _run_generator(gen: ModuleType, monkeypatch: pytest.MonkeyPatch, *args: str) -> int:
    monkeypatch.setattr(sys, "argv", [str(GENERATOR), *args])
    return int(gen.main())


# ---------------------------------------------------------------------------
# Fixture drift
# ---------------------------------------------------------------------------


def test_committed_parity_fixture_is_what_the_generator_writes_today(
    gen: ModuleType,
    committed: dict[str, Any],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    out = tmp_path / "edge-parity.json"
    assert _run_generator(gen, monkeypatch, "--output", str(out)) == 0
    regenerated = _strict_json(out.read_text(encoding="utf-8"))

    drift = _diff(committed, regenerated)
    assert drift is None, f"{FIXTURE.name} is stale ({drift}); regenerate with: {REGENERATE}"
    # Same layout too, so a regeneration is a no-op diff rather than a reformat.
    assert len(out.read_text(encoding="utf-8").splitlines()) == len(
        FIXTURE.read_text(encoding="utf-8").splitlines()
    )
    assert _diff(regenerated, gen.build_fixture()) is None, "generator is not deterministic"


def test_generator_check_mode_flags_a_stale_or_missing_fixture(
    gen: ModuleType,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fresh = tmp_path / "fresh.json"
    assert _run_generator(gen, monkeypatch, "--output", str(fresh)) == 0
    assert _run_generator(gen, monkeypatch, "--check", "--output", str(fresh)) == 0

    stale = tmp_path / "stale.json"
    payload = json.loads(fresh.read_text(encoding="utf-8"))
    payload["variants"][0]["expected"][0][1] += 0.01
    stale.write_text(json.dumps(payload), encoding="utf-8")
    before = stale.read_bytes()
    assert _run_generator(gen, monkeypatch, "--check", "--output", str(stale)) == 1
    assert "STALE" in capsys.readouterr().err
    assert stale.read_bytes() == before, "--check must never rewrite the file"

    missing = tmp_path / "missing.json"
    assert _run_generator(gen, monkeypatch, "--check", "--output", str(missing)) == 1
    assert not missing.exists()

    # The drift comparison used above must itself notice a single changed quantile.
    assert _diff(json.loads(fresh.read_text(encoding="utf-8")), payload) is not None


# ---------------------------------------------------------------------------
# The fixture really is the Python reference, on weights Python itself would export
# ---------------------------------------------------------------------------


def _pin_constant_columns(x14: np.ndarray, mlp: dict[str, Any], threshold: float) -> np.ndarray:
    pinned = np.array(x14, dtype=np.float64, copy=True)
    for col, std in enumerate(mlp["inputStd"]):
        if std <= threshold:
            pinned[:, col] = mlp["inputMean"][col]
    return pinned


def test_fixture_expectations_recompute_from_its_own_weights_and_rows(
    committed: dict[str, Any],
) -> None:
    assert committed["featureNames"] == list(SWE_FEATURE_NAMES)
    rows = committed["rows"]
    edge_rows = committed["edgeRows"]
    x14 = np.asarray([r["features14"] for r in rows], dtype=np.float64)
    np.testing.assert_allclose(se.extract_14_feature_matrix([r["raw"] for r in rows]), x14)
    x14_edge = np.asarray([r["features14"] for r in edge_rows], dtype=np.float64)
    np.testing.assert_allclose(
        se.extract_14_feature_matrix([r["raw"] for r in edge_rows]), x14_edge
    )

    for variant in committed["variants"]:
        mlp = variant["weights"]["mlp"]
        got = se.evaluate_exported_mlp(x14, mlp, apply_conformal=True)
        np.testing.assert_allclose(got, variant["expected"], rtol=1e-9, atol=1e-12)
        assert np.all(got[:, 0] >= 0.0), variant["name"]
        assert np.all(np.diff(got, axis=1) >= 0.0), f"{variant['name']}: crossed quantiles"

        pinned_cols = [i for i, s in enumerate(mlp["inputStd"]) if s <= committed["degenerateStd"]]
        assert variant["edgePinnedColumns"] == pinned_cols
        got_edge = se.evaluate_exported_mlp(
            _pin_constant_columns(x14_edge, mlp, committed["degenerateStd"]),
            mlp,
            apply_conformal=True,
        )
        np.testing.assert_allclose(got_edge, variant["edgeExpected"], rtol=1e-9, atol=1e-12)


def test_fixture_weights_are_exports_python_accepts(committed: dict[str, Any]) -> None:
    for variant in committed["variants"]:
        weights = variant["weights"]
        validate_edge_model_payload(weights)
        reloaded = EdgeModelV3.from_dict(weights)
        assert reloaded.version == f"parity-fixture-{variant['name']}"
        assert weights["sweFeatures"] == list(SWE_FEATURE_NAMES)
        assert reloaded.to_dict()["mlp"] == weights["mlp"]


def test_fixture_reaches_every_branch_of_the_typescript_reader(committed: dict[str, Any]) -> None:
    variants = {v["name"]: v["weights"]["mlp"] for v in committed["variants"]}
    mondrian = [m for m in variants.values() if m.get("mondrianConformal")]
    scalar_only = [m for m in variants.values() if not m.get("mondrianConformal")]
    assert any(m["conformalOffsetCm"] > 0 for m in scalar_only)
    assert any(m["conformalOffsetCm"] < 0 for m in scalar_only)
    assert any(m["conformalOffsetCm"] == 0 for m in scalar_only)
    assert any(m["conformalOffsetCm"] != 0 for m in mondrian), "Mondrian must override a scalar"
    assert any(o < 0 for m in mondrian for o in m["mondrianConformal"]["lowerOffsetsCm"])
    assert any(o < 0 for m in mondrian for o in m["mondrianConformal"]["upperOffsetsCm"])

    hidden_layers = [layer for m in variants.values() for layer in m["layers"][:-1]]
    assert any("lnWeight" in layer and "lnBias" in layer for layer in hidden_layers)
    assert any("lnWeight" not in layer and "lnBias" not in layer for layer in hidden_layers)
    assert any("lnWeight" in layer and "lnBias" not in layer for layer in hidden_layers)
    assert {len(m["layers"]) for m in variants.values()} == {3, 4}
    assert all("lnWeight" not in m["layers"][-1] for m in variants.values())

    # softplus guard branches: a logit above 20 and one far below zero.
    saturated = variants["mondrian-saturated-logits"]["layers"][-1]["bias"]
    assert max(saturated) > 20 and min(saturated) < -40
    # max(1e-6, std) floor, and columns the Worker pins to the training mean.
    assert any(std == 0.0 for m in variants.values() for std in m["inputStd"])
    pinned = {tuple(v["edgePinnedColumns"]) for v in committed["variants"]}
    assert pinned == {(), (13,), (8, 10, 13)}

    # Every Mondrian bin, and both sides of every edge.
    edges = variants["mondrian"]["mondrianConformal"]["binEdges"]
    cond = np.asarray([r["features14"][2] for r in committed["rows"]])
    assert set(np.digitize(cond, edges, right=False).tolist()) == set(range(len(edges) + 1))
    for edge in edges:
        assert np.any(cond == edge) and np.any((cond < edge) & (cond > edge - 1e-6))

    # Serving defaults, clamps, a boolean lake flag and a mixed-phase window.
    inputs = [r["input"] for r in committed["edgeRows"]]
    for optional in (
        "precipSpreadMm",
        "rhPct",
        "windKph",
        "windDirDeg",
        "aspectDeg",
        "slopeDeg",
        "elevationM",
        "dgzProximity",
        "lakeEffectIndex",
    ):
        assert any(optional not in inp for inp in inputs), f"no row omits {optional}"
        assert any(optional in inp for inp in inputs), f"no row sets {optional}"
    assert any(inp.get("lakeEffectIndex") is True for inp in inputs)
    assert any(inp.get("slopeDeg", 0) > 90 for inp in inputs)
    assert any(inp.get("dgzProximity", 0) > 1 for inp in inputs)
    assert any(inp.get("dgzProximity", 0) < 0 for inp in inputs)
    assert any(inp.get("precipSpreadMm", 0) < 0 for inp in inputs)
    assert any(inp.get("elevationM", 2500) > 3100 for inp in inputs), "+600 m anomaly clamp"
    assert any(inp.get("elevationM", 2500) < 2250 for inp in inputs), "-250 m anomaly clamp"
    assert all("snowFraction" in inp for inp in inputs)
    assert any(inp["snowFraction"] < 1 for inp in inputs)


# ---------------------------------------------------------------------------
# Python export validation vs the TypeScript reader's schema
# ---------------------------------------------------------------------------


def _valid_payload(committed: dict[str, Any]) -> dict[str, Any]:
    mondrian = next(v for v in committed["variants"] if v["name"] == "mondrian")
    payload: dict[str, Any] = json.loads(json.dumps(mondrian["weights"]))
    return payload


@pytest.mark.parametrize(
    "name",
    [
        "nan_scalar",
        "inf_weight",
        "ragged_row",
        "short_input_mean",
        "negative_std",
        "bias_length",
        "ln_length",
        "missing_offset",
        "feature_index",
        "empty_offsets",
        "bool_scalar",
        "empty_version",
    ],
)
def test_python_validator_rejects_what_the_typescript_reader_rejects(
    committed: dict[str, Any], name: str
) -> None:
    """Each mutation below is refused by CirqueEdgeModelWeightsSchema in edge-ml.ts."""
    payload = _valid_payload(committed)
    mlp = payload["mlp"]
    mutations: dict[str, Any] = {
        "nan_scalar": lambda: payload.__setitem__("sweBiasSlope", float("nan")),
        "inf_weight": lambda: mlp["layers"][0]["weight"][0].__setitem__(0, float("inf")),
        "ragged_row": lambda: mlp["layers"][0]["weight"][2].pop(),
        "short_input_mean": lambda: mlp["inputMean"].pop(),
        "negative_std": lambda: mlp["inputStd"].__setitem__(3, -1.0),
        "bias_length": lambda: mlp["layers"][0]["bias"].append(0.0),
        "ln_length": lambda: mlp["layers"][0]["lnWeight"].pop(),
        "missing_offset": lambda: mlp.pop("conformalOffsetCm"),
        "feature_index": lambda: mlp["mondrianConformal"].__setitem__("featureIndex", 14),
        "empty_offsets": lambda: mlp["mondrianConformal"].__setitem__("upperOffsetsCm", []),
        "bool_scalar": lambda: payload.__setitem__("slrBase", True),
        "empty_version": lambda: payload.__setitem__("version", ""),
    }
    validate_edge_model_payload(payload)
    mutations[name]()
    with pytest.raises(ValueError):
        validate_edge_model_payload(payload)


def test_python_loader_rejects_reordered_feature_names_like_the_reader(
    committed: dict[str, Any],
) -> None:
    payload = _valid_payload(committed)
    payload["sweFeatures"][0], payload["sweFeatures"][2] = (
        payload["sweFeatures"][2],
        payload["sweFeatures"][0],
    )
    with pytest.raises(ValueError, match="sweFeatures"):
        EdgeModelV3.from_dict(payload)


def test_json_dumps_default_would_emit_literals_the_worker_cannot_parse(
    committed: dict[str, Any], tmp_path: Path
) -> None:
    """Why every exporter must pass ``allow_nan=False``: JSON.parse rejects these tokens."""
    payload = _valid_payload(committed)
    payload["mlp"]["layers"][0]["bias"][0] = float("nan")
    payload["sweSpreadScale"] = float("inf")
    text = json.dumps(payload)
    assert "NaN" in text and "Infinity" in text
    with pytest.raises(ValueError):
        json.dumps(payload, allow_nan=False)
    with pytest.raises(ValueError):
        _strict_json(text)

    bad = tmp_path / "nan-weights.json"
    bad.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError, match="non-finite|not valid JSON"):
        EdgeModelV3.from_json_file(bad)


# ---------------------------------------------------------------------------
# Shipped artifact: apps/engine/artifacts/model_weights.json
# ---------------------------------------------------------------------------

COMPACT_WEIGHTS_BYTES = 300 * 1024


def _walk_numbers(obj: Any, path: str = "$") -> list[tuple[str, float]]:
    if isinstance(obj, bool):
        return []
    if isinstance(obj, (int, float)):
        return [(path, float(obj))]
    if isinstance(obj, dict):
        return [n for k, v in obj.items() for n in _walk_numbers(v, f"{path}.{k}")]
    if isinstance(obj, list):
        return [n for i, v in enumerate(obj) for n in _walk_numbers(v, f"{path}[{i}]")]
    return []


def test_shipped_weights_are_compact_strict_json_with_finite_numbers() -> None:
    raw_bytes = SHIPPED_WEIGHTS.read_bytes()
    assert len(raw_bytes) < COMPACT_WEIGHTS_BYTES, (
        f"{SHIPPED_WEIGHTS.name} is {len(raw_bytes)} bytes; compact live weights must stay "
        f"under {COMPACT_WEIGHTS_BYTES}"
    )
    raw = _strict_json(raw_bytes.decode("utf-8"))
    numbers = _walk_numbers(raw)
    assert len(numbers) > 1000
    bad = [path for path, value in numbers if not math.isfinite(value)]
    assert bad == []
    # Strict JSON survives a round trip unchanged; NaN would not (NaN != NaN).
    assert json.loads(json.dumps(raw, allow_nan=False)) == raw


def test_shipped_weights_schema_and_feature_contract() -> None:
    raw = _strict_json(SHIPPED_WEIGHTS.read_text(encoding="utf-8"))
    assert set(raw) >= {"schemaVersion", "generatedAt", "trainingRange", "slrModel", "biasBlend"}
    slr_model, bias_cfg = validate_weights_artifact(raw)
    assert slr_model.is_trained

    # Feature order is positional in the exported trees.
    features = raw["slrModel"]["features"]
    assert features == list(FEATURE_NAMES)
    assert len(set(features)) == len(features)
    # Compact node encoding: f = feature index (-1 for a leaf), l / r = child node indices.
    split_features: set[int] = set()
    for forest in (raw["slrModel"]["rfTrees"], raw["slrModel"]["lgbmTrees"]):
        for tree in forest:
            for node in tree:
                if node["f"] < 0:
                    continue
                split_features.add(node["f"])
                assert 0 < node["l"] < len(tree) and 0 < node["r"] < len(tree)
    assert split_features, "exported trees contain no split nodes"
    assert min(split_features) >= 0 and max(split_features) < len(features)

    blend = raw["biasBlend"]
    model_ids = set(blend["models"])
    assert model_ids
    for model_id, entry in blend["models"].items():
        assert entry["modelId"] == model_id
        assert entry["scale"] > 0 and entry["rmseMm"] >= 0
    for horizon, weights in blend["horizonWeights"].items():
        assert set(weights) == model_ids, f"{horizon} weights cover different models"
        assert all(w >= 0 for w in weights.values())
        assert sum(weights.values()) == pytest.approx(1.0, abs=1e-3), horizon
    assert blend["quantileZ10"] < 0 < blend["quantileZ90"]
    assert bias_cfg.to_dict() == blend


def test_shipped_weights_are_not_the_synthetic_benchmark_export() -> None:
    """Shipping rule: never synthetic-only weights (CLAUDE.md, ML & Data Standards)."""
    text = SHIPPED_WEIGHTS.read_text(encoding="utf-8")
    raw = _strict_json(text)
    assert "synthetic" not in text.lower()
    source = raw.get("dataSource")
    if source is not None:
        assert isinstance(source, str) and source.startswith("csv:"), source

    # `train_pipeline()` without a CSV trains on generate_wasatch_benchmark_dataset(): 1,260
    # storms from November 2018 on. The shipped split must not be that dataset.
    from cirque_engine.ml.train import chronological_split, generate_wasatch_benchmark_dataset

    synthetic = chronological_split(generate_wasatch_benchmark_dataset())
    shipped = raw["trainingRange"]
    assert (shipped["trainCount"], shipped["valCount"], shipped["testCount"]) != (
        len(synthetic.train),
        len(synthetic.val),
        len(synthetic.test),
    )
    assert shipped["trainStart"] != synthetic.train[0].timestamp.isoformat()


def test_shipped_weights_copy_fails_the_checks_when_corrupted(tmp_path: Path) -> None:
    """The checks above are not vacuous: each corruption is caught by the same code path."""
    raw = _strict_json(SHIPPED_WEIGHTS.read_text(encoding="utf-8"))

    reordered = json.loads(json.dumps(raw))
    feats = reordered["slrModel"]["features"]
    feats[0], feats[1] = feats[1], feats[0]
    with pytest.raises(ValueError):
        validate_weights_artifact(reordered)

    wrong_version = {**raw, "schemaVersion": 2}
    with pytest.raises(ValueError, match="schemaVersion"):
        validate_weights_artifact(wrong_version)

    nan_copy = tmp_path / "model_weights.json"
    shutil.copy(SHIPPED_WEIGHTS, nan_copy)
    nan_copy.write_text(
        nan_copy.read_text(encoding="utf-8").replace('"rfWeight": 1.0', '"rfWeight": NaN', 1),
        encoding="utf-8",
    )
    assert "NaN" in nan_copy.read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        _strict_json(nan_copy.read_text(encoding="utf-8"))
