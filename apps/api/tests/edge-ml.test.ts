import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EDGE_MODEL_V3,
  EdgeModelV3WeightsSchema,
  evaluateEdgeModelV3,
  evaluateQuantileMlp,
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

  test("EdgeModelV3WeightsSchema accepts weights with and without mlp", () => {
    expect(EdgeModelV3WeightsSchema.safeParse(DEFAULT_EDGE_MODEL_V3).success).toBe(true);
    expect(EdgeModelV3WeightsSchema.safeParse({ ...DEFAULT_EDGE_MODEL_V3, mlp: TINY_MLP }).success).toBe(
      true,
    );
  });

  test("evaluateEdgeModelV3 uses mlp when present and preserves zero-precip guard", () => {
    const withMlp = { ...DEFAULT_EDGE_MODEL_V3, mlp: TINY_MLP };
    const dry = evaluateEdgeModelV3({ precipMm: 0, tempC: -8 }, withMlp);
    expect(dry.snowP50Cm).toBe(0);

    const storm = evaluateEdgeModelV3(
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
});
