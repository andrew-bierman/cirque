/**
 * Cross-language parity: the Worker's pure-TypeScript quantile MLP must reproduce the Python
 * reference the weights were calibrated and benchmarked with.
 *
 * `fixtures/edge-parity.json` is written by `apps/engine/scripts/gen_edge_parity_fixture.py`
 * from `scientific_eval.extract_14_feature_matrix` + `scientific_eval.evaluate_exported_mlp`.
 * Expected values are never copied from TypeScript output. Regenerate with:
 *
 *   cd apps/engine && uv run python scripts/gen_edge_parity_fixture.py
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type CirqueEdgeModelInput,
  type CirqueEdgeModelWeights,
  EDGE_MLP_DEGENERATE_STD,
  EDGE_MLP_FEATURE_NAMES,
  EDGE_MLP_INPUT_DIM,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  parseCirqueEdgeModelWeights,
} from "../src/index";

type Triplet = [p10Cm: number, p50Cm: number, p90Cm: number];

interface ParityFixture {
  generator: string;
  featureNames: string[];
  degenerateStd: number;
  rows: Array<{ raw: Record<string, number>; features14: number[] }>;
  edgeRows: Array<{
    input: CirqueEdgeModelInput;
    raw: Record<string, number>;
    features14: number[];
  }>;
  variants: Array<{
    name: string;
    description: string;
    weights: unknown;
    expected: Triplet[];
    edgePinnedColumns: number[];
    edgeExpected: Triplet[];
  }>;
}

const fixture = JSON.parse(
  readFileSync(path.join(import.meta.dir, "fixtures/edge-parity.json"), "utf8"),
) as ParityFixture;

/** evaluateQuantileMlp rounds to 0.01 cm; Python values are unrounded float64. */
const ROUNDING_TOLERANCE_CM = 0.005 + 1e-9;

/** Column order the Worker assembles in `evaluateCirqueEdgeModel` (`mlpVec`). */
const TS_FEATURE_ORDER = [
  "nwp_p10_swe_mm",
  "nwp_p50_swe_mm",
  "nwp_p90_swe_mm",
  "nwp_model_spread_mm",
  "temp_c",
  "temp_700mb_c",
  "dgz_fraction",
  "ridge_wind_kph",
  "windward_alignment",
  "elevation_anomaly_m",
  "slope_deg",
  "aspect_sin",
  "aspect_cos",
  "lake_effect_signal",
];

function loadWeights(raw: unknown): CirqueEdgeModelWeights {
  const parsed = parseCirqueEdgeModelWeights(raw);
  if (!parsed.ok) {
    throw new Error(`fixture weights rejected by the TS validator: ${parsed.reason}`);
  }
  return parsed.weights;
}

describe("Python -> TypeScript edge inference parity", () => {
  it("fixture is the generator's output and covers every conformal branch", () => {
    expect(fixture.generator).toBe("apps/engine/scripts/gen_edge_parity_fixture.py");
    expect(fixture.rows.length).toBeGreaterThanOrEqual(30);
    expect(fixture.edgeRows.length).toBeGreaterThanOrEqual(9);
    expect(fixture.variants.map((v) => v.name)).toEqual([
      "raw-quantiles",
      "scalar-conformal-positive",
      "scalar-conformal-negative",
      "mondrian",
      "mondrian-saturated-logits",
      "mondrian-plus-scalar-offset",
      "layernorm-without-affine",
      "layernorm-epsilon-dominated",
      "amplified-head",
      "production-depth",
      "constant-terrain-columns",
    ]);
    for (const variant of fixture.variants) {
      expect(variant.expected).toHaveLength(fixture.rows.length);
      expect(variant.edgeExpected).toHaveLength(fixture.edgeRows.length);
    }
  });

  it("Python SWE_FEATURE_NAMES matches the 14-column order the Worker assembles", () => {
    expect(fixture.featureNames).toEqual(TS_FEATURE_ORDER);
    // The list the Worker validates `sweFeatures` against is the same one.
    expect(fixture.featureNames).toEqual([...EDGE_MLP_FEATURE_NAMES]);
    expect(fixture.featureNames).toHaveLength(EDGE_MLP_INPUT_DIM);
    for (const row of fixture.rows) {
      expect(row.features14).toHaveLength(EDGE_MLP_INPUT_DIM);
    }
  });

  it("Python-exported weight envelopes pass the Worker's schema", () => {
    for (const variant of fixture.variants) {
      const weights = loadWeights(variant.weights);
      expect(weights.version).toBe(`parity-fixture-${variant.name}`);
      expect(weights.mlp?.layers).toHaveLength(variant.name === "production-depth" ? 4 : 3);
      // EdgeModelV3.to_dict() scalar priors survive the round trip unchanged.
      expect(weights.sweBiasSlope).toBe(1.04);
      expect(weights.windwardOrographicGain).toBe(0.18);
    }
  });

  for (const variant of fixture.variants) {
    it(`evaluateQuantileMlp matches evaluate_exported_mlp: ${variant.name}`, () => {
      const mlp = loadWeights(variant.weights).mlp;
      if (!mlp) throw new Error("fixture variant has no mlp");
      let worst = 0;
      fixture.rows.forEach((row, i) => {
        const [p10, p50, p90] = variant.expected[i]!;
        const out = evaluateQuantileMlp(row.features14, mlp);
        const errs = [out.p10Cm - p10, out.p50Cm - p50, out.p90Cm - p90].map(Math.abs);
        worst = Math.max(worst, ...errs);
        expect(out.p10Cm).toBeGreaterThanOrEqual(0);
        expect(out.p10Cm).toBeLessThanOrEqual(out.p50Cm);
        expect(out.p50Cm).toBeLessThanOrEqual(out.p90Cm);
      });
      expect(worst).toBeLessThanOrEqual(ROUNDING_TOLERANCE_CM);
    });
  }

  it("fixture exercises distinct Mondrian bins and both sides of every bin edge", () => {
    const mondrian = fixture.variants.find((v) => v.name === "mondrian");
    const rawq = fixture.variants.find((v) => v.name === "raw-quantiles");
    if (!mondrian || !rawq) throw new Error("fixture variants missing");
    const conformal = loadWeights(mondrian.weights).mlp?.mondrianConformal;
    if (!conformal) throw new Error("mondrian variant has no mondrianConformal");

    const binsSeen = new Set<number>();
    fixture.rows.forEach((row, i) => {
      const cond = row.features14[conformal.featureIndex]!;
      const bin = conformal.binEdges.filter((edge) => cond >= edge).length;
      // Recover which offset Python applied from its own two outputs.
      const applied = mondrian.expected[i]![2] - rawq.expected[i]![2];
      const upper = conformal.upperOffsetsCm[bin]!;
      if (upper >= 0) expect(applied).toBeCloseTo(upper, 9);
      binsSeen.add(bin);
    });
    expect([...binsSeen].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it("fixture covers the serving defaults, clamps, pinned columns and a mixed-phase window", () => {
    const inputs = fixture.edgeRows.map((row) => row.input);
    expect(inputs.filter((input) => input.snowFraction === 1).length).toBeGreaterThanOrEqual(8);
    expect(inputs.some((input) => input.snowFraction !== 1)).toBe(true);
    expect(inputs.some((input) => input.windDirDeg === undefined && input.aspectDeg === undefined)).toBe(true);
    expect(inputs.some((input) => input.windDirDeg !== undefined && input.aspectDeg === undefined)).toBe(true);
    expect(inputs.some((input) => input.dgzProximity === undefined)).toBe(true);
    expect(inputs.some((input) => input.slopeDeg === undefined)).toBe(true);
    expect(inputs.some((input) => input.elevationM === undefined)).toBe(true);
    expect(inputs.some((input) => input.lakeEffectIndex === true)).toBe(true);
    expect(inputs.some((input) => (input.slopeDeg ?? 0) > 90)).toBe(true);

    expect(fixture.degenerateStd).toBe(EDGE_MLP_DEGENERATE_STD);
    const pinnedSets = new Set<string>();
    for (const variant of fixture.variants) {
      const mlp = loadWeights(variant.weights).mlp;
      if (!mlp) throw new Error("fixture variant has no mlp");
      const degenerate = mlp.inputStd.flatMap((std, i) => (std <= EDGE_MLP_DEGENERATE_STD ? [i] : []));
      expect(variant.edgePinnedColumns).toEqual(degenerate);
      pinnedSets.add(degenerate.join(","));
    }
    // No pinned column, the lake-effect column alone, and the live global shape (8 and 10).
    expect([...pinnedSets].sort()).toEqual(["", "13", "8,10,13"]);
  });

  for (const variant of fixture.variants) {
    it(`evaluateCirqueEdgeModel feature assembly reaches the same quantiles: ${variant.name}`, () => {
      const weights = loadWeights(variant.weights);
      fixture.edgeRows.forEach((row, i) => {
        const [p10, p50, p90] = variant.edgeExpected[i]!;
        const snowFraction = row.input.snowFraction;
        if (snowFraction === undefined) throw new Error("fixture edge rows pin snowFraction");
        const out = evaluateCirqueEdgeModel(row.input, weights);
        // The Worker scales the (already 0.01-rounded) MLP quantiles by snowFraction and
        // rounds again; at snowFraction = 1 they pass straight through. It also zeroes p10
        // for trace events (precip < 3 mm or MLP p10 < 1.5 cm).
        const tolerance =
          snowFraction === 1 ? ROUNDING_TOLERANCE_CM : 0.005 * snowFraction + ROUNDING_TOLERANCE_CM;
        const p10Gated =
          row.input.precipMm < 3 || Math.round(p10 * 100) / 100 < 1.5 ? 0 : p10 * snowFraction;
        expect(Math.abs(out.snowP50Cm - p50 * snowFraction)).toBeLessThanOrEqual(tolerance);
        expect(Math.abs(out.snowP90Cm - p90 * snowFraction)).toBeLessThanOrEqual(tolerance);
        expect(Math.abs(out.snowP10Cm - p10Gated)).toBeLessThanOrEqual(tolerance);
      });
    });
  }
});
