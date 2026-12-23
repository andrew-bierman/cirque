import { describe, expect, it } from "bun:test";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  findAnchorHourIndex,
  loadEdgeModelsForCountry,
  selectEdgeModelKey,
} from "../src/index";

function makeModel(version: string): CirqueEdgeModelWeights {
  return { ...DEFAULT_CIRQUE_EDGE_MODEL, version };
}

function makeBucket(models: Record<string, unknown>): {
  bucket: ObjectBucketLike;
  lookups: string[];
} {
  const lookups: string[] = [];
  const bucket: ObjectBucketLike = {
    async get(key: string) {
      lookups.push(key);
      if (!(key in models)) return null;
      const payload = models[key];
      return { json: async () => payload };
    },
  };
  return { bucket, lookups };
}

function makeConstantMlp(
  q10Bias: number,
  q50Bias: number,
  q90Bias: number,
  conformalOffsetCm = 0,
): QuantileMlpWeights {
  // First layer maps any 14-feature input to zero (zero weights + zero bias),
  // layerNorm turns a constant vector into zeros and GELU(0) = 0. The final
  // layer therefore returns its bias regardless of the input features.
  return {
    inputMean: new Array<number>(14).fill(0),
    inputStd: new Array<number>(14).fill(1),
    conformalOffsetCm,
    layers: [
      {
        weight: Array.from({ length: 3 }, () => new Array<number>(14).fill(0)),
        bias: [0, 0, 0],
      },
      {
        weight: Array.from({ length: 3 }, () => new Array<number>(3).fill(0)),
        bias: [q10Bias, q50Bias, q90Bias],
      },
    ],
  };
}

function naiveHourlyTimes(startUtcIso: string, count: number): string[] {
  const startMs = Date.parse(startUtcIso);
  return Array.from({ length: count }, (_, h) =>
    new Date(startMs + h * 3600_000).toISOString().slice(0, 16),
  );
}

describe("inference edge cases", () => {
  it("selects CONUS keys below 48h, multi-horizon at 48h+, and global elsewhere", () => {
    expect(selectEdgeModelKey("US", 47)).toBe(CIRQUE_CONUS_MODEL_R2_KEY);
    expect(selectEdgeModelKey("US", 48)).toBe(CIRQUE_CONUS_MH_MODEL_R2_KEY);
    expect(selectEdgeModelKey("US", 72)).toBe(CIRQUE_CONUS_MH_MODEL_R2_KEY);
    expect(selectEdgeModelKey("JP", 47)).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);
    expect(selectEdgeModelKey("JP", 72)).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);
    expect(selectEdgeModelKey("ca", 24)).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);
  });

  it("loads default models for both horizons when no bucket is provided", async () => {
    for (const country of ["US", "JP"]) {
      const { shortHorizon, multiHorizon } = await loadEdgeModelsForCountry(undefined, country);
      expect(shortHorizon).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
      expect(multiHorizon).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    }
  });

  it("deduplicates equal short/multi lookups for non-US and uses both lookups for US", async () => {
    const globalModel = makeModel("global-residual-v3.2");
    const jp = makeBucket({ [CIRQUE_GLOBAL_MODEL_R2_KEY]: globalModel });
    const jpModels = await loadEdgeModelsForCountry(jp.bucket, "JP");
    expect(jp.lookups).toEqual([CIRQUE_GLOBAL_MODEL_R2_KEY]);
    expect(jpModels.shortHorizon).toEqual(globalModel);
    expect(jpModels.multiHorizon).toEqual(globalModel);

    const conusShortModel = makeModel("conus-v3.0");
    const conusMhModel = makeModel("conus-mh-v3.1");
    const us = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: conusShortModel,
      [CIRQUE_CONUS_MH_MODEL_R2_KEY]: conusMhModel,
    });
    const usModels = await loadEdgeModelsForCountry(us.bucket, "US");
    expect(us.lookups.length).toBe(2);
    expect(new Set(us.lookups)).toEqual(
      new Set([CIRQUE_CONUS_MODEL_R2_KEY, CIRQUE_CONUS_MH_MODEL_R2_KEY]),
    );
    expect(usModels.shortHorizon).toEqual(conusShortModel);
    expect(usModels.multiHorizon).toEqual(conusMhModel);
  });

  it("returns 0 when fewer than 24 hours remain after the anchor", () => {
    const times = naiveHourlyTimes("2026-01-01T00:00:00Z", 48);
    // 30 hours remain, fewer than 24 after index 30 (48 - 30 = 18).
    expect(findAnchorHourIndex(times, new Date("2026-01-02T06:00:00Z"))).toBe(0);

    const shortSeries = naiveHourlyTimes("2026-01-01T00:00:00Z", 30);
    expect(findAnchorHourIndex(shortSeries, new Date("2026-01-01T10:00:00Z"))).toBe(0);
  });

  it("enforces the exact 23-vs-24-hour remaining boundary", () => {
    const times = naiveHourlyTimes("2026-01-01T00:00:00Z", 48);
    // Index 24 leaves exactly 24 hours (indices 24..47).
    expect(findAnchorHourIndex(times, new Date("2026-01-02T00:00:00Z"))).toBe(24);
    // Index 25 leaves only 23 hours -> fall back to 0.
    expect(findAnchorHourIndex(times, new Date("2026-01-02T01:00:00Z"))).toBe(0);
  });

  it("preserves offset anchoring and applies the 24h boundary after offsetting", () => {
    const times = naiveHourlyTimes("2026-12-14T00:00:00Z", 48);
    const utcOffsetSeconds = -25200; // America/Denver (UTC-7)
    // Local index 24 ("2026-12-15T00:00" wall clock) is 2026-12-15T07:00Z.
    expect(findAnchorHourIndex(times, new Date("2026-12-15T07:00:00Z"), utcOffsetSeconds)).toBe(
      24,
    );
    // One hour later local index 25 leaves 23 hours -> 0.
    expect(findAnchorHourIndex(times, new Date("2026-12-15T08:00:00Z"), utcOffsetSeconds)).toBe(0);
  });

  it("grows p90-p50 spread from 24h to 48h and saturates at 144h", () => {
    const baseInput = { precipMm: 10, precipSpreadMm: 5, tempC: -5, snowFraction: 1 };
    const at24 = evaluateCirqueEdgeModel({ ...baseInput, horizonHours: 24 });
    const at48 = evaluateCirqueEdgeModel({ ...baseInput, horizonHours: 48 });
    const at144 = evaluateCirqueEdgeModel({ ...baseInput, horizonHours: 144 });
    const at240 = evaluateCirqueEdgeModel({ ...baseInput, horizonHours: 240 });

    const spread24 = at24.sweP90Mm - at24.sweP50Mm;
    const spread48 = at48.sweP90Mm - at48.sweP50Mm;
    const spread144 = at144.sweP90Mm - at144.sweP50Mm;
    const spread240 = at240.sweP90Mm - at240.sweP50Mm;

    expect(spread24).toBeGreaterThan(0);
    expect(spread48).toBeGreaterThan(spread24);
    expect(spread144).toBeGreaterThan(spread48);
    expect(spread144).toBeCloseTo(spread240, 10);
    expect(at144).toEqual(at240);
  });

  it("treats wind directions 360 and 0 as circularly equal and respects aspect alignment", () => {
    const baseInput = { precipMm: 10, tempC: -5, snowFraction: 1, aspectDeg: 0 };
    const wind0 = evaluateCirqueEdgeModel({ ...baseInput, windDirDeg: 0 });
    const wind360 = evaluateCirqueEdgeModel({ ...baseInput, windDirDeg: 360 });
    const leeAspect = evaluateCirqueEdgeModel({ ...baseInput, windDirDeg: 0, aspectDeg: 180 });

    expect(wind360).toEqual(wind0);
    expect(wind0.sweP50Mm).toBeGreaterThan(DEFAULT_CIRQUE_EDGE_MODEL.sweBiasSlope * 10);
    expect(wind0.sweP50Mm).toBeGreaterThan(leeAspect.sweP50Mm);
    expect(leeAspect.sweP50Mm).toBeCloseTo(DEFAULT_CIRQUE_EDGE_MODEL.sweBiasSlope * 10, 6);
  });

  it("zeroes snow quantiles at snowFraction <= 0.05 while keeping finite monotonic SWE", () => {
    for (const snowFraction of [0, 0.05]) {
      const out = evaluateCirqueEdgeModel({
        precipMm: 10,
        precipSpreadMm: 5,
        tempC: -5,
        snowFraction,
      });
      expect(out.snowP10Cm).toBe(0);
      expect(out.snowP50Cm).toBe(0);
      expect(out.snowP90Cm).toBe(0);
      expect(out.slrP50).toBe(0);

      expect(Number.isFinite(out.sweP10Mm)).toBe(true);
      expect(Number.isFinite(out.sweP50Mm)).toBe(true);
      expect(Number.isFinite(out.sweP90Mm)).toBe(true);
      expect(out.sweP50Mm).toBeGreaterThan(0);
      expect(out.sweP10Mm).toBeGreaterThanOrEqual(0);
      expect(out.sweP10Mm).toBeLessThanOrEqual(out.sweP50Mm);
      expect(out.sweP50Mm).toBeLessThanOrEqual(out.sweP90Mm);
    }
  });

  it("evaluateQuantileMlp enforces 0 <= p10 <= p50 <= p90 and clamps p10 at zero", () => {
    const features = new Array<number>(14).fill(0);

    const ordered = evaluateQuantileMlp(features, makeConstantMlp(0, 0, 0));
    expect(ordered.p10Cm).toBeGreaterThanOrEqual(0);
    expect(ordered.p10Cm).toBeLessThanOrEqual(ordered.p50Cm);
    expect(ordered.p50Cm).toBeLessThanOrEqual(ordered.p90Cm);
    expect(Number.isFinite(ordered.p90Cm)).toBe(true);

    // Large conformal lower offset pushes raw q10 - offset below zero.
    const clamped = evaluateQuantileMlp(features, makeConstantMlp(0, 1, 1, 100));
    expect(clamped.p10Cm).toBe(0);
    expect(clamped.p50Cm).toBeGreaterThan(0);
    expect(clamped.p10Cm).toBeLessThanOrEqual(clamped.p50Cm);
    expect(clamped.p50Cm).toBeLessThanOrEqual(clamped.p90Cm);
  });

  it("clamps MLP-driven snow p10 to 0 below the 1.5 cm trace cutoff", () => {
    // q10 = softplus(-1) ~= 0.313 cm (< 1.5), q50 ~= 1.626 cm.
    const belowCutoff = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeConstantMlp(-1, 1, 1) };
    const belowOut = evaluateCirqueEdgeModel(
      { precipMm: 10, precipSpreadMm: 5, tempC: -5, snowFraction: 1, horizonHours: 24 },
      belowCutoff,
    );
    const mlpBelow = evaluateQuantileMlp(new Array<number>(14).fill(0), belowCutoff.mlp!);
    expect(mlpBelow.p10Cm).toBeLessThan(1.5);
    expect(belowOut.snowP10Cm).toBe(0);
    expect(belowOut.snowP50Cm).toBeGreaterThan(0);
    expect(belowOut.snowP50Cm).toBeLessThanOrEqual(belowOut.snowP90Cm);

    // q10 = softplus(2.5) ~= 2.578 cm (>= 1.5) keeps a nonzero p10.
    const aboveCutoff = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeConstantMlp(2.5, 0.5, 0.5) };
    const aboveOut = evaluateCirqueEdgeModel(
      { precipMm: 10, precipSpreadMm: 5, tempC: -5, snowFraction: 1, horizonHours: 24 },
      aboveCutoff,
    );
    const mlpAbove = evaluateQuantileMlp(new Array<number>(14).fill(0), aboveCutoff.mlp!);
    expect(mlpAbove.p10Cm).toBeGreaterThanOrEqual(1.5);
    expect(aboveOut.snowP10Cm).toBeGreaterThan(0);
    expect(aboveOut.snowP10Cm).toBeLessThanOrEqual(aboveOut.snowP50Cm);
  });
});
