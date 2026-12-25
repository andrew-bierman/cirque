import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  ForecastResponseSchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
} from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { FORECAST_CACHE_CONTROL } from "../src/routes/forecast";
import { OBSERVATIONS_CACHE_CONTROL } from "../src/routes/observations";
import {
  FALLBACK_TTL_MS,
  FORECAST_TTL_MS,
  clearInMemoryCaches,
  getCachedForecast,
  getCachedObservations,
  putCachedForecast,
  putCachedObservations,
} from "../src/storage/cache";
import type { Env } from "../src/types";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const OBSERVATIONS_TTL_MS = 15 * 60_000;
const ALTA_FORECAST = "/v1/resorts/alta/forecast";
const ALTA_OBSERVATIONS = "/v1/resorts/alta/observations";

const realWarn = console.warn;
let warnings: string[] = [];

function openMeteoPayload() {
  const hours = 72;
  const fill = (v: number) => Array.from({ length: hours }, () => v);
  return {
    elevation: 2500,
    utc_offset_seconds: 0,
    hourly: {
      time: Array.from({ length: hours }, (_, h) =>
        new Date(NOW + h * 3_600_000).toISOString().slice(0, 16),
      ),
      temperature_2m: fill(-6),
      relative_humidity_2m: fill(82),
      precipitation: fill(0.6),
      wind_speed_10m: fill(18),
      wind_gusts_10m: fill(28),
      wind_direction_10m: fill(295),
      freezing_level_height: fill(1800),
    },
  };
}

/** Upstream stub that never touches the network; flip `up` to simulate an outage. */
function createUpstream() {
  const state = { up: true, calls: 0 };
  const fetchFn: FetcherLike = async (input) => {
    state.calls += 1;
    if (!state.up || !String(input).includes("open-meteo.com")) {
      return new Response("upstream down", { status: 503 });
    }
    return Response.json(openMeteoPayload());
  };
  return { state, fetchFn };
}

function createBucket() {
  const store = new Map<string, string>();
  const bucket = {
    get: async (key: string) => {
      const raw = store.get(key);
      return raw === undefined ? null : { json: async () => JSON.parse(raw) };
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as R2Bucket;
  return { store, env: { FORECAST_BUCKET: bucket } satisfies Env };
}

async function withCacheApi<T>(cache: unknown, run: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: cache } });
  try {
    return await run();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "caches", original);
    } else {
      Reflect.deleteProperty(globalThis, "caches");
    }
  }
}

async function getForecast(app: ReturnType<typeof createApp>, path: string, env: Env = {}) {
  const res = await app.request(path, undefined, env);
  expect(res.status).toBe(200);
  return {
    forecast: ForecastResponseSchema.parse(await res.json()),
    cacheControl: res.headers.get("Cache-Control"),
  };
}

function measuredObservations(): ObservationsResponse {
  const at = new Date().toISOString();
  return {
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    updatedAt: at,
    stations: [
      {
        stationId: "766:UT:SNTL",
        stationName: "Snowbird",
        network: "SNOTEL",
        elevationM: 2938,
        observedAt: at,
        snowDepthCm: 211,
        sweMm: 640,
        snow24hCm: 23,
        snow72hCm: 41,
        tempC: -9,
      },
    ],
  };
}

describe("forecast serving and caching path", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    setSystemTime(NOW);
    warnings = [];
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
  });

  afterEach(() => {
    setSystemTime();
    console.warn = realWarn;
    clearInMemoryCaches();
  });

  it.each([
    ["curated resort", ALTA_FORECAST],
    ["point forecast", "/v1/forecast/point?lat=40.59&lon=-111.64&elevationM=2800"],
  ])("keeps an unexpired real forecast when ?refresh=true hits an outage: %s", async (_, path) => {
    const { state, fetchFn } = createUpstream();
    const { env } = createBucket();
    const app = createApp({ fetchFn });
    const live = await getForecast(app, path, env);
    expect(live.forecast.provenance.cacheStatus).toBe("live");

    state.up = false;
    const separator = path.includes("?") ? "&" : "?";
    const refreshed = await getForecast(app, `${path}${separator}refresh=true`, env);
    expect(state.calls).toBe(2);
    expect(refreshed.forecast).toEqual({
      ...live.forecast,
      provenance: { ...live.forecast.provenance, cacheStatus: "hit" },
    });

    // The failed refresh must not have poisoned the entry for later readers either.
    const later = await getForecast(app, path, env);
    expect(later.forecast.provenance.cacheStatus).toBe("hit");
    expect(later.forecast.bands).toEqual(live.forecast.bands);
    expect(state.calls).toBe(2);
  });

  it("does not let a slow failing miss overwrite a concurrent successful one", async () => {
    let failSlowRequest: () => void = () => {};
    const slowFailure = new Promise<Response>((resolve) => {
      failSlowRequest = () => resolve(new Response("timeout", { status: 504 }));
    });
    const { env, store } = createBucket();
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const slowApp = createApp({
      fetchFn: () => {
        markStarted();
        return slowFailure;
      },
    });
    const slow = getForecast(slowApp, ALTA_FORECAST, env);
    await started;

    const fast = await getForecast(createApp(createUpstream()), ALTA_FORECAST, env);
    expect(fast.forecast.provenance.cacheStatus).toBe("live");
    failSlowRequest();

    expect((await slow).forecast.provenance.cacheStatus).toBe("hit");
    expect(JSON.parse(store.get("forecasts/alta.json")!).data.provenance.cacheStatus).toBe("live");
  });

  it("serves an uncacheable fallback once the cached forecast expires, then recovers", async () => {
    const { state, fetchFn } = createUpstream();
    const { env } = createBucket();
    const app = createApp({ fetchFn });
    await getForecast(app, ALTA_FORECAST, env);

    state.up = false;
    setSystemTime(NOW + FORECAST_TTL_MS);
    const outage = await getForecast(app, ALTA_FORECAST, env);
    expect(outage.forecast.provenance.cacheStatus).toBe("fallback");
    expect(outage.cacheControl).toBe("no-store");

    state.up = true;
    setSystemTime(NOW + FORECAST_TTL_MS + FALLBACK_TTL_MS);
    const recovered = await getForecast(app, ALTA_FORECAST, env);
    expect(recovered.forecast.provenance.cacheStatus).toBe("live");
    expect(recovered.cacheControl).toBe(FORECAST_CACHE_CONTROL);
  });

  it("expires forecasts and observations exactly at their TTL in both R2 and memory", async () => {
    const { forecast } = await getForecast(createApp(createUpstream()), ALTA_FORECAST);
    const observations = measuredObservations();

    for (const env of [{}, createBucket().env] satisfies Env[]) {
      setSystemTime(NOW);
      clearInMemoryCaches();
      await putCachedForecast(env, "alta", forecast);
      await putCachedObservations(env, "alta", observations);

      setSystemTime(NOW + OBSERVATIONS_TTL_MS - 1);
      expect(await getCachedObservations(env, "alta")).toEqual(observations);
      setSystemTime(NOW + OBSERVATIONS_TTL_MS);
      expect(await getCachedObservations(env, "alta")).toBeNull();

      setSystemTime(NOW + FORECAST_TTL_MS - 1);
      expect((await getCachedForecast(env, "alta"))?.provenance.cacheStatus).toBe("hit");
      setSystemTime(NOW + FORECAST_TTL_MS);
      expect(await getCachedForecast(env, "alta")).toBeNull();
    }
  });

  it.each([
    ["truncated JSON", '{"storedAt":'],
    ["JSON null", "null"],
    ["schema-invalid data", JSON.stringify({ storedAt: NOW, data: { resortSlug: "alta" } })],
  ])("treats a corrupt R2 payload as a miss and replaces it: %s", async (_, corrupt) => {
    const { env, store } = createBucket();
    store.set("forecasts/alta.json", corrupt);
    store.set("observations/alta.json", corrupt);
    expect(await getCachedObservations(env, "alta")).toBeNull();

    const { state, fetchFn } = createUpstream();
    const { forecast } = await getForecast(createApp({ fetchFn }), ALTA_FORECAST, env);
    expect(forecast.provenance.cacheStatus).toBe("live");
    expect(state.calls).toBe(1);

    clearInMemoryCaches();
    expect((await getCachedForecast(env, "alta"))?.provenance.cacheStatus).toBe("hit");
  });

  it("rejects an R2 envelope that carries no usable timestamp", async () => {
    const { forecast } = await getForecast(createApp(createUpstream()), ALTA_FORECAST);
    clearInMemoryCaches();
    const { env, store } = createBucket();
    store.set("forecasts/alta.json", JSON.stringify({ storedAt: "yesterday", data: forecast }));
    store.set("observations/alta.json", JSON.stringify({ data: measuredObservations() }));
    expect(await getCachedForecast(env, "alta")).toBeNull();
    expect(await getCachedObservations(env, "alta")).toBeNull();
  });

  it("falls through a corrupt or failing edge cache to memory without a 500", async () => {
    const { state, fetchFn } = createUpstream();
    const app = createApp({ fetchFn });
    await getForecast(app, ALTA_FORECAST);

    const reject = async () => {
      throw new Error("cache unavailable");
    };
    const brokenCaches = [
      { match: async () => new Response("<html>"), put: reject },
      { match: async () => Response.json({ resortSlug: "alta" }), put: reject },
      { match: reject, put: reject },
    ];
    for (const cache of brokenCaches) {
      await withCacheApi(cache, async () => {
        const cached = await getForecast(app, ALTA_FORECAST);
        expect(cached.forecast.provenance.cacheStatus).toBe("hit");
      });
    }
    expect(state.calls).toBe(1);

    await withCacheApi(brokenCaches[2], async () => {
      const refreshed = await getForecast(app, `${ALTA_FORECAST}?refresh=true`);
      expect(refreshed.forecast.provenance.cacheStatus).toBe("live");
    });
    expect(warnings).toContain("[cirque:storage] cache_api.match failed");
    expect(warnings).toContain("[cirque:storage] cache_api.put failed");
  });

  it("keeps unexpired measured observations when ?refresh=true hits an outage", async () => {
    const { fetchFn, state } = createUpstream();
    state.up = false;
    const { env } = createBucket();
    const measured = measuredObservations();
    await putCachedObservations(env, "alta", measured);

    const app = createApp({ fetchFn });
    const res = await app.request(`${ALTA_OBSERVATIONS}?refresh=true`, undefined, env);
    expect(res.status).toBe(200);
    expect(state.calls).toBe(1);
    expect(ObservationsResponseSchema.parse(await res.json())).toEqual(measured);
    expect(res.headers.get("Cache-Control")).toBe(OBSERVATIONS_CACHE_CONTROL);
  });

  it("never caches synthetic observations served after the measured copy expires", async () => {
    const { fetchFn, state } = createUpstream();
    state.up = false;
    const { env, store } = createBucket();
    await putCachedObservations(env, "alta", measuredObservations());
    const stored = store.get("observations/alta.json");

    setSystemTime(NOW + OBSERVATIONS_TTL_MS);
    const app = createApp({ fetchFn });
    for (const expectedCalls of [1, 2]) {
      const res = await app.request(ALTA_OBSERVATIONS, undefined, env);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(state.calls).toBe(expectedCalls);
    }
    expect(store.get("observations/alta.json")).toBe(stored);
  });

  it.each([
    "lat=&lon=-111",
    "lat=%20&lon=-111",
    "lat=NaN&lon=-111",
    "lat=Infinity&lon=-111",
    "lat=-90.01&lon=-111",
    "lat=40&lon=180.01",
    "lat=40&lat=41&lon=-111",
    "lat=40&lon=-111&elevationM=NaN",
    "lat=40&lon=-111&elevationM=9000.1",
    "lat=40&lon=-111&elevationM=-501",
  ])("rejects point query %s before any upstream call", async (query) => {
    const { state, fetchFn } = createUpstream();
    const res = await createApp({ fetchFn }).request(`/v1/forecast/point?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBeNull();
    expect(state.calls).toBe(0);
  });

  it("accepts exact coordinate bounds and treats a blank elevation as the default", async () => {
    const app = createApp(createUpstream());
    for (const query of ["lat=90&lon=-180&elevationM=", "lat=-90&lon=180&elevationM=%20"]) {
      const { forecast } = await getForecast(app, `/v1/forecast/point?${query}`);
      expect(forecast.bands.mid.elevationM).toBe(2400);
    }
  });
});
