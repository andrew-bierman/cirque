import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CIRQUE_BENCHMARKS } from "@cirque/contracts";
import {
  CirqueEdgeModelWeightsSchema,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type QuantileMlpWeights,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  isCirqueEdgeModelWeights,
} from "../src";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTestMlp(overrides?: Partial<QuantileMlpWeights>): QuantileMlpWeights {
  return {
    inputMean: Array.from({ length: 14 }, () => 0),
    inputStd: Array.from({ length: 14 }, () => 1),
    conformalOffsetCm: 0.25,
    mondrianConformal: {
      featureIndex: 2, // nwp_p90_swe_mm
      binEdges: [10, 25, 50],
      lowerOffsetsCm: [0.1, 0.5, 1.0, 2.0],
      upperOffsetsCm: [0.5, 1.5, 3.0, 6.0],
      binCounts: [120, 80, 40, 15],
      alpha: 0.2,
    },
    layers: [
      {
        weight: [
          Array.from({ length: 14 }, () => 0.05),
          Array.from({ length: 14 }, () => 0.05),
        ],
        bias: [0, 0],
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
    ...overrides,
  };
}

function assertAllFiniteAndMonotonic(out: ReturnType<typeof evaluateCirqueEdgeModel>): void {
  expect(Number.isFinite(out.sweP10Mm)).toBe(true);
  expect(Number.isFinite(out.sweP50Mm)).toBe(true);
  expect(Number.isFinite(out.sweP90Mm)).toBe(true);
  expect(Number.isFinite(out.slrP50)).toBe(true);
  expect(Number.isFinite(out.snowP10Cm)).toBe(true);
  expect(Number.isFinite(out.snowP50Cm)).toBe(true);
  expect(Number.isFinite(out.snowP90Cm)).toBe(true);

  expect(out.sweP10Mm).toBeGreaterThanOrEqual(0);
  expect(out.sweP10Mm).toBeLessThanOrEqual(out.sweP50Mm);
  expect(out.sweP50Mm).toBeLessThanOrEqual(out.sweP90Mm);

  expect(out.snowP10Cm).toBeGreaterThanOrEqual(0);
  expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
  expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);

  if (out.slrP50 > 0) {
    expect(out.slrP50).toBeGreaterThanOrEqual(4.0);
    expect(out.slrP50).toBeLessThanOrEqual(24.0);
  }
}

describe("@cirque/weather-core artifacts, boundary, and fuzz tests", () => {
  test("validates CirqueEdgeModelWeightsSchema and rejects malformed weights", () => {
    expect(isCirqueEdgeModelWeights(DEFAULT_CIRQUE_EDGE_MODEL)).toBe(true);
    expect(
      isCirqueEdgeModelWeights({ ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeTestMlp() }),
    ).toBe(true);

    const invalidCases: unknown[] = [
      null,
      {},
      { ...DEFAULT_CIRQUE_EDGE_MODEL, version: "" },
      { ...DEFAULT_CIRQUE_EDGE_MODEL, sweBiasSlope: 0 },
      { ...DEFAULT_CIRQUE_EDGE_MODEL, sweSpreadScale: -1 },
      { ...DEFAULT_CIRQUE_EDGE_MODEL, slrBase: Number.NaN },
      { ...DEFAULT_CIRQUE_EDGE_MODEL, slrDgzBoost: Number.POSITIVE_INFINITY },
      {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        mlp: makeTestMlp({ inputMean: [0, 1] }),
      },
      {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        mlp: makeTestMlp({ inputStd: Array.from({ length: 14 }, () => -0.1) }),
      },
      {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        mlp: makeTestMlp({
          layers: [{ weight: [[1]], bias: [0] }],
        }),
      },
      {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        mlp: makeTestMlp({
          mondrianConformal: {
            featureIndex: 14,
            binEdges: [10],
            lowerOffsetsCm: [0.1, 0.2],
            upperOffsetsCm: [0.5, 1.0],
          },
        }),
      },
      {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        mlp: makeTestMlp({
          mondrianConformal: {
            featureIndex: 2,
            binEdges: [10],
            lowerOffsetsCm: [],
            upperOffsetsCm: [0.5],
          },
        }),
      },
    ];

    for (const candidate of invalidCases) {
      expect(CirqueEdgeModelWeightsSchema.safeParse(candidate).success).toBe(false);
    }
  });

  test("validates exported model_weights.json and scientific_benchmark_*.json artifacts", () => {
    const weightsPath = resolve(REPO_ROOT, "apps/engine/artifacts/model_weights.json");
    expect(existsSync(weightsPath)).toBe(true);
    const weightsRaw = JSON.parse(readFileSync(weightsPath, "utf-8")) as Record<string, unknown>;
    expect(weightsRaw.schemaVersion).toBe(1);
    expect(typeof weightsRaw.generatedAt).toBe("string");
    expect(weightsRaw.trainingRange).toBeDefined();
    expect(weightsRaw.slrModel).toBeDefined();
    expect(weightsRaw.biasBlend).toBeDefined();

    const experimentsDir = resolve(REPO_ROOT, "apps/engine/experiments");
    const benchmarkFiles = readdirSync(experimentsDir)
      .filter((name) => name.startsWith("scientific_benchmark_") && name.endsWith(".json"))
      .sort();
    expect(benchmarkFiles.length).toBeGreaterThanOrEqual(5);

    for (const file of benchmarkFiles) {
      const parsed = JSON.parse(readFileSync(resolve(experimentsDir, file), "utf-8")) as Record<
        string,
        unknown
      >;
      expect(typeof parsed).toBe("object");
      expect(parsed).not.toBeNull();
      expect(typeof parsed.generated_at).toBe("string");
    }

    expect(CIRQUE_BENCHMARKS.conus2026Unseen.coverage80pct).toBeGreaterThan(0.75);
    expect(CIRQUE_BENCHMARKS.globalV4.coverage80pct).toBeGreaterThan(0.75);
  });

  test("handles extreme and non-finite meteorological inputs safely", () => {
    const extremeInputs = [
      { precipMm: Number.NaN, tempC: Number.NaN, rhPct: Number.NaN, windKph: Number.NaN },
      {
        precipMm: Number.POSITIVE_INFINITY,
        tempC: Number.NEGATIVE_INFINITY,
        rhPct: Number.POSITIVE_INFINITY,
        windKph: Number.POSITIVE_INFINITY,
        elevationM: Number.NaN,
        horizonHours: Number.NaN,
        precipSpreadMm: Number.NaN,
      },
      { precipMm: -50, tempC: -60, rhPct: -20, windKph: -30, elevationM: -500, horizonHours: -5 },
      { precipMm: 250, tempC: 45, rhPct: 150, windKph: 260, elevationM: 8848, horizonHours: 720 },
      {
        precipMm: 25,
        tempC: -14,
        rhPct: 95,
        windKph: 10,
        windDirDeg: Number.NaN,
        aspectDeg: Number.NaN,
        slopeDeg: Number.NaN,
        dgzProximity: Number.NaN,
        snowFraction: Number.NaN,
        lakeEffectIndex: Number.NaN,
      },
    ];

    const mlpWeights = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeTestMlp() };
    for (const input of extremeInputs) {
      assertAllFiniteAndMonotonic(evaluateCirqueEdgeModel(input, DEFAULT_CIRQUE_EDGE_MODEL));
      assertAllFiniteAndMonotonic(evaluateCirqueEdgeModel(input, mlpWeights));
    }
  });

  test("enforces zero-precip, trace-precip clamping, and warm-rain cutoffs", () => {
    const mlpWeights = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeTestMlp() };

    const zero = evaluateCirqueEdgeModel({ precipMm: 0, tempC: -10, rhPct: 90 }, mlpWeights);
    expect(zero).toEqual({
      sweP10Mm: 0,
      sweP50Mm: 0,
      sweP90Mm: 0,
      slrP50: 0,
      snowP10Cm: 0,
      snowP50Cm: 0,
      snowP90Cm: 0,
    });

    // Trace precip (< 3.0 mm) clamps snowP10Cm to 0 in MLP path
    const trace = evaluateCirqueEdgeModel({ precipMm: 2.99, tempC: -10, rhPct: 90 }, mlpWeights);
    expect(trace.snowP10Cm).toBe(0);
    assertAllFiniteAndMonotonic(trace);

    const warmRain = evaluateCirqueEdgeModel({ precipMm: 25, tempC: 12, rhPct: 90 }, mlpWeights);
    expect(warmRain.sweP50Mm).toBeGreaterThan(0);
    expect(warmRain.slrP50).toBe(0);
    expect(warmRain.snowP10Cm).toBe(0);
    expect(warmRain.snowP50Cm).toBe(0);
    expect(warmRain.snowP90Cm).toBe(0);
  });

  test("transitions cleanly across Mondrian conformal regime bin edges", () => {
    const mlp = makeTestMlp({
      mondrianConformal: {
        featureIndex: 2,
        binEdges: [10, 25, 50],
        lowerOffsetsCm: [0.1, 0.8, 1.8, 3.0],
        upperOffsetsCm: [0.5, 2.0, 4.5, 8.0],
      },
    });

    const probeValues = [0, 9.999, 10, 10.001, 24.999, 25, 25.001, 49.999, 50, 120];
    const results = probeValues.map((cond) => {
      const features = [cond * 0.5, cond * 0.8, cond, 2, -8, -14, 0.8, 15, 0.25, 100, 24, 0, 1, 0];
      return evaluateQuantileMlp(features, mlp);
    });

    for (const r of results) {
      expect(r.p10Cm).toBeGreaterThanOrEqual(0);
      expect(r.p10Cm).toBeLessThanOrEqual(r.p50Cm);
      expect(r.p50Cm).toBeLessThanOrEqual(r.p90Cm);
    }

    // Crossing bin edge at 25 -> 50 increases upper conformal offset (4.5 vs 2.0)
    const below50 = results[7]!;
    const at50 = results[8]!;
    expect(at50.p90Cm - at50.p50Cm).toBeGreaterThan(below50.p90Cm - below50.p50Cm);
  });

  test("maintains finite monotonic invariants under deterministic seeded fuzzing", () => {
    const rand = mulberry32(404999);
    const mlpWeights = { ...DEFAULT_CIRQUE_EDGE_MODEL, mlp: makeTestMlp() };

    for (let i = 0; i < 200; i++) {
      const input = {
        precipMm: (rand() - 0.1) * 120,
        precipSpreadMm: (rand() - 0.1) * 40,
        tempC: rand() * 55 - 35,
        rhPct: rand() * 120 - 10,
        windKph: (rand() - 0.05) * 160,
        windDirDeg: rand() * 720 - 180,
        aspectDeg: rand() * 720 - 180,
        slopeDeg: rand() * 110 - 10,
        elevationM: rand() * 5000 - 200,
        horizonHours: rand() * 240,
        lakeEffectIndex: rand() > 0.5 ? rand() > 0.5 : rand() * 1.5 - 0.2,
      };
      assertAllFiniteAndMonotonic(evaluateCirqueEdgeModel(input, DEFAULT_CIRQUE_EDGE_MODEL));
      assertAllFiniteAndMonotonic(evaluateCirqueEdgeModel(input, mlpWeights));
    }
  });
});
