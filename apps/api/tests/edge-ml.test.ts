import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type ForecastResponse, ForecastResponseSchema } from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V30_MODEL_R2_KEY,
  type CirqueEdgeModelWeights,
  CirqueEdgeModelWeightsSchema,
  DEFAULT_CIRQUE_EDGE_MODEL,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  selectEdgeModelKey,
  type QuantileMlpWeights,
} from "../src/services/edge-ml";
import { clearInMemoryCaches } from "../src/storage/cache";
import type { Env } from "../src/types";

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

// ---------------------------------------------------------------------------
// End-to-end: GET /v1/resorts/:slug/forecast with mocked Open-Meteo and a mocked
// R2 weights binding. Nothing here touches the network.
// ---------------------------------------------------------------------------

const PHYSICS_FALLBACK_VERSION = "slr-rf-lgbm-v2";

/** Valid 14 -> 5 -> 3 MLP whose q50 grows with precip (feature 1) so storms give snow. */
function makeServingMlp(): QuantileMlpWeights {
  return {
    inputMean: Array.from({ length: 14 }, () => 0),
    inputStd: Array.from({ length: 14 }, () => 1),
    conformalOffsetCm: 0,
    mondrianConformal: {
      featureIndex: 2,
      binEdges: [8, 20, 40, 65],
      lowerOffsetsCm: [0.2, 0.5, 1.0, 1.5, 2.0],
      upperOffsetsCm: [0.5, 1.5, 3.0, 5.0, 8.0],
    },
    layers: [
      {
        weight: Array.from({ length: 5 }, (_, r) =>
          Array.from({ length: 14 }, (_, c) => (c === 1 ? 0.2 + 0.05 * r : 0.01 * (r - 2))),
        ),
        bias: [0, 0.1, -0.1, 0.2, 0],
        lnWeight: [1, 1, 1, 1, 1],
        lnBias: [0, 0, 0, 0, 0],
      },
      {
        weight: [
          [0.5, 0.2, 0.1, 0.3, 0.4],
          [0.3, 0.6, 0.2, 0.1, 0.5],
          [0.2, 0.1, 0.7, 0.4, 0.3],
        ],
        bias: [1.5, 2.0, 2.5],
      },
    ],
  };
}

function makeServingWeights(version: string): CirqueEdgeModelWeights {
  return { ...DEFAULT_CIRQUE_EDGE_MODEL, version, mlp: makeServingMlp() };
}

function buildStormOpenMeteo(modelIds: string[], hours = 168) {
  const baseTime = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const time = Array.from({ length: hours }, (_, h) =>
    new Date(baseTime + h * 3_600_000).toISOString().slice(0, 16),
  );
  const hourly: Record<string, unknown> = { time };
  modelIds.forEach((modelId, mIdx) => {
    const series = (fn: (h: number) => number | null) =>
      Array.from({ length: hours }, (_, h) => fn(h));
    const storm = (h: number) => (h >= 4 && h < 20 ? 1.8 : h >= 30 && h < 42 ? 1.1 : 0);
    hourly[`temperature_2m_${modelId}`] = series((h) => -8.5 + mIdx * 0.4 + Math.sin(h / 6));
    hourly[`relative_humidity_2m_${modelId}`] = series(() => 86);
    hourly[`apparent_temperature_${modelId}`] = series(() => -14);
    // One provider drops out mid-run with nulls, as real Open-Meteo members do.
    hourly[`precipitation_${modelId}`] = series((h) =>
      mIdx === 1 && h >= 48 ? null : storm(h) * (1 + mIdx * 0.08),
    );
    hourly[`snowfall_${modelId}`] = series((h) => storm(h) * 1.4);
    hourly[`precipitation_probability_${modelId}`] = series((h) => (storm(h) > 0 ? 90 : 20));
    hourly[`cloud_cover_${modelId}`] = series((h) => (storm(h) > 0 ? 96 : 30));
    hourly[`visibility_${modelId}`] = series((h) => (storm(h) > 0 ? 750 : 18000));
    hourly[`wind_speed_10m_${modelId}`] = series(() => 20 + mIdx * 1.5);
    hourly[`wind_gusts_10m_${modelId}`] = series(() => 34 + mIdx * 2);
    hourly[`wind_direction_10m_${modelId}`] = series(() => 300);
    hourly[`freezing_level_height_${modelId}`] = series(() => 1750);
  });
  return { elevation: 2680, hourly };
}

function makeUpstream(): { fetchFn: FetcherLike; calls: () => number } {
  let calls = 0;
  const fetchFn: FetcherLike = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith("https://api.open-meteo.com/")) {
      return new Response("unexpected upstream in edge-ml e2e test", { status: 404 });
    }
    calls += 1;
    const models = (new URL(url).searchParams.get("models") ?? "").split(",").filter(Boolean);
    return new Response(JSON.stringify(buildStormOpenMeteo(models)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchFn, calls: () => calls };
}

type WeightsObject = { payload: unknown; size?: number } | { throws: Error };

/** R2 binding double: `models/*` come from `models`, everything else is a plain KV store. */
function makeWeightsEnv(
  models: Record<string, WeightsObject>,
  options?: { getThrows?: Error },
): { env: Env; modelGets: string[] } {
  const modelGets: string[] = [];
  const other = new Map<string, string>();
  const bucket = {
    async get(key: string) {
      if (options?.getThrows) throw options.getThrows;
      if (!key.startsWith("models/")) {
        const stored = other.get(key);
        return stored === undefined ? null : { json: async () => JSON.parse(stored) };
      }
      modelGets.push(key);
      const entry = models[key];
      if (!entry) return null;
      if ("throws" in entry) {
        return {
          json: async () => {
            throw entry.throws;
          },
        };
      }
      return { size: entry.size, json: async () => entry.payload };
    },
    async put(key: string, value: string) {
      other.set(key, value);
    },
  } as unknown as R2Bucket;
  return { env: { FORECAST_BUCKET: bucket }, modelGets };
}

async function requestForecast(
  slug: string,
  env: Env,
): Promise<{ res: Response; forecast: ForecastResponse }> {
  const app = createApp({ fetchFn: makeUpstream().fetchFn });
  const res = await app.request(`/v1/resorts/${slug}/forecast`, {}, env);
  const text = await res.text();
  // A NaN anywhere in the payload serialises as `null` and fails the contract schema here.
  expect(text).not.toContain("NaN");
  const forecast = ForecastResponseSchema.parse(JSON.parse(text));
  return { res, forecast };
}

function expectWellFormedMlFields(forecast: ForecastResponse): void {
  for (const band of Object.values(forecast.bands)) {
    const ranges = [band.snow24h, band.snow48h, band.snow7d, ...band.daily.map((d) => d.snow)];
    for (const range of ranges) {
      for (const value of [range.p10Cm, range.p50Cm, range.p90Cm]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
      }
      expect(range.p10Cm).toBeLessThanOrEqual(range.p50Cm);
      expect(range.p50Cm).toBeLessThanOrEqual(range.p90Cm);
    }
    expect(band.snow48h.p50Cm).toBeGreaterThanOrEqual(band.snow24h.p50Cm);
    expect(band.snow7d.p50Cm).toBeGreaterThanOrEqual(band.snow48h.p50Cm);
    expect(Number.isFinite(band.avgSlr24h)).toBe(true);
    expect(band.avgSlr24h).toBeGreaterThanOrEqual(0);
  }
}

function expectServerTiming(res: Response): void {
  const header = res.headers.get("server-timing");
  expect(header).toBeTruthy();
  expect(header).toMatch(/dur=\d/);
}

describe("forecast API with mocked edge weights binding", () => {
  let warn: ReturnType<typeof spyOn<Console, "warn">>;

  beforeEach(() => {
    clearInMemoryCaches();
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    clearInMemoryCaches();
  });

  const edgeLogs = (): string[] =>
    warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith("[edge-ml]"));

  test("healthy weights: 200, Server-Timing, ML quantiles well-formed and attributed", async () => {
    const { env, modelGets } = makeWeightsEnv({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: makeServingWeights("cirque-3.2-global-residual") },
    });
    const { res, forecast } = await requestForecast("chamonix", env);

    expect(res.status).toBe(200);
    expectServerTiming(res);
    expect(forecast.provenance.cacheStatus).toBe("live");
    expect(forecast.provenance.mlModelVersion).toBe("cirque-3.2-global-residual");
    expectWellFormedMlFields(forecast);
    expect(forecast.bands.mid.snow24h.p50Cm).toBeGreaterThan(0);
    expect(forecast.bands.mid.snow24h.p90Cm).toBeGreaterThan(forecast.bands.mid.snow24h.p50Cm);
    // Non-US resolves one key for both horizons: exactly one weights read per forecast.
    expect(modelGets).toEqual([CIRQUE_GLOBAL_MODEL_R2_KEY]);
    expect(edgeLogs()).toEqual([]);
  });

  test("US routes short and multi-horizon keys; corrupt MH degrades to the short model", async () => {
    const { env, modelGets } = makeWeightsEnv({
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: makeServingWeights("cirque-3.0-conus") },
      [CIRQUE_CONUS_MH_MODEL_R2_KEY]: { throws: new SyntaxError("Unexpected end of JSON input") },
    });
    const { res, forecast } = await requestForecast("alta", env);

    expect(res.status).toBe(200);
    expectServerTiming(res);
    expect(forecast.provenance.mlModelVersion).toBe("cirque-3.0-conus");
    expectWellFormedMlFields(forecast);
    expect(modelGets).toContain(CIRQUE_CONUS_MH_MODEL_R2_KEY);
    expect(edgeLogs().some((l) => l.includes('"failure":"unreadable"'))).toBe(true);
    expect(edgeLogs().some((l) => l.includes("using older model"))).toBe(true);
  });

  const degraded: Array<[string, () => ReturnType<typeof makeWeightsEnv>, string]> = [
    ["weights missing from R2", () => makeWeightsEnv({}), '"primaryFailure":"missing"'],
    [
      "truncated JSON at the primary key",
      () =>
        makeWeightsEnv({
          [CIRQUE_GLOBAL_MODEL_R2_KEY]: {
            throws: new SyntaxError("Unexpected end of JSON input"),
          },
        }),
      '"failure":"unreadable"',
    ],
    [
      "wrong-shape object (training manifest uploaded as weights)",
      () =>
        makeWeightsEnv({
          [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: { schemaVersion: 1, slrModel: {}, biasBlend: {} } },
        }),
      '"failure":"invalid"',
    ],
    [
      "MLP whose bias vector is longer than its weight matrix",
      () => {
        const weights = structuredClone(makeServingWeights("corrupt-bias"));
        weights.mlp!.layers[0]!.bias = [0, 0.1, -0.1, 0.2, 0, 0.3];
        return makeWeightsEnv({ [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: weights } });
      },
      "mlp.layers.0.bias",
    ],
    [
      "MLP with mismatched hidden width",
      () => {
        const weights = structuredClone(makeServingWeights("corrupt-width"));
        weights.mlp!.layers[1]!.weight = weights.mlp!.layers[1]!.weight.map((row) => [...row, 0.1]);
        return makeWeightsEnv({ [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: weights } });
      },
      "mlp.layers.1.weight",
    ],
    [
      "NaN and null weights",
      () => {
        const weights = structuredClone(makeServingWeights("corrupt-nan")) as unknown as {
          mlp: { layers: Array<{ weight: unknown[][] }>; inputStd: unknown[] };
        };
        weights.mlp.layers[0]!.weight[0]![1] = Number.NaN;
        weights.mlp.inputStd[3] = null;
        return makeWeightsEnv({ [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: weights } });
      },
      '"failure":"invalid"',
    ],
    [
      "oversized object",
      () =>
        makeWeightsEnv({
          [CIRQUE_GLOBAL_MODEL_R2_KEY]: {
            payload: makeServingWeights("too-big"),
            size: 64 * 1024 * 1024,
          },
        }),
      '"failure":"oversized"',
    ],
    [
      "R2 binding throwing on every read",
      () => makeWeightsEnv({}, { getThrows: new Error("R2 internal error") }),
      "R2 internal error",
    ],
  ];

  for (const [name, makeEnv, expectedLog] of degraded) {
    test(`degraded (${name}): 200 with physics fallback, never a 500`, async () => {
      const { env } = makeEnv();
      const { res, forecast } = await requestForecast("chamonix", env);

      expect(res.status).toBe(200);
      expectServerTiming(res);
      // Open-Meteo succeeded, so this is the live physics forecast, not the static fallback.
      expect(forecast.provenance.cacheStatus).toBe("live");
      expect(forecast.provenance.mlModelVersion).toBe(PHYSICS_FALLBACK_VERSION);
      expectWellFormedMlFields(forecast);
      expect(forecast.bands.mid.snow24h.p50Cm).toBeGreaterThan(0);
      expect(edgeLogs().some((line) => line.includes(expectedLog))).toBe(true);
    });
  }

  test("corrupt primary falls back to the previous promoted model, not straight to physics", async () => {
    const corrupt = structuredClone(makeServingWeights("cirque-3.2-global-residual"));
    corrupt.mlp!.mondrianConformal!.upperOffsetsCm = [0.5, 1.5];
    const { env } = makeWeightsEnv({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: corrupt },
      [CIRQUE_GLOBAL_V30_MODEL_R2_KEY]: { payload: makeServingWeights("cirque-3.0-global") },
    });
    const { res, forecast } = await requestForecast("niseko", env);

    expect(res.status).toBe(200);
    expect(forecast.provenance.mlModelVersion).toBe("cirque-3.0-global");
    expectWellFormedMlFields(forecast);
    expect(edgeLogs()[0]).toContain("upperOffsetsCm must have binEdges.length + 1 (5) entries, got 2");
  });

  test("columns that were constant in training are served at their mean, not as 1e6 z-scores", async () => {
    // Shape of the live cirque-3.2-global-residual export: windward_alignment (8) and
    // slope_deg (10) never varied in training, so their std is the exporter's 1e-6 floor and
    // their first-layer weights are untrained noise.
    const degenerate = (columnWeight: number): CirqueEdgeModelWeights => {
      const weights = structuredClone(makeServingWeights("cirque-3.2-global-residual"));
      const mlp = weights.mlp!;
      mlp.inputMean[8] = 0.9659;
      mlp.inputStd[8] = 1e-6;
      mlp.inputMean[10] = 18;
      mlp.inputStd[10] = 1e-6;
      mlp.layers[0]!.weight.forEach((row, r) => {
        row[8] = columnWeight * (r - 2);
        row[10] = columnWeight * (2 - r) * 0.7;
      });
      return weights;
    };
    const snow = async (weights: CirqueEdgeModelWeights) => {
      clearInMemoryCaches();
      const { env } = makeWeightsEnv({ [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: weights } });
      const { res, forecast } = await requestForecast("chamonix", env);
      expect(res.status).toBe(200);
      expect(forecast.provenance.mlModelVersion).toBe("cirque-3.2-global-residual");
      expectWellFormedMlFields(forecast);
      return Object.values(forecast.bands).map((band) => [band.snow24h, band.snow48h]);
    };

    // With those two columns' weights zeroed the features cannot matter: that is the oracle.
    const oracle = await snow(degenerate(0));
    expect(await snow(degenerate(0.3))).toEqual(oracle);
    expect(oracle[1]![0]!.p50Cm).toBeGreaterThan(0);
    expect(edgeLogs()).toEqual([]);
  });

  test("weights exported with a different feature order are refused, with the column named", async () => {
    const reordered = {
      ...makeServingWeights("cirque-3.2-global-residual"),
      sweFeatures: [
        "nwp_p50_swe_mm",
        "nwp_p10_swe_mm",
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
      ],
    };
    const { env } = makeWeightsEnv({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: reordered },
      [CIRQUE_GLOBAL_V30_MODEL_R2_KEY]: { payload: makeServingWeights("cirque-3.0-global") },
    });
    const { res, forecast } = await requestForecast("niseko", env);

    expect(res.status).toBe(200);
    expect(forecast.provenance.mlModelVersion).toBe("cirque-3.0-global");
    expectWellFormedMlFields(forecast);
    expect(edgeLogs()[0]).toContain('sweFeatures.0: feature 0 is \\"nwp_p50_swe_mm\\"');
  });

  test("southern-hemisphere and dateline-adjacent resorts stay well-formed with ML weights", async () => {
    const { env } = makeWeightsEnv({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: makeServingWeights("cirque-3.2-global-residual") },
    });
    for (const slug of ["portillo", "remarkables", "perisher", "niseko"]) {
      clearInMemoryCaches();
      const { res, forecast } = await requestForecast(slug, env);
      expect(res.status).toBe(200);
      expectWellFormedMlFields(forecast);
    }
  });
});
