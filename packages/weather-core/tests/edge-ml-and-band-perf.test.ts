import { describe, expect, it } from "bun:test";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  CirqueEdgeModelWeightsSchema,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketGetOptions,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  clearEdgeModelCaches,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  loadCirqueEdgeModel,
  parseCirqueEdgeModelWeights,
} from "../src/index";
import { buildBandForecast, computeModelHourForBand } from "../src/forecast-band";
import type { RawModelSeries } from "../src/forecast-models";

function makeMlp(withLayerNorm = true): QuantileMlpWeights {
  return {
    inputMean: Array.from({ length: 14 }, (_, i) => i * 0.25),
    inputStd: Array.from({ length: 14 }, (_, i) => (i === 8 ? 1e-6 : 1.5 + i * 0.1)),
    conformalOffsetCm: 0.5,
    mondrianConformal: {
      featureIndex: 1,
      binEdges: [5, 20],
      lowerOffsetsCm: [0.2, 0.5, 1.0],
      upperOffsetsCm: [0.4, 1.0, 2.0],
    },
    layers: [
      {
        weight: Array.from({ length: 8 }, (_, r) =>
          Array.from({ length: 14 }, (_, c) => (((r + 1) * (c + 3)) % 9 - 4) * 0.05),
        ),
        bias: Array.from({ length: 8 }, (_, i) => (i - 3) * 0.02),
        ...(withLayerNorm
          ? {
              lnWeight: Array.from({ length: 8 }, (_, i) => 0.95 + i * 0.01),
              lnBias: Array.from({ length: 8 }, (_, i) => (i - 4) * 0.01),
            }
          : {}),
      },
      {
        weight: Array.from({ length: 3 }, (_, r) =>
          Array.from({ length: 8 }, (_, c) => (((r + 2) * (c + 1)) % 7 - 3) * 0.09),
        ),
        bias: [0.8, 1.2, 1.5],
      },
    ],
  };
}

describe("edge-ml fast validation, conditional R2 revalidation, and forecast-band scratch parity", () => {
  it("matches CirqueEdgeModelWeightsSchema identically for valid & stripped payloads (with and without LayerNorm)", () => {
    for (const withLn of [true, false]) {
      const payload = {
        ...DEFAULT_CIRQUE_EDGE_MODEL,
        version: withLn ? "cirque-3.0-ln" : "cirque-3.0-noln",
        mlp: makeMlp(withLn),
        extraMetadata: { ignored: true },
      };
      const zodRes = CirqueEdgeModelWeightsSchema.safeParse(payload);
      const fastRes = parseCirqueEdgeModelWeights(payload);
      expect(zodRes.success).toBe(true);
      expect(fastRes.ok).toBe(true);
      if (zodRes.success && fastRes.ok) {
        expect(fastRes.weights).toEqual(zodRes.data);
      }
      // Exercise both LayerNorm-present and LayerNorm-absent compiled forward paths cleanly.
      const out = evaluateCirqueEdgeModel(
        { precipMm: 22, precipSpreadMm: 4, tempC: -8, rhPct: 90, windKph: 20, elevationM: 2900 },
        fastRes.ok ? fastRes.weights : DEFAULT_CIRQUE_EDGE_MODEL,
      );
      expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
      expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);
      expect(out.snowP50Cm).toBeGreaterThan(0);

      const vec = Array.from({ length: 14 }, (_, i) => i + 1);
      const direct = evaluateQuantileMlp(vec, payload.mlp);
      expect(direct.p10Cm).toBeLessThanOrEqual(direct.p50Cm);
      expect(direct.p50Cm).toBeLessThanOrEqual(direct.p90Cm);
    }
  });

  it("sends conditional R2 onlyIf.etagDoesNotMatch and handles metadata-only R2Object responses", async () => {
    clearEdgeModelCaches();
    const weights: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.0-cond",
      mlp: makeMlp(true),
    };
    const seenOptions: Array<ObjectBucketGetOptions | undefined> = [];
    let jsonReads = 0;

    const bucket: ObjectBucketLike = {
      async get(key: string, options?: ObjectBucketGetOptions) {
        if (key !== CIRQUE_CONUS_MODEL_R2_KEY) return null;
        seenOptions.push(options);
        if (options?.onlyIf?.etagDoesNotMatch === '"edge-etag-1"') {
          // Real Cloudflare R2 metadata-only R2Object (no body/json method).
          return { size: 4096, etag: '"edge-etag-1"' };
        }
        return {
          size: 4096,
          etag: '"edge-etag-1"',
          async json() {
            jsonReads += 1;
            return weights;
          },
        };
      },
    };

    const first = await loadCirqueEdgeModel(bucket);
    expect(first.version).toBe("cirque-3.0-cond");
    expect(jsonReads).toBe(1);
    expect(seenOptions[0]).toBeUndefined();

    const second = await loadCirqueEdgeModel(bucket);
    expect(second).toBe(first);
    expect(jsonReads).toBe(1);
    expect(seenOptions[1]).toEqual({ onlyIf: { etagDoesNotMatch: '"edge-etag-1"' } });
  });

  it("produces deterministic multi-day band forecasts with zero scratch bleed across models and hours", () => {
    const hours = 168;
    const baseMs = Date.UTC(2026, 11, 20, 0, 0, 0);
    const times = Array.from({ length: hours }, (_, h) =>
      new Date(baseMs + h * 3_600_000).toISOString().slice(0, 16),
    );
    const makeSeries = (id: string, tempBias: number, precipScale: number): RawModelSeries => ({
      spec: {
        modelId: id,
        openMeteoId: id,
        displayName: id,
        provider: "Test",
        baseWeight: 1,
        resolutionKm: 9,
      },
      tempC: Array.from({ length: hours }, (_, h) => -7 + tempBias + Math.sin(h / 12)),
      rhPct: Array.from({ length: hours }, () => 88),
      precipMm: Array.from({ length: hours }, (_, h) => (h % 6 < 3 ? 1.2 * precipScale : 0)),
      windKph: Array.from({ length: hours }, (_, h) => 18 + (h % 10)),
      windGustKph: Array.from({ length: hours }, (_, h) => 30 + (h % 15)),
      windDirDeg: Array.from({ length: hours }, (_, h) => (270 + h * 5) % 360),
      freezingLevelM: Array.from({ length: hours }, () => 1800),
      precipProbPct: Array.from({ length: hours }, () => 80),
      cloudCoverPct: Array.from({ length: hours }, () => 90),
      visibilityM: Array.from({ length: hours }, () => 1200),
      temp700mbC: Array.from({ length: hours }, () => -13),
    });

    const models = [
      makeSeries("ecmwf_ifs", 0, 1.0),
      makeSeries("noaa_hrrr", -0.5, 1.15),
      makeSeries("noaa_gfs", 0.4, 0.9),
    ];
    const band = {
      key: "summit" as const,
      label: "Summit",
      elevationM: 3200,
      elevationFt: 10499,
      aspectDeg: 315,
      slopeDeg: 28,
    };
    const weightsByBucket = {
      short: new Map([["noaa_hrrr", 1.5]]),
      mid: new Map([["ecmwf_ifs", 1.3]]),
      extended: new Map([["ecmwf_ifs", 1.4]]),
    };
    const mlWeights: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "cirque-3.0-band",
      mlp: makeMlp(true),
    };

    // Exported computeModelHourForBand still returns isolated objects per call.
    const h0 = computeModelHourForBand(models[0]!, 0, 2600, band);
    const h1 = computeModelHourForBand(models[1]!, 1, 2600, band);
    expect(h0).not.toBeNull();
    expect(h1).not.toBeNull();
    expect(h0).not.toBe(h1);

    const runA = buildBandForecast({
      band,
      times,
      models,
      weightsByBucket,
      gridElevM: 2600,
      edgeModels: { shortHorizon: mlWeights, multiHorizon: mlWeights },
    });
    const runB = buildBandForecast({
      band,
      times,
      models,
      weightsByBucket,
      gridElevM: 2600,
      edgeModels: { shortHorizon: mlWeights, multiHorizon: mlWeights },
    });
    expect(runB.forecast).toEqual(runA.forecast);
    expect(runA.forecast.hourly).toHaveLength(hours);
    expect(runA.forecast.daily.length).toBeGreaterThanOrEqual(7);
    expect(runA.forecast.snow48h.p50Cm).toBeGreaterThanOrEqual(runA.forecast.snow24h.p50Cm);
    expect(runA.forecast.snow7d.p50Cm).toBeGreaterThanOrEqual(runA.forecast.snow48h.p50Cm);
  });
});
