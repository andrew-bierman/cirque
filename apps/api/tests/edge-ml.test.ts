import { describe, expect, test } from "bun:test";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CirqueEdgeModelWeightsSchema,
  DEFAULT_CIRQUE_EDGE_MODEL,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  selectEdgeModelKey,
  type QuantileMlpWeights,
} from "../src/services/edge-ml";

const TINY_MLP: QuantileMlpWeights = {
  inputMean: Array.from({ length: 14 }, () => 0),
  inputStd: Array.from({ length: 14 }, () => 1),
  conformalOffsetCm: 0.5,
  layers: [
    {
      weight: [Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.5 : 0)), Array.from({ length: 14 }, () => 0.1)],
      bias: [0, 0],
      lnWeight: [1, 1],
      lnBias: [0, 0],
    },
    {
      weight: [
        [1, 0],
        [0.5, 0.5],
        [0.2, 0.8],
      ],
      bias: [1.0, 1.5, 2.0],
    },
  ],
};

describe("EdgeML v3 Quantile MLP inference", () => {
  test("evaluateQuantileMlp enforces monotonic calibrated quantiles", () => {
    const out = evaluateQuantileMlp(
      [10, 12, 14, 2, -6, -12, 0.8, 22, 0.4, 200, 24, 0.1, 0.9, 0.2],
      TINY_MLP,
    );
    expect(out.p10Cm).toBeGreaterThanOrEqual(0);
    expect(out.p10Cm).toBeLessThanOrEqual(out.p50Cm);
    expect(out.p50Cm).toBeLessThanOrEqual(out.p90Cm);
  });

  test("CirqueEdgeModelWeightsSchema accepts weights with and without mlp", () => {
    expect(CirqueEdgeModelWeightsSchema.safeParse(DEFAULT_CIRQUE_EDGE_MODEL).success).toBe(true);
    expect(CirqueEdgeModelWeightsSchema.safeParse({ ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: TINY_MLP }).success).toBe(
      true,
    );
    expect(CIRQUE_CONUS_MODEL_R2_KEY).toBe("models/cirque-3.0-conus.json");
    expect(CIRQUE_CONUS_MH_MODEL_R2_KEY).toBe("models/cirque-3.1-conus-mh.json");
  });

  test("evaluateCirqueEdgeModel uses mlp when present and preserves zero-precip guard", () => {
    const withMlp = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: TINY_MLP };
    const dry = evaluateCirqueEdgeModel({ precipMm: 0, tempC: -8 }, withMlp);
    expect(dry.snowP50Cm).toBe(0);

    const storm = evaluateCirqueEdgeModel(
      { precipMm: 18, precipSpreadMm: 3, tempC: -7, rhPct: 88, windKph: 24, elevationM: 2800 },
      withMlp,
    );
    expect(storm.snowP10Cm).toBeLessThanOrEqual(storm.snowP50Cm);
    expect(storm.snowP50Cm).toBeLessThanOrEqual(storm.snowP90Cm);
    expect(storm.snowP50Cm).toBeGreaterThan(0);
  });

  test("evaluateQuantileMlp applies regime-specific mondrianConformal offsets", () => {
    const mondrianMlp: QuantileMlpWeights = {
      ...TINY_MLP,
      conformalOffsetCm: 0.5,
      mondrianConformal: {
        featureIndex: 2,
        binEdges: [10, 25],
        lowerOffsetsCm: [0.1, 0.5, 1.0],
        upperOffsetsCm: [0.5, 2.0, 5.0],
      },
    };
    const light = evaluateQuantileMlp([4, 5, 6, 1, -6, -12, 0.8, 15, 0.4, 200, 24, 0.1, 0.9, 0.2], mondrianMlp);
    const heavy = evaluateQuantileMlp([4, 5, 30, 1, -6, -12, 0.8, 15, 0.4, 200, 24, 0.1, 0.9, 0.2], mondrianMlp);
    expect(heavy.p90Cm - heavy.p50Cm).toBeGreaterThan(light.p90Cm - light.p50Cm);
    expect(heavy.p10Cm).toBeLessThanOrEqual(heavy.p50Cm);
  });

  test("selectEdgeModelKey routes US >= 48h to Cirque-3.1-MH and clamps trace p10", () => {
    expect(selectEdgeModelKey("US", 24)).toBe(CIRQUE_CONUS_MODEL_R2_KEY);
    expect(selectEdgeModelKey("US", 48)).toBe(CIRQUE_CONUS_MH_MODEL_R2_KEY);
    expect(selectEdgeModelKey("US", 72)).toBe(CIRQUE_CONUS_MH_MODEL_R2_KEY);
    expect(selectEdgeModelKey("CH", 48)).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);

    const withMlp = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: TINY_MLP };
    const trace = evaluateCirqueEdgeModel(
      { precipMm: 1.5, precipSpreadMm: 0.2, tempC: -6, rhPct: 85, windKph: 15, elevationM: 2600 },
      withMlp,
    );
    expect(trace.snowP10Cm).toBe(0);
    expect(trace.snowP50Cm).toBeGreaterThanOrEqual(0);
  });

  test("evaluateQuantileMlp clamps p10 <= p50 instead of pushing p50 upward on negative Mondrian lowerOffsetsCm", () => {
    const baseline = evaluateQuantileMlp(
      [4, 5, 6, 1, -6, -12, 0.8, 15, 0.4, 200, 24, 0.1, 0.9, 0.2],
      { ...TINY_MLP, conformalOffsetCm: 0 },
    );
    const negativeLowerMlp: QuantileMlpWeights = {
      ...TINY_MLP,
      conformalOffsetCm: 0,
      mondrianConformal: {
        featureIndex: 2,
        binEdges: [10],
        lowerOffsetsCm: [-5.0, -5.0],
        upperOffsetsCm: [1.0, 1.0],
      },
    };
    const adjusted = evaluateQuantileMlp(
      [4, 5, 6, 1, -6, -12, 0.8, 15, 0.4, 200, 24, 0.1, 0.9, 0.2],
      negativeLowerMlp,
    );
    expect(adjusted.p50Cm).toBe(baseline.p50Cm);
    expect(adjusted.p10Cm).toBeLessThanOrEqual(adjusted.p50Cm);
    expect(adjusted.p50Cm).toBeLessThanOrEqual(adjusted.p90Cm);
  });
});
