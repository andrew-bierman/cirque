import { describe, expect, it } from "bun:test";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  clearEdgeModelCaches,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  loadCirqueEdgeModel,
  loadEdgeModelsForCountry,
} from "../src/edge-ml";

function makeTestMlp(): QuantileMlpWeights {
  const inputMean = Array.from({ length: 14 }, (_, i) => i * 0.5);
  const inputStd = Array.from({ length: 14 }, (_, i) => (i === 10 ? 1e-6 : 2.0 + i * 0.1));
  return {
    inputMean,
    inputStd,
    conformalOffsetCm: 0.75,
    mondrianConformal: {
      featureIndex: 1,
      binEdges: [10, 30],
      lowerOffsetsCm: [0.4, 0.8, 1.4],
      upperOffsetsCm: [0.5, 1.1, 1.8],
    },
    layers: [
      {
        weight: Array.from({ length: 6 }, (_, r) =>
          Array.from({ length: 14 }, (_, c) => ((r + 1) * (c + 2) % 7 - 3) * 0.08),
        ),
        bias: [0.1, -0.05, 0.02, 0.08, -0.03, 0.04],
        lnWeight: [1.05, 0.95, 1.0, 1.1, 0.9, 1.02],
        lnBias: [0.01, -0.02, 0.0, 0.03, -0.01, 0.02],
      },
      {
        weight: Array.from({ length: 3 }, (_, r) =>
          Array.from({ length: 6 }, (_, c) => ((r + 2) * (c + 1) % 5 - 2) * 0.12),
        ),
        bias: [0.3, 0.6, 0.4],
      },
    ],
  };
}

function makeWeights(version: string, mlp?: QuantileMlpWeights): CirqueEdgeModelWeights {
  return {
    ...DEFAULT_CIRQUE_EDGE_MODEL,
    version,
    ...(mlp ? { mlp } : {}),
  };
}

describe("edge-ml compiled MLP and R2 read coalescing/ETag reuse", () => {
  it("produces deterministic monotonic quantiles without cross-call scratch contamination", () => {
    const mlp = makeTestMlp();
    const weights = makeWeights("cirque-3.0-test", mlp);

    const stormA = {
      precipMm: 38,
      precipSpreadMm: 6,
      tempC: -9,
      rhPct: 92,
      windKph: 28,
      windDirDeg: 290,
      aspectDeg: 310,
      elevationM: 2950,
      slopeDeg: 34,
      horizonHours: 24,
    };
    const stormB = {
      precipMm: 8,
      precipSpreadMm: 1.5,
      tempC: -2,
      rhPct: 78,
      windKph: 14,
      windDirDeg: 180,
      aspectDeg: 330,
      elevationM: 2400,
      slopeDeg: 12,
      horizonHours: 24,
    };

    const firstA = evaluateCirqueEdgeModel(stormA, weights);
    const firstB = evaluateCirqueEdgeModel(stormB, weights);
    const secondA = evaluateCirqueEdgeModel(stormA, weights);
    const secondB = evaluateCirqueEdgeModel(stormB, weights);

    expect(secondA).toEqual(firstA);
    expect(secondB).toEqual(firstB);
    expect(firstA.snowP10Cm).toBeLessThanOrEqual(firstA.snowP50Cm);
    expect(firstA.snowP50Cm).toBeLessThanOrEqual(firstA.snowP90Cm);

    // Direct evaluateQuantileMlp accepts both readonly number[] and Float64Array identically.
    const rawVec = Array.from({ length: 14 }, (_, i) => i * 1.25);
    const outArray = evaluateQuantileMlp(rawVec, mlp);
    const outTyped = evaluateQuantileMlp(new Float64Array(rawVec), mlp);
    expect(outTyped).toEqual(outArray);
  });

  it("coalesces concurrent R2 reads for the same bucket and key into one fetch", async () => {
    clearEdgeModelCaches();
    let getCalls = 0;
    let jsonCalls = 0;
    const weights = makeWeights("cirque-3.0-coalesced", makeTestMlp());

    const bucket: ObjectBucketLike = {
      async get(key: string) {
        if (key !== CIRQUE_CONUS_MODEL_R2_KEY) return null;
        getCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          size: 1024,
          async json() {
            jsonCalls += 1;
            return weights;
          },
        };
      },
    };

    const [a, b, c] = await Promise.all([
      loadCirqueEdgeModel(bucket),
      loadCirqueEdgeModel(bucket),
      loadCirqueEdgeModel(bucket),
    ]);

    expect(getCalls).toBe(1);
    expect(jsonCalls).toBe(1);
    expect(a.version).toBe("cirque-3.0-coalesced");
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("reuses validated weights when R2 ETag matches, cancels unused body, and refreshes when ETag changes", async () => {
    clearEdgeModelCaches();
    let activeEtag = '"r2-etag-v1"';
    let activeWeights = makeWeights("cirque-3.0-v1", makeTestMlp());
    let jsonCalls = 0;
    let cancelledBodies = 0;

    const bucket: ObjectBucketLike = {
      async get(key: string) {
        if (key !== CIRQUE_CONUS_MODEL_R2_KEY) return null;
        const body = new ReadableStream<Uint8Array>({
          cancel() {
            cancelledBodies += 1;
          },
        });
        return {
          size: 2048,
          etag: activeEtag,
          body,
          async json() {
            jsonCalls += 1;
            return activeWeights;
          },
        };
      },
    };

    const first = await loadCirqueEdgeModel(bucket);
    expect(first.version).toBe("cirque-3.0-v1");
    expect(jsonCalls).toBe(1);
    expect(cancelledBodies).toBe(0);

    // Same ETag: skips obj.json() and Zod validation, returns identical reference, cancels unused body.
    const second = await loadCirqueEdgeModel(bucket);
    expect(second).toBe(first);
    expect(jsonCalls).toBe(1);
    expect(cancelledBodies).toBe(1);

    // Rotated ETag: immediately re-parses and returns updated weights.
    activeEtag = '"r2-etag-v2"';
    activeWeights = makeWeights("cirque-3.0-v2", makeTestMlp());
    const third = await loadCirqueEdgeModel(bucket);
    expect(third.version).toBe("cirque-3.0-v2");
    expect(jsonCalls).toBe(2);

    // Concurrent loadEdgeModelsForCountry shares reads cleanly.
    const [m1, m2] = await Promise.all([
      loadEdgeModelsForCountry(bucket, "US"),
      loadEdgeModelsForCountry(bucket, "US"),
    ]);
    expect(m1.shortHorizon.version).toBe("cirque-3.0-v2");
    expect(m2.shortHorizon).toBe(m1.shortHorizon);
  });
});
