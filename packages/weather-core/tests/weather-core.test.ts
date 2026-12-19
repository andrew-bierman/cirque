import { describe, expect, test } from "bun:test";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V20_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V22_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V23_MODEL_R2_KEY,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  computeSnowFraction,
  computeWetBulbTempC,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  loadEdgeModelForCountry,
  selectEdgeModelKey,
  weightedCircularMeanDeg,
} from "../src";

describe("@cirque/weather-core", () => {
  test("computes alpine wet-bulb temperature and snow fraction", () => {
    const tw = computeWetBulbTempC(-6, 85);
    expect(tw).toBeLessThan(-6);
    expect(computeSnowFraction(tw)).toBeGreaterThan(0.95);
    expect(computeSnowFraction(5)).toBe(0);
  });

  test("selects Cirque-2.0 CONUS and Cirque-2.2 Global keys", () => {
    expect(selectEdgeModelKey("US")).toBe(CIRQUE_CONUS_MODEL_R2_KEY);
    expect(selectEdgeModelKey("JP")).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);
  });

  test("evaluates CirqueEdgeModel and Mondrian conformal offsets monotonically", () => {
    const out = evaluateCirqueEdgeModel({ precipMm: 18, tempC: -8, rhPct: 88, windKph: 16 }, DEFAULT_CIRQUE_EDGE_MODEL);
    expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
    expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);

    const mlpOut = evaluateQuantileMlp(
      [8, 10, 35, 2, -6, -12, 0.8, 15, 0.3, 200, 24, 0, 1, 0],
      {
        inputMean: Array.from({ length: 14 }, () => 0),
        inputStd: Array.from({ length: 14 }, () => 1),
        conformalOffsetCm: 0.2,
        mondrianConformal: {
          featureIndex: 2,
          binEdges: [10, 25],
          lowerOffsetsCm: [0.1, 0.5, 1.0],
          upperOffsetsCm: [0.5, 2.0, 5.0],
        },
        layers: [
          { weight: [Array.from({ length: 14 }, () => 0.05), Array.from({ length: 14 }, () => 0.05)], bias: [0, 0] },
          { weight: [[1, 0], [0.5, 0.5], [0.2, 0.8]], bias: [1, 1.5, 2] },
        ],
      },
    );
    expect(mlpOut.p10Cm).toBeLessThanOrEqual(mlpOut.p50Cm);
    expect(mlpOut.p50Cm).toBeLessThanOrEqual(mlpOut.p90Cm);
  });

  test("computes circular mean for wind direction across 0/360 wrap-around (#349)", () => {
    const north = weightedCircularMeanDeg([
      { value: 350, weight: 0.5 },
      { value: 10, weight: 0.5 },
    ]);
    expect(north < 1 || north > 359).toBe(true);

    const northEast = weightedCircularMeanDeg([
      { value: 355, weight: 1 },
      { value: 15, weight: 1 },
    ]);
    expect(northEast).toBeCloseTo(5, 3);

    const west = weightedCircularMeanDeg([
      { value: 260, weight: 1 },
      { value: 280, weight: 1 },
    ]);
    expect(west).toBeCloseTo(270, 3);

    // Boundary cases: opposite vectors cancel to 0, empty/NaN/non-positive weights handled safely
    expect(
      weightedCircularMeanDeg([
        { value: 90, weight: 1 },
        { value: 270, weight: 1 },
      ]),
    ).toBe(0);
    expect(weightedCircularMeanDeg([])).toBe(0);
    expect(
      weightedCircularMeanDeg([
        { value: Number.NaN, weight: 1 },
        { value: 180, weight: 0 },
        { value: 90, weight: -2 },
      ]),
    ).toBe(0);
    expect(
      weightedCircularMeanDeg([
        { value: Number.NaN, weight: 1 },
        { value: 180, weight: 0 },
        { value: 45, weight: 2 },
      ]),
    ).toBeCloseTo(45, 3);
  });

  test("passes optional slopeDeg into MLP feature index 10 with default 24 (#349)", () => {
    const slopeSensitiveMlp: QuantileMlpWeights = {
      inputMean: Array.from({ length: 14 }, () => 0),
      inputStd: Array.from({ length: 14 }, () => 1),
      conformalOffsetCm: 0,
      layers: [
        {
          weight: [
            Array.from({ length: 14 }, (_, i) => (i === 10 ? 0.25 : 0)),
            Array.from({ length: 14 }, () => 0),
            Array.from({ length: 14 }, () => 0),
          ],
          bias: [0, 5, 0],
        },
        {
          weight: [
            [1.0, 0.2, 0],
            [1.5, 0.3, 0],
            [2.0, 0.4, 0],
          ],
          bias: [0.5, 1.0, 1.5],
        },
      ],
    };
    const weights = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: slopeSensitiveMlp };
    const baseInput = { precipMm: 18, tempC: -8, rhPct: 88, windKph: 16, elevationM: 2800 };

    const omittedSlope = evaluateCirqueEdgeModel(baseInput, weights);
    const defaultSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 24 }, weights);
    const nanSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: Number.NaN }, weights);
    const negSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: -10 }, weights);
    const zeroSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 0 }, weights);
    const overMaxSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 120 }, weights);
    const maxSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 90 }, weights);
    const gentleSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 5 }, weights);
    const steepSlope = evaluateCirqueEdgeModel({ ...baseInput, slopeDeg: 45 }, weights);

    expect(omittedSlope).toEqual(defaultSlope);
    expect(nanSlope).toEqual(defaultSlope);
    expect(negSlope).toEqual(zeroSlope);
    expect(overMaxSlope).toEqual(maxSlope);
    expect(steepSlope.snowP50Cm).not.toBe(gentleSlope.snowP50Cm);
  });

  test("loadEdgeModelForCountry falls back through v2.4/v2.0 CONUS and v2.3/v2.2 Global keys in priority order (#349)", async () => {
    const makeWeights = (version: string) => ({ ...DEFAULT_CIRQUE_EDGE_MODEL, version });
    const store = new Map<string, string>([
      [CIRQUE_CONUS_V24_MODEL_R2_KEY, JSON.stringify(makeWeights("cirque-2.4-conus"))],
      [CIRQUE_CONUS_V20_MODEL_R2_KEY, JSON.stringify(makeWeights("cirque-2.0-conus"))],
      [CIRQUE_GLOBAL_V23_MODEL_R2_KEY, JSON.stringify(makeWeights("cirque-2.3-global"))],
      [CIRQUE_GLOBAL_V22_MODEL_R2_KEY, JSON.stringify(makeWeights("cirque-2.2-global"))],
    ]);
    const bucket: ObjectBucketLike = {
      async get(key: string) {
        const raw = store.get(key);
        return raw ? { json: async () => JSON.parse(raw) } : null;
      },
    };

    expect((await loadEdgeModelForCountry(bucket, "US", 24)).version).toBe("cirque-2.4-conus");
    expect((await loadEdgeModelForCountry(bucket, "US", 48)).version).toBe("cirque-2.4-conus");
    store.delete(CIRQUE_CONUS_V24_MODEL_R2_KEY);
    expect((await loadEdgeModelForCountry(bucket, "US", 24)).version).toBe("cirque-2.0-conus");
    expect((await loadEdgeModelForCountry(bucket, "US", 48)).version).toBe("cirque-2.0-conus");

    expect((await loadEdgeModelForCountry(bucket, "JP", 24)).version).toBe("cirque-2.3-global");
    store.delete(CIRQUE_GLOBAL_V23_MODEL_R2_KEY);
    expect((await loadEdgeModelForCountry(bucket, "JP", 24)).version).toBe("cirque-2.2-global");
    store.delete(CIRQUE_GLOBAL_V22_MODEL_R2_KEY);
    expect((await loadEdgeModelForCountry(bucket, "JP", 24)).version).toBe("cirque-2.0-conus");
  });
});
