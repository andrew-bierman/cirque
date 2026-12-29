import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  CompareResortItemSchema,
  DashboardResponseSchema,
  ForecastResponseSchema,
  ForecastUnavailableResponseSchema,
  type ObservationsResponse,
  ObservationsResponseSchema,
  RESORTS_CATALOG,
  UNAVAILABLE_SLUGS_HEADER,
  getResortBySlug,
} from "@cirque/contracts";
import { z } from "zod";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { MAX_STALE_FORECAST_AGE_MS } from "../src/pipeline/service";
import { FORECAST_CACHE_CONTROL } from "../src/routes/forecast";
import { OBSERVATIONS_CACHE_CONTROL } from "../src/routes/observations";
import {
  FORECAST_FAILURE_TTL_MS,
  FORECAST_TTL_MS,
  clearInMemoryCaches,
  getCachedForecast,
  getCachedObservations,
  putCachedForecast,
  putCachedObservations,
} from "../src/storage/cache";
import { refreshFeaturedResorts } from "../src/scheduled";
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

  it.each([
    ["curated resort", ALTA_FORECAST, FORECAST_CACHE_CONTROL],
    [
      "point forecast",
      "/v1/forecast/point?lat=40.59&lon=-111.64&elevationM=2800",
      "public, max-age=300, s-maxage=1800",
    ],
  ])("serves the last real forecast as stale once it expires, then recovers: %s", async (_, path, liveCacheControl) => {
    const { state, fetchFn } = createUpstream();
    const { env } = createBucket();
    const app = createApp({ fetchFn });
    const live = await getForecast(app, path, env);

    state.up = false;
    setSystemTime(NOW + FORECAST_TTL_MS);
    const outage = await getForecast(app, path, env);
    expect(outage.forecast).toEqual({
      ...live.forecast,
      provenance: { ...live.forecast.provenance, cacheStatus: "stale" },
    });
    expect(outage.cacheControl).toBe("no-store");

    state.up = true;
    setSystemTime(NOW + FORECAST_TTL_MS + FORECAST_FAILURE_TTL_MS);
    const recovered = await getForecast(app, path, env);
    expect(recovered.forecast.provenance.cacheStatus).toBe("live");
    expect(recovered.cacheControl).toBe(liveCacheControl);
  });

  it("finds a point's last real forecast in the edge cache for 12 hours, never the bucket", async () => {
    const { state, fetchFn } = createUpstream();
    const { env, store } = createBucket();
    const app = createApp({ fetchFn });
    const path = "/v1/forecast/point?lat=40.59&lon=-111.64";
    const edge = new Map<string, { body: string; expiresAt: number }>();
    const cache = {
      match: async (url: string) => {
        const hit = edge.get(url);
        return hit && hit.expiresAt > Date.now() ? new Response(hit.body) : undefined;
      },
      put: async (url: string, res: Response) => {
        const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1]);
        edge.set(url, { body: await res.text(), expiresAt: Date.now() + maxAge * 1000 });
      },
    };
    await withCacheApi(cache, async () => {
      await getForecast(app, path, env);
      expect([...store.keys()]).toEqual([]);

      state.up = false;
      setSystemTime(NOW + 12 * 3_600_000 - 1000);
      clearInMemoryCaches();
      const { forecast } = await getForecast(app, path, env);
      expect(forecast.provenance).toMatchObject({
        cacheStatus: "stale",
        generatedAt: new Date(NOW).toISOString(),
      });

      setSystemTime(NOW + 12 * 3_600_000 + 1);
      expect((await app.request(path, undefined, env)).status).toBe(503);
    });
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

  it("falls through a corrupt or failing edge cache without a 500", async () => {
    const { state, fetchFn } = createUpstream();
    const { env } = createBucket();
    const app = createApp({ fetchFn });
    await getForecast(app, ALTA_FORECAST, env);

    const reject = async () => {
      throw new Error("cache unavailable");
    };
    const brokenCaches = [
      { match: async () => new Response("<html>"), put: reject },
      { match: async () => Response.json({ resortSlug: "alta" }), put: reject },
      { match: reject, put: reject },
    ];
    for (const cache of brokenCaches) {
      // Clear L1 memory so each iteration exercises the L2 Cache API failure -> L3 R2 fallthrough.
      clearInMemoryCaches();
      await withCacheApi(cache, async () => {
        const cached = await getForecast(app, ALTA_FORECAST, env);
        expect(cached.forecast.provenance.cacheStatus).toBe("hit");
      });
    }
    expect(state.calls).toBe(1);

    await withCacheApi(brokenCaches[2], async () => {
      const refreshed = await getForecast(app, `${ALTA_FORECAST}?refresh=true`, env);
      expect(refreshed.forecast.provenance.cacheStatus).toBe("live");
    });
    expect(warnings).toContain("[cirque:storage] cache_api.match failed");
    expect(warnings).toContain("[cirque:storage] cache_api.put failed");
  });

  it("never answers a number with null when a model sample is absurd but finite", async () => {
    const { fetchFn } = createUpstream();
    // 1e308 survives JSON, then overflows to Infinity once the physics scales it, and Infinity
    // serializes as null in a field every client decodes as a number
    const absurdWind: FetcherLike = async (input) => {
      const response = await fetchFn(input);
      if (!String(input).includes("open-meteo.com")) return response;
      const payload = (await response.json()) as ReturnType<typeof openMeteoPayload>;
      payload.hourly.wind_speed_10m = payload.hourly.wind_speed_10m.map((v, h) =>
        h === 3 ? 1e308 : v,
      );
      return Response.json(payload);
    };
    const app = createApp({ fetchFn: absurdWind });

    for (const path of [ALTA_FORECAST, "/v1/forecast/point?lat=40.59&lon=-111.64"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      const forecast = ForecastResponseSchema.parse(JSON.parse(await res.text()));
      expect(forecast.provenance.cacheStatus).toBe("live");
      expect(forecast.bands.mid.hourly[3]!.windKph).toBeLessThan(1000);
    }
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

  it("serves saved readings during a station outage without storing them again", async () => {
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
      expect(ObservationsResponseSchema.parse(await res.json())).toEqual(
        JSON.parse(stored!).data,
      );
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
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(state.calls).toBe(0);
  });

  it("accepts exact coordinate bounds and treats a blank elevation as the default", async () => {
    const app = createApp(createUpstream());
    for (const query of ["lat=90&lon=-180&elevationM=", "lat=-90&lon=180&elevationM=%20"]) {
      const { forecast } = await getForecast(app, `/v1/forecast/point?${query}`);
      expect(forecast.bands.mid.elevationM).toBe(2400);
    }
  });

  const OUTAGES: Array<[string, FetcherLike]> = [
    ["HTTP 500", async () => new Response("down", { status: 500 })],
    ["HTTP 429", async () => new Response("{}", { status: 429 })],
    [
      "a timeout",
      async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ],
    ["empty hours", async () => Response.json({ hourly: { time: [] } })],
    ["bad JSON", async () => new Response('{"hourly":{"time":["2026-')],
  ];

  it.each(OUTAGES)(
    "serves a real forecast up to 12 h old as stale, then 503, on %s",
    async (_, fetchFn) => {
      const { env, store } = createBucket();
      const live = await getForecast(createApp(createUpstream()), ALTA_FORECAST, env);
      const stored = store.get("forecasts/alta.json");
      const down = createApp({ fetchFn });

      setSystemTime(NOW + MAX_STALE_FORECAST_AGE_MS);
      const old = await getForecast(down, ALTA_FORECAST, env);
      expect(old.forecast.provenance).toEqual({
        ...live.forecast.provenance,
        cacheStatus: "stale",
      });
      expect(old.cacheControl).toBe("no-store");

      setSystemTime(NOW + MAX_STALE_FORECAST_AGE_MS + 1);
      const tooOld = await down.request(ALTA_FORECAST, undefined, env);
      expect(tooOld.status).toBe(503);
      expect(ForecastUnavailableResponseSchema.parse(await tooOld.json()).error).toBe(
        "forecast_unavailable",
      );
      expect(tooOld.headers.get("Retry-After")).toBe("120");
      expect(tooOld.headers.get("Cache-Control")).toBe("no-store");
      expect(tooOld.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
      expect(store.get("forecasts/alta.json")).toBe(stored);
    },
  );

  it("asks the models once for two requests within 2 minutes of a failure", async () => {
    const { state, fetchFn } = createUpstream();
    state.up = false;
    const app = createApp({ fetchFn });
    for (const path of [ALTA_FORECAST, "/v1/forecast/point?lat=40.59&lon=-111.64"]) {
      state.calls = 0;
      expect((await app.request(path)).status).toBe(503);
      expect((await app.request(path)).status).toBe(503);
      expect(state.calls).toBe(1);
    }
  });

  /** Upstream that fails only for the given resorts. */
  function failingFor(slugs: string[]): FetcherLike {
    const latitudes = new Set(slugs.map((slug) => String(getResortBySlug(slug)!.latitude)));
    return async (input) =>
      latitudes.has(new URL(String(input)).searchParams.get("latitude") ?? "")
        ? new Response("down", { status: 503 })
        : Response.json(openMeteoPayload());
  }

  it("ranks the resorts it has and lists the ones it does not", async () => {
    const down = ["alta", "zermatt", "niseko"];
    const app = createApp({ fetchFn: failingFor(down) });

    const dashboardRes = await app.request("/v1/dashboard?limit=100");
    expect(dashboardRes.status).toBe(200);
    expect(dashboardRes.headers.get("Cache-Control")).toBe("no-store");
    const dashboard = DashboardResponseSchema.parse(await dashboardRes.json());
    expect(dashboard.unavailableSlugs?.toSorted()).toEqual(down.toSorted());
    expect(dashboard.leaders).toHaveLength(RESORTS_CATALOG.length - down.length);
    expect(dashboard.leaders.some((item) => down.includes(item.slug))).toBe(false);

    const compareRes = await app.request("/v1/compare?slugs=alta,snowbird");
    expect(compareRes.status).toBe(200);
    expect(compareRes.headers.get(UNAVAILABLE_SLUGS_HEADER)).toBe("alta");
    expect(compareRes.headers.get("Access-Control-Expose-Headers")).toContain(
      UNAVAILABLE_SLUGS_HEADER,
    );
    const items = z.array(CompareResortItemSchema).parse(await compareRes.json());
    expect(items.map((item) => item.slug)).toEqual(["snowbird"]);
  });

  it("names requested slugs that match no tracked resort instead of dropping them", async () => {
    const app = createApp(createUpstream());

    const compareRes = await app.request("/v1/compare?slugs=alta,not-a-resort");
    expect(compareRes.status).toBe(200);
    expect(compareRes.headers.get(UNAVAILABLE_SLUGS_HEADER)).toBe("not-a-resort");
    // A partial answer must never be cached as if it answered everything that was asked for.
    expect(compareRes.headers.get("Cache-Control")).toBe("no-store");
    const items = z.array(CompareResortItemSchema).parse(await compareRes.json());
    expect(items.map((item) => item.slug)).toEqual(["alta"]);

    const dashboardRes = await app.request("/v1/dashboard?slugs=alta,not-a-resort");
    expect(dashboardRes.status).toBe(200);
    expect(dashboardRes.headers.get("Cache-Control")).toBe("no-store");
    const dashboard = DashboardResponseSchema.parse(await dashboardRes.json());
    expect(dashboard.unavailableSlugs).toEqual(["not-a-resort"]);
    expect(dashboard.leaders.map((item) => item.slug)).toEqual(["alta"]);

    // Known slugs alongside an unknown one are still ranked, and a real outage is still named.
    const mixedRes = await app.request("/v1/compare?slugs=not-a-resort,alta,snowbird");
    expect(mixedRes.headers.get(UNAVAILABLE_SLUGS_HEADER)).toBe("not-a-resort");
    expect(
      z
        .array(CompareResortItemSchema)
        .parse(await mixedRes.json())
        .map((item) => item.slug),
    ).toEqual(["alta", "snowbird"]);

    // A request for nothing but unknown slugs is still a 404 rather than an empty ranking.
    expect((await app.request("/v1/compare?slugs=not-a-resort")).status).toBe(404);
    expect((await app.request("/v1/dashboard?slugs=not-a-resort")).status).toBe(404);
  });

  it("marks a resort ranked on an old forecast and says when it was made", async () => {
    const { env } = createBucket();
    await getForecast(createApp(createUpstream()), ALTA_FORECAST, env);
    setSystemTime(NOW + 5 * 3_600_000);
    const app = createApp({ fetchFn: failingFor(["alta"]) });
    const res = await app.request("/v1/compare?slugs=alta,snowbird", undefined, env);
    const items = z.array(CompareResortItemSchema).parse(await res.json());
    expect(items.map(({ slug, stale, generatedAt }) => ({ slug, stale, generatedAt }))).toEqual([
      { slug: "alta", stale: true, generatedAt: new Date(NOW).toISOString() },
      {
        slug: "snowbird",
        stale: undefined,
        generatedAt: new Date(NOW + 5 * 3_600_000).toISOString(),
      },
    ]);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refreshes stations even when every forecast fails, and reports the failures", async () => {
    const { env, store } = createBucket();
    const reading = (hoursAgo: number, value: number) => ({
      date: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
      value,
    });
    const { refreshed, failed } = await refreshFeaturedResorts(env, {
      fetchFn: async (input) => {
        const url = new URL(String(input));
        if (url.hostname !== "wcc.sc.egov.usda.gov") return new Response("down", { status: 503 });
        const triplets = url.searchParams.get("stationTriplets")!.split(",");
        return Response.json(
          triplets.map((stationTriplet) => ({
            stationTriplet,
            data: [
              { stationElement: { elementCode: "SNWD" }, values: [reading(24, 40), reading(1, 44)] },
            ],
          })),
        );
      },
    });
    expect(refreshed).toEqual([]);
    expect(failed).toContain("alta");
    expect([...store.keys()].some((key) => key.startsWith("forecasts/"))).toBe(false);
    expect(store.has("observations/alta.json")).toBe(true);
  });

  it("keeps saved readings when the station feed answers without any", async () => {
    const { env, store } = createBucket();
    const measured = measuredObservations();
    await putCachedObservations(env, "alta", measured);
    const stored = store.get("observations/alta.json");

    setSystemTime(NOW + OBSERVATIONS_TTL_MS);
    const app = createApp({ fetchFn: async () => Response.json([]) });
    const res = await app.request(ALTA_OBSERVATIONS, undefined, env);
    expect(ObservationsResponseSchema.parse(await res.json())).toEqual(measured);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(store.get("observations/alta.json")).toBe(stored);
  });

  it("ignores station copies from versions that stored typical values as readings", async () => {
    const { fetchFn, state } = createUpstream();
    state.up = false;
    const { env, store } = createBucket();
    store.set(
      "observations/alta.json",
      JSON.stringify({ storedAt: NOW, data: measuredObservations() }),
    );
    const res = await createApp({ fetchFn }).request(ALTA_OBSERVATIONS, undefined, env);
    const observations = ObservationsResponseSchema.parse(await res.json());
    expect(observations.stations).toEqual([]);
    expect(observations.unavailableStations?.map((s) => s.stationName)).toContain("Snowbird");
  });

  it("drops saved readings once they are over 24 hours old and names the station", async () => {
    const { fetchFn, state } = createUpstream();
    state.up = false;
    const { env } = createBucket();
    const measured = measuredObservations();
    await putCachedObservations(env, "alta", measured);
    const app = createApp({ fetchFn });
    const read = async () => {
      const res = await app.request(ALTA_OBSERVATIONS, undefined, env);
      return ObservationsResponseSchema.parse(await res.json());
    };

    setSystemTime(NOW + 24 * 3_600_000);
    expect(await read()).toEqual(measured);

    setSystemTime(NOW + 24 * 3_600_000 + 1);
    const expired = await read();
    expect(expired.stations).toEqual([]);
    expect(expired.unavailableStations?.map((s) => s.stationName)).toContain("Snowbird");
  });
});
