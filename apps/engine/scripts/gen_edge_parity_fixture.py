#!/usr/bin/env python3
"""Generate the Python -> TypeScript edge-inference parity fixture.

The live Cirque Edge models (``cirque-3.0-conus``, ``cirque-3.1-conus-mh``,
``cirque-3.2-global-residual``) are distilled quantile MLPs exported by
``colab_train_conus_cirque30._export_mlp`` and scored in Python with
``scientific_eval.evaluate_exported_mlp``. The Cloudflare Worker re-implements that
forward pass in ``packages/weather-core/src/edge-ml.ts`` (``evaluateQuantileMlp``).

This script builds a tiny hand-sized weights object in the real export schema, runs the
Python reference on a deterministic set of feature rows, and writes weights + inputs +
expected outputs to ``packages/weather-core/tests/fixtures/edge-parity.json``. The
TypeScript test loads that file and must reproduce the Python numbers.

No training, no network, no GPU: weights come from a seeded RNG.

    cd apps/engine
    uv run python scripts/gen_edge_parity_fixture.py           # rewrite the fixture
    uv run python scripts/gen_edge_parity_fixture.py --check   # fail if it is stale
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

import numpy as np

from cirque_engine.ml import scientific_eval as se
from cirque_engine.ml.joint_quantile import SWE_FEATURE_NAMES, EdgeModelV3

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUTPUT = REPO_ROOT / "packages/weather-core/tests/fixtures/edge-parity.json"
SEED = 20261224
HIDDEN = (8, 6)
MONDRIAN_EDGES = [8.0, 20.0, 40.0, 65.0]


def _build_mlp(rng: np.random.Generator) -> dict[str, Any]:
    """Tiny 14 -> 8 -> 6 -> 3 MLP in the schema written by ``_export_mlp`` (6-decimal floats)."""
    dims = (len(SWE_FEATURE_NAMES), *HIDDEN, 3)
    layers: list[dict[str, Any]] = []
    for idx in range(len(dims) - 1):
        fan_in, fan_out = dims[idx], dims[idx + 1]
        entry: dict[str, Any] = {
            "weight": np.round(rng.normal(0.0, 0.6, size=(fan_out, fan_in)), 6).tolist(),
            "bias": np.round(rng.normal(0.0, 0.3, size=fan_out), 6).tolist(),
        }
        if idx < len(dims) - 2:
            entry["lnWeight"] = np.round(rng.normal(1.0, 0.2, size=fan_out), 6).tolist()
            entry["lnBias"] = np.round(rng.normal(0.0, 0.2, size=fan_out), 6).tolist()
        layers.append(entry)
    # Lift the output head so quantiles land in a realistic 1-40 cm band.
    layers[-1]["bias"] = [1.5, 2.25, 3.0]
    layers[-1]["weight"] = (np.asarray(layers[-1]["weight"]) * 2.5).round(6).tolist()
    return {
        "inputMean": [9.0, 14.0, 20.0, 3.5, -6.0, -11.0, 0.45, 28.0, 0.2, 120.0, 22.0]
        + [0.0, 0.0, 0.1],
        # Index 13 is 0.0 on purpose: exercises the max(1e-6, std) floor on both sides.
        "inputStd": [8.0, 11.0, 15.0, 3.0, 5.5, 6.0, 0.3, 16.0, 0.6, 260.0, 7.0] + [0.7, 0.7, 0.0],
        "conformalOffsetCm": 0.0,
        "layers": layers,
    }


def _raw_rows(rng: np.random.Generator) -> list[dict[str, float]]:
    """Raw ``JointQuantileFeatures`` rows: random storms plus clipping / bin-edge probes."""
    rows: list[dict[str, float]] = []
    for _ in range(14):
        p50 = float(rng.gamma(2.0, 7.0))
        spread = float(rng.uniform(0.0, 6.0))
        rows.append(
            {
                "nwp_p10_swe_mm": round(max(0.0, p50 - 0.8 * spread), 3),
                "nwp_p50_swe_mm": round(p50, 3),
                "nwp_p90_swe_mm": round(p50 + 0.9 * spread, 3),
                "nwp_model_spread_mm": round(spread, 3),
                "temp_c": round(float(rng.uniform(-22.0, 2.0)), 2),
                "temp_700mb_c": round(float(rng.uniform(-26.0, -2.0)), 2),
                "dgz_fraction": round(float(rng.uniform(0.0, 1.0)), 4),
                "ridge_wind_kph": round(float(rng.uniform(0.0, 90.0)), 2),
                "windward_alignment": round(float(rng.uniform(-1.0, 1.0)), 4),
                "elevation_anomaly_m": round(float(rng.uniform(-400.0, 900.0)), 1),
                "slope_deg": round(float(rng.uniform(5.0, 40.0)), 1),
                "aspect_deg": round(float(rng.uniform(0.0, 360.0)), 1),
                # Pinned to the column mean: its exported std is 0, see the last probe row.
                "lake_effect_signal": 0.1,
            }
        )

    base = {
        "nwp_p10_swe_mm": 6.0,
        "nwp_p50_swe_mm": 10.0,
        "nwp_p90_swe_mm": 14.0,
        "nwp_model_spread_mm": 2.5,
        "temp_c": -7.0,
        "temp_700mb_c": -13.0,
        "dgz_fraction": 0.6,
        "ridge_wind_kph": 30.0,
        "windward_alignment": 0.4,
        "elevation_anomaly_m": 150.0,
        "slope_deg": 24.0,
        "aspect_deg": 330.0,
        "lake_effect_signal": 0.1,
    }
    # Mondrian conditioning feature exactly on, just below and just above every bin edge.
    for edge in MONDRIAN_EDGES:
        for p90 in (edge, edge - 1e-9, edge + 1e-9):
            rows.append({**base, "nwp_p90_swe_mm": p90})
    probes: list[dict[str, float]] = [
        # All-zero storm.
        {**{k: 0.0 for k in base}, "lake_effect_signal": 0.1},
        # Inputs the Python extractor clips: negative SWE, dgz > 1, slope > 90, |align| > 1.
        {
            **base,
            "nwp_p10_swe_mm": -3.0,
            "nwp_model_spread_mm": -1.0,
            "dgz_fraction": 1.4,
            "ridge_wind_kph": -5.0,
            "windward_alignment": -1.7,
            "slope_deg": 95.0,
        },
        # Aspect wrap-around (725 deg == 5 deg, -30 deg == 330 deg).
        {**base, "aspect_deg": 725.0},
        {**base, "aspect_deg": -30.0},
        # Extreme cold / wind / terrain and a 120 mm storm in the top Mondrian bin.
        {
            **base,
            "nwp_p10_swe_mm": 80.0,
            "nwp_p50_swe_mm": 120.0,
            "nwp_p90_swe_mm": 160.0,
            "nwp_model_spread_mm": 30.0,
            "temp_c": -40.0,
            "temp_700mb_c": -45.0,
            "ridge_wind_kph": 150.0,
            "elevation_anomaly_m": 2400.0,
        },
        # Lake-effect column moves off its mean while its exported std is 0 (1e-6 floor).
        {**base, "lake_effect_signal": 0.1000004},
    ]
    rows.extend(probes)
    return rows


def _variants(mlp: dict[str, Any]) -> list[tuple[str, str, dict[str, Any]]]:
    mondrian = {
        "featureIndex": 2,
        "binEdges": MONDRIAN_EDGES,
        "lowerOffsetsCm": [0.35, 0.9, -0.4, 2.2, 3.1],
        "upperOffsetsCm": [0.8, 1.7, 3.3, -0.6, 9.5],
        "binCounts": [120, 90, 60, 30, 26],
        "alpha": 0.2,
    }
    saturated = copy.deepcopy(mlp)
    # Drives softplus into both of its guarded branches (x > 20 and x << 0).
    saturated["layers"][-1]["bias"] = [-55.0, 31.0, -2.0]

    return [
        (
            "raw-quantiles",
            "conformalOffsetCm = 0 and no mondrianConformal: bare monotone softplus head",
            {**copy.deepcopy(mlp), "conformalOffsetCm": 0.0},
        ),
        (
            "scalar-conformal-positive",
            "conformalOffsetCm > 0 via apply_conformal_quantile_calibration",
            {**copy.deepcopy(mlp), "conformalOffsetCm": 0.75},
        ),
        (
            "scalar-conformal-negative",
            "conformalOffsetCm < 0 narrows the interval; p10/p90 clamp to p50",
            {**copy.deepcopy(mlp), "conformalOffsetCm": -6.0},
        ),
        (
            "mondrian",
            "mondrianConformal on feature 2 (the live cirque-3.x export shape)",
            {**copy.deepcopy(mlp), "conformalOffsetCm": 0.0, "mondrianConformal": mondrian},
        ),
        (
            "mondrian-saturated-logits",
            "output logits of -55 / +31 hit both softplus guard branches",
            {**saturated, "conformalOffsetCm": 0.0, "mondrianConformal": mondrian},
        ),
    ]


# Serving-side inputs (`CirqueEdgeModelInput` in edge-ml.ts). `snowFraction` is pinned to 1 and
# `dgzProximity` / `lakeEffectIndex` are passed explicitly so the only TypeScript logic between
# these inputs and the MLP is the 14-feature assembly in `evaluateCirqueEdgeModel`.
EDGE_INPUTS: list[dict[str, float]] = [
    {
        "precipMm": 18.0,
        "precipSpreadMm": 3.0,
        "tempC": -7.0,
        "rhPct": 88.0,
        "windKph": 24.0,
        "windDirDeg": 290.0,
        "aspectDeg": 330.0,
        "slopeDeg": 26.0,
        "elevationM": 2800.0,
        "dgzProximity": 0.55,
        "lakeEffectIndex": 0.1,
        "snowFraction": 1.0,
    },
    {
        # Above the 3010 m proxy level (temp700 == tempC) and above the +600 m anomaly clamp.
        "precipMm": 42.5,
        "precipSpreadMm": 9.0,
        "tempC": -15.5,
        "rhPct": 92.0,
        "windKph": 61.0,
        "windDirDeg": 15.0,
        "aspectDeg": 200.0,
        "slopeDeg": 38.0,
        "elevationM": 3600.0,
        "dgzProximity": 0.9,
        "lakeEffectIndex": 0.1,
        "snowFraction": 1.0,
    },
    {
        # Low base area: -250 m anomaly clamp, spread larger than precip (p10 floors at 0).
        "precipMm": 4.0,
        "precipSpreadMm": 7.5,
        "tempC": -1.5,
        "rhPct": 97.0,
        "windKph": 6.0,
        "windDirDeg": 180.0,
        "aspectDeg": 0.0,
        "slopeDeg": 12.0,
        "elevationM": 1450.0,
        "dgzProximity": 0.05,
        "lakeEffectIndex": 0.1,
        "snowFraction": 1.0,
    },
    {
        # Aspect outside 0-360 and a 70 mm storm in the top Mondrian bin.
        "precipMm": 70.0,
        "precipSpreadMm": 12.0,
        "tempC": -10.0,
        "rhPct": 90.0,
        "windKph": 35.0,
        "windDirDeg": 305.0,
        "aspectDeg": -45.0,
        "slopeDeg": 30.0,
        "elevationM": 2500.0,
        "dgzProximity": 0.7,
        "lakeEffectIndex": 0.1,
        "snowFraction": 1.0,
    },
]


def _edge_input_to_raw(inp: dict[str, float]) -> dict[str, float]:
    """Python statement of the serving feature contract in ``evaluateCirqueEdgeModel``.

    This is the one place the fixture encodes TypeScript behaviour rather than Python
    behaviour: it is how the Worker derives the 14 training columns from a forecast window.
    If edge-ml.ts changes its assembly, the parity test fails until this is updated on purpose.
    """
    precip = max(0.0, inp["precipMm"])
    spread = max(0.0, inp["precipSpreadMm"])
    elev = inp["elevationM"]
    return {
        "nwp_p10_swe_mm": max(0.0, precip - 0.8 * spread),
        "nwp_p50_swe_mm": precip,
        "nwp_p90_swe_mm": precip + 0.9 * spread,
        "nwp_model_spread_mm": spread,
        "temp_c": inp["tempC"],
        "temp_700mb_c": inp["tempC"] - 6.2 * max(0.0, 3.01 - elev / 1000.0),
        "dgz_fraction": inp["dgzProximity"],
        "ridge_wind_kph": inp["windKph"],
        "windward_alignment": math.cos(math.radians(inp["windDirDeg"] - inp["aspectDeg"])),
        "elevation_anomaly_m": min(600.0, max(-250.0, elev - 2500.0)),
        "slope_deg": inp["slopeDeg"],
        "aspect_deg": inp["aspectDeg"],
        "lake_effect_signal": inp["lakeEffectIndex"],
    }


def _expected(preds: np.ndarray) -> list[list[float]]:
    if not np.all(np.isfinite(preds)):
        raise RuntimeError("Python reference produced non-finite output")
    return [[float(v) for v in row] for row in preds]


def build_fixture() -> dict[str, Any]:
    rng = np.random.default_rng(SEED)
    mlp = _build_mlp(rng)
    raw_rows = _raw_rows(rng)
    x14 = se.extract_14_feature_matrix(raw_rows)
    edge_raw = [_edge_input_to_raw(inp) for inp in EDGE_INPUTS]
    x14_edge = se.extract_14_feature_matrix(edge_raw)

    variants: list[dict[str, Any]] = []
    for name, description, variant_mlp in _variants(mlp):
        # Real export envelope: scalar edge weights from EdgeModelV3.to_dict() + "mlp".
        weights = EdgeModelV3(version=f"parity-fixture-{name}", mlp=variant_mlp).to_dict()
        variants.append(
            {
                "name": name,
                "description": description,
                "weights": weights,
                "expected": _expected(
                    se.evaluate_exported_mlp(x14, variant_mlp, apply_conformal=True)
                ),
                "edgeExpected": _expected(
                    se.evaluate_exported_mlp(x14_edge, variant_mlp, apply_conformal=True)
                ),
            }
        )

    return {
        "generator": "apps/engine/scripts/gen_edge_parity_fixture.py",
        "reference": {
            "features": "cirque_engine.ml.scientific_eval.extract_14_feature_matrix",
            "forward": "cirque_engine.ml.scientific_eval.evaluate_exported_mlp",
        },
        "seed": SEED,
        "featureNames": list(SWE_FEATURE_NAMES),
        "note": (
            "expected / edgeExpected rows are unrounded float64 [p10Cm, p50Cm, p90Cm] from "
            "Python, index-aligned with rows / edgeRows. evaluateQuantileMlp rounds to 2 "
            "decimals, so the TS test compares within 0.005 cm."
        ),
        "rows": [
            {"raw": raw_rows[i], "features14": [float(v) for v in x14[i]]}
            for i in range(len(raw_rows))
        ],
        "edgeRows": [
            {
                "input": EDGE_INPUTS[i],
                "raw": edge_raw[i],
                "features14": [float(v) for v in x14_edge[i]],
            }
            for i in range(len(EDGE_INPUTS))
        ],
        "variants": variants,
    }


_FLAT_ARRAY = re.compile(r"\[\s+([^\[\]{}]*?)\s+\]")


def _serialize(fixture: dict[str, Any]) -> str:
    """Indented JSON with leaf arrays collapsed to one line (keeps the fixture ~35 KB)."""
    text = json.dumps(fixture, indent=1, allow_nan=False)
    text = _FLAT_ARRAY.sub(lambda m: "[" + re.sub(r"\s+", " ", m.group(1)) + "]", text)
    return text + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Exit 1 if the committed fixture differs from a fresh run (no write).",
    )
    args = parser.parse_args()

    payload = _serialize(build_fixture())
    if args.check:
        current = args.output.read_text(encoding="utf-8") if args.output.exists() else ""
        if current != payload:
            print(f"STALE: {args.output} does not match the Python reference", file=sys.stderr)
            return 1
        print(f"OK: {args.output} matches the Python reference")
        return 0

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(payload, encoding="utf-8")
    print(f"Wrote {args.output} ({len(payload.encode('utf-8'))} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
