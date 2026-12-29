import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type AlertsResponse,
  ForecastResponseSchema,
  type ObservationsResponse,
  getResortBySlug,
} from "@cirque/contracts";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  DEFAULT_CIRQUE_EDGE_MODEL,
} from "@cirque/weather-core";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { DASHBOARD_CACHE_CONTROL } from "../src/routes/dashboard";
import { EDGE_SW_CACHE_CONTROL } from "../src/routes/http-cache";
import { buildPointForecastCacheKey } from "../src/routes/point-forecast";
import { createScopedTtlCache, runWithRequestRuntime } from "../src/routes/runtime";
import {
  CALTRANS_CHAIN_FEED,
  NWS_DONNER_ALERTS_FEED,
} from "../src/services/travel-caltrans";
import type { TravelResult } from "../src/services/travel-status";
import {
  NWS_UTZ111_ALERTS_FEED,
  UDOT_EVENTS_FEED,
  UDOT_RTR_FEED,
} from "../src/services/travel-udot";
import {
  MAX_MEMORY_CACHE_ENTRIES,
  MAX_MEMORY_FORECAST_ENTRIES,
  clearInMemoryCaches,
  getCachedAlerts,
  getCachedForecast,
  getCachedObservations,
  putCachedAlerts,
  putCachedForecast,
  putCachedObservations,
} from "../src/storage/cache";
import type { Env } from "../src/types";

function buildMockOpenMeteoPayload() {
  const baseTime = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const totalHours = 72;
  const time = Array.from({ length: totalHours }, (_, h) =>
    new Date(baseTime + h * 3_600_000).toISOString().slice(0, 16),
  );
  const fill = (v: number) => Array.from({ length: totalHours }, () => v);
  return {
    elevation: 2500,
    utc_offset_seconds: 0,
    hourly: {
      time,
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

function createMockD1(): { db: D1Database; sqlite: Database } {
  const sqlite = new Database(":memory:");
  const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const ledgerSql = readFileSync(
    new URL("../migrations/0002_verification_ledger.sql", import.meta.url),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(ledgerSql);

  const db = {
    prepare: (sql: string) => {
      const bindArgs = (args: unknown[]) => {
        const bindings = args as SQLQueryBindings[];
        return {
          raw: async () => sqlite.query(sql).values(...bindings),
          all: async () => ({ results: sqlite.query(sql).all(...bindings) }),
          first: async (col?: string) => {
            const row = sqlite.query(sql).get(...bindings) as Record<string, unknown> | null;
            if (!row) return null;
            return col ? (row[col] ?? null) : row;
          },
          run: async () => {
            const result = sqlite.query(sql).run(...bindings);
            return { success: true, meta: { changes: result.changes } };
          },
        };
      };
      return {
        bind: (...args: unknown[]) => bindArgs(args),
        ...bindArgs([]),
      };
    },
  } as unknown as D1Database;

  return { db, sqlite };
}

function buildFreshCaltransPayload(nowMs: number) {
  const ptNow = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Los_Angeles",
    dateStyle: "short",
    timeStyle: "medium",
    hourCycle: "h23",
  })
    .format(new Date(nowMs - 30_000))
    .replace(/[,\u00a0]/g, " ")
    .replace(/ +/g, " ");
  const [recordDate, recordTime] = ptNow.split(" ");
  return {
    data: [
      {
        cc: {
          index: "3-PLA-80-69.22-E-190",
          location: { district: "3", route: "I-80", direction: "East", milepost: "170.57" },
          inService: "true",
          recordTimestamp: { recordDate, recordTime },
          statusData: {
            status: "R-2",
            statusTimestamp: { statusDate: recordDate, statusTime: recordTime },
          },
        },
      },
    ],
  };
}

function buildFreshUdotPayloads(nowMs: number) {
  const recordedMs = nowMs - 60_000;
  return {
    rtr: {
      features: [
        {
          attributes: {
            OBJECTID_1: 1,
            Route_Name: "SR-210 Canyon Mouth to Alta",
            CANYON: "Little Cottonwood Canyon",
            DIRECTION: "Up",
            Current_Travel_Time__min_: 22,
            Free_Flow_Travel_Time__min_: 15,
            LATEST_LOCAL_DATETIME: recordedMs,
          },
        },
      ],
    },
    events: { features: [] },
    nws: { features: [], updated: new Date(recordedMs).toISOString() },
  };
}

describe("@cirque/api hardening (#406)", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("isolates /v1/forecast/point cache by elevation bucket & injective timezone, rejects invalid timezones, and never leaks caller names or expands $&", async () => {
    let omCalls = 0;
    const fetchFn: FetcherLike = async () => {
      omCalls += 1;
      return new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const app = createApp({ fetchFn });

    // Invalid IANA timezone returns 400
    const badTzRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&timezone=Mars/Olympus",
    );
    expect(badTzRes.status).toBe(400);

    // Cache keys are injective in timezone and ignore caller name
    const kDenver = buildPointForecastCacheKey({
      lat: 40.592,
      lon: -111.644,
      elevationM: 1200,
      timezone: "America/Denver",
      name: "Caller A",
    });
    const kDenverOtherName = buildPointForecastCacheKey({
      lat: 40.592,
      lon: -111.644,
      elevationM: 1210,
      timezone: "America/Denver",
      name: "Caller B",
    });
    const kUtc = buildPointForecastCacheKey({
      lat: 40.592,
      lon: -111.644,
      elevationM: 1200,
      timezone: "UTC",
    });
    expect(kDenver).toBe(kDenverOtherName);
    expect(kDenver).not.toBe(kUtc);
    expect(kDenver).toContain(encodeURIComponent("America/Denver"));

    // Caller 1: valley (1200m) in cell 40.60, -111.64
    const valleyRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=1200&timezone=America/Denver&name=Secret%20Valley",
    );
    expect(valleyRes.status).toBe(200);
    const valley = ForecastResponseSchema.parse(await valleyRes.json());
    expect(valley.resortSlug).toBe("point-40.60--111.64");
    expect(valley.resortName).toBe("Secret Valley");
    expect(valley.bands.mid.elevationM).toBe(1200);
    expect(valley.briefing.headline).toContain("Secret Valley Mid");
    expect(omCalls).toBe(1);

    // Raw cached entry stores canonical name, NEVER caller-supplied "Secret Valley"
    const rawCached = await getCachedForecast({}, kDenver, { readFromR2: false });
    expect(rawCached?.resortName).toBe("Custom Peak");
    expect(rawCached?.briefing.headline).not.toContain("Secret Valley");

    // Caller 2: summit (3300m) in the EXACT same 0.02° cell must NOT hit valley cache
    const summitRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=3300&timezone=America/Denver&name=Summit%20Peak",
    );
    expect(summitRes.status).toBe(200);
    const summit = ForecastResponseSchema.parse(await summitRes.json());
    expect(summit.resortSlug).toBe("point-40.60--111.64");
    expect(summit.bands.mid.elevationM).toBe(3300);
    expect(summit.bands.mid.currentTempC).toBeLessThan(valley.bands.mid.currentTempC);
    expect(omCalls).toBe(2);

    // Caller 3: different timezone at same cell & elevation must NOT hit cache
    const utcRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=1200&timezone=UTC&name=UTC%20Valley",
    );
    expect(utcRes.status).toBe(200);
    const utcForecast = ForecastResponseSchema.parse(await utcRes.json());
    expect(utcForecast.timezone).toBe("UTC");
    expect(omCalls).toBe(3);

    // Caller 4: special ECMAScript replacement pattern name="$&" hits cache and must NOT expand "$&" or leak prior caller name
    const dollarRes = await app.request(
      `/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=1210&timezone=America/Denver&name=${encodeURIComponent("$&")}`,
    );
    expect(dollarRes.status).toBe(200);
    const dollar = ForecastResponseSchema.parse(await dollarRes.json());
    expect(dollar.provenance.cacheStatus).toBe("hit");
    expect(dollar.resortName).toBe("$&");
    expect(dollar.briefing.headline).toContain("$& Mid");
    expect(dollar.briefing.headline).not.toContain("Custom Peak");
    expect(dollar.briefing.headline).not.toContain("Secret Valley");
    expect(omCalls).toBe(3);

    // Caller 5: another caller hits same cache and receives its own clean name
    const hitRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=1210&timezone=America/Denver&name=Public%20Trailhead",
    );
    expect(hitRes.status).toBe(200);
    const hit = ForecastResponseSchema.parse(await hitRes.json());
    expect(hit.provenance.cacheStatus).toBe("hit");
    expect(hit.resortName).toBe("Public Trailhead");
    expect(hit.briefing.headline).toContain("Public Trailhead Mid");
    expect(hit.briefing.headline).not.toContain("Secret Valley");
    expect(hit.briefing.headline).not.toContain("$&");
    expect(omCalls).toBe(3);
  });

  it("maintains monotonic base <= mid <= summit elevations for negative and low point elevations", async () => {
    const fetchFn: FetcherLike = async () =>
      new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const app = createApp({ fetchFn });

    for (const elev of [-500, -100, 0, 200]) {
      const res = await app.request(
        `/v1/forecast/point?lat=36.24&lon=-116.82&elevationM=${elev}&name=Low%20Point`,
      );
      expect(res.status).toBe(200);
      const forecast = ForecastResponseSchema.parse(await res.json());
      expect(forecast.bands.base.elevationM).toBeLessThanOrEqual(forecast.bands.mid.elevationM);
      expect(forecast.bands.mid.elevationM).toBeLessThanOrEqual(forecast.bands.summit.elevationM);
    }
  });

  it("skips D1 forecast_runs and R2 forecast writes for synthetic point-* forecasts while keeping them for curated resorts", async () => {
    const { db, sqlite } = createMockD1();
    const r2Puts: string[] = [];
    const r2Store = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const val = r2Store.get(key);
        return val ? { json: async () => JSON.parse(val) } : null;
      },
      async put(key: string, value: string) {
        r2Puts.push(key);
        r2Store.set(key, value);
      },
    } as unknown as R2Bucket;

    const env: Env = { DB: db, FORECAST_BUCKET: bucket };
    const fetchFn: FetcherLike = async () =>
      new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const app = createApp({ fetchFn });

    const pointRes = await app.request(
      "/v1/forecast/point?lat=40.592&lon=-111.644&elevationM=2800&name=Backcountry%20Bowl",
      undefined,
      env,
    );
    expect(pointRes.status).toBe(200);
    const pointRows = sqlite.query("SELECT COUNT(*) as c FROM forecast_runs").get() as {
      c: number;
    };
    expect(pointRows.c).toBe(0);
    expect(r2Puts.filter((k) => k.startsWith("forecasts/"))).toEqual([]);

    // Curated resort still writes to D1 and R2
    const altaRes = await app.request("/v1/resorts/alta/forecast", undefined, env);
    expect(altaRes.status).toBe(200);
    const altaRows = sqlite.query("SELECT COUNT(*) as c FROM forecast_runs").get() as {
      c: number;
    };
    expect(altaRows.c).toBe(1);
    expect(r2Puts).toContain("forecasts/alta.json");
  });

  it("bounds in-memory forecast cache at 64 entries and observations/alerts caches at 256 entries", async () => {
    const alta = getResortBySlug("alta")!;
    const fallbackSample = buildFallbackForecast(alta, {}, new Date("2026-12-14T00:00:00Z"));
    const sampleForecast = {
      ...fallbackSample,
      provenance: {
        ...fallbackSample.provenance,
        cacheStatus: "live" as const,
      },
    };
    const sampleObs: ObservationsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: "2026-12-14T00:00:00.000Z",
      stations: [],
    };
    const sampleAlerts: AlertsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: "2026-12-14T00:00:00.000Z",
      alerts: [],
    };

    expect(MAX_MEMORY_FORECAST_ENTRIES).toBe(64);
    expect(MAX_MEMORY_CACHE_ENTRIES).toBe(256);

    const forecastTotal = MAX_MEMORY_FORECAST_ENTRIES + 5;
    for (let i = 0; i < forecastTotal; i++) {
      await putCachedForecast({}, `slug-${i}`, sampleForecast);
    }
    for (let i = 0; i < 5; i++) {
      expect(await getCachedForecast({}, `slug-${i}`)).toBeNull();
    }
    expect(await getCachedForecast({}, `slug-${forecastTotal - 1}`)).not.toBeNull();

    const resourceTotal = MAX_MEMORY_CACHE_ENTRIES + 5;
    for (let i = 0; i < resourceTotal; i++) {
      await putCachedObservations({}, `obs-${i}`, sampleObs);
      await putCachedAlerts({}, `alert-${i}`, sampleAlerts);
    }
    for (let i = 0; i < 5; i++) {
      expect(await getCachedObservations({}, `obs-${i}`)).toBeNull();
      expect(await getCachedAlerts({}, `alert-${i}`)).toBeNull();
    }
    expect(await getCachedObservations({}, `obs-${resourceTotal - 1}`)).not.toBeNull();
    expect(await getCachedAlerts({}, `alert-${resourceTotal - 1}`)).not.toBeNull();
  });

  it("emits Cache-Control: no-store on /v1/compare and /v1/dashboard when any resort falls back", async () => {
    // Partial outage: alta succeeds, chamonix fails Open-Meteo (returns fallback)
    const partialFetch: FetcherLike = async (input) => {
      const url = String(input);
      if (url.includes("latitude=45.92")) {
        return new Response("Upstream error", { status: 503 });
      }
      return new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const appPartial = createApp({ fetchFn: partialFetch });

    const compareFallbackRes = await appPartial.request("/v1/compare?slugs=alta,chamonix");
    expect(compareFallbackRes.status).toBe(200);
    expect(compareFallbackRes.headers.get("Cache-Control")).toBe("no-store");

    const dashFallbackRes = await appPartial.request("/v1/dashboard?slugs=alta,chamonix");
    expect(dashFallbackRes.status).toBe(200);
    expect(dashFallbackRes.headers.get("Cache-Control")).toBe("no-store");

    // When all requested resorts are live/cached, normal Cache-Control headers are emitted
    clearInMemoryCaches();
    const okFetch: FetcherLike = async () =>
      new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const appOk = createApp({ fetchFn: okFetch });

    const compareOkRes = await appOk.request("/v1/compare?slugs=alta,chamonix");
    expect(compareOkRes.status).toBe(200);
    expect(compareOkRes.headers.get("Cache-Control")).toBe(EDGE_SW_CACHE_CONTROL);

    const dashOkRes = await appOk.request("/v1/dashboard?slugs=alta,chamonix");
    expect(dashOkRes.status).toBe(200);
    expect(dashOkRes.headers.get("Cache-Control")).toBe(DASHBOARD_CACHE_CONTROL);
  });

  it("hoists per-region R2 model loads, overlaps them with Open-Meteo fetch, and forwards waitUntil on bulk requests", async () => {
    const modelReads: string[] = [];
    const r2Store = new Map<string, string>([
      [CIRQUE_CONUS_MODEL_R2_KEY, JSON.stringify(DEFAULT_CIRQUE_EDGE_MODEL)],
      [CIRQUE_CONUS_MH_MODEL_R2_KEY, JSON.stringify(DEFAULT_CIRQUE_EDGE_MODEL)],
      [CIRQUE_GLOBAL_MODEL_R2_KEY, JSON.stringify(DEFAULT_CIRQUE_EDGE_MODEL)],
    ]);

    let releaseModelReads!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      releaseModelReads = resolve;
    });
    let modelsReleased = false;
    let openMeteoStartedBeforeModelGate = false;

    const bucket = {
      async get(key: string) {
        if (key.startsWith("models/")) {
          modelReads.push(key);
          await modelGate;
        }
        const val = r2Store.get(key);
        return val ? { json: async () => JSON.parse(val) } : null;
      },
      async put(key: string, value: string) {
        r2Store.set(key, value);
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: bucket };
    const fetchFn: FetcherLike = async () => {
      if (!modelsReleased) {
        openMeteoStartedBeforeModelGate = true;
        modelsReleased = true;
        releaseModelReads();
      }
      return new Response(JSON.stringify(buildMockOpenMeteoPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const app = createApp({ fetchFn });

    const waitUntilPromises: Array<Promise<unknown>> = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
    };

    // 4 US resorts + 2 EU resorts (FR + CH): US loads once (2 keys), Global loads once (1 key)
    const res = await app.fetch(
      new Request("http://localhost/v1/compare?slugs=alta,snowbird,brighton,solitude,chamonix,zermatt"),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    await Promise.all(waitUntilPromises);

    expect(openMeteoStartedBeforeModelGate).toBe(true);
    expect(waitUntilPromises.length).toBe(6);
    expect(modelReads.filter((k) => k === CIRQUE_CONUS_MODEL_R2_KEY)).toHaveLength(1);
    expect(modelReads.filter((k) => k === CIRQUE_CONUS_MH_MODEL_R2_KEY)).toHaveLength(1);
    expect(modelReads.filter((k) => k === CIRQUE_GLOBAL_MODEL_R2_KEY)).toHaveLength(1);

    // Subsequent cache hit should perform 0 model R2 reads
    const readsAfterWarm = modelReads.length;
    const hitRes = await app.fetch(
      new Request("http://localhost/v1/compare?slugs=alta,snowbird,chamonix"),
      env,
      ctx,
    );
    expect(hitRes.status).toBe(200);
    expect(modelReads.length).toBe(readsAfterWarm);
  });

  it("returns 400 JSON instead of 500 for Elysia VALIDATION errors", async () => {
    const app = createApp();
    // Repeated query param becomes string[] which fails t.Optional(t.String()) validation
    const res = await app.request("/v1/resorts?region=Wasatch&region=Alps");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; path: string };
    expect(body.error).toBe("Invalid request parameters");
    expect(body.path).toBe("/v1/resorts");
  });

  it("isolates concurrent Caltrans HTTP requests and protects fresh cache from out-of-order timeout null", async () => {
    const nowMs = Date.now();
    const freshPayload = buildFreshCaltransPayload(nowMs);
    const deferredFetches: Array<(res: Response) => void> = [];

    const fetchFn: FetcherLike = (input) => {
      const url = String(input);
      if (url === NWS_DONNER_ALERTS_FEED) {
        return Promise.resolve(
          Response.json({ updated: new Date(nowMs).toISOString(), features: [] }),
        );
      }
      expect(url).toBe(CALTRANS_CHAIN_FEED);
      return new Promise<Response>((resolve) => {
        deferredFetches.push(resolve);
      });
    };

    const stored = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const val = stored.get(key);
        if (!val) return null;
        return {
          size: new TextEncoder().encode(val).byteLength,
          json: async () => JSON.parse(val),
        };
      },
      async put(key: string, value: string) {
        stored.set(key, value);
      },
    } as unknown as R2Bucket;

    const app = createApp({ fetchFn });
    const env: Env = { ENVIRONMENT: "production", FORECAST_BUCKET: bucket };

    // Fire two concurrent HTTP requests; each gets its own Worker request scope -> two independent fetches
    const p1 = app.request("/v1/travel/corridors/donner-pass-i80", undefined, env);
    const p2 = app.request("/v1/travel/corridors/donner-pass-i80", undefined, env);

    // Wait a tick for both R2 gets to complete and initiate upstream fetches
    await Bun.sleep(10);
    expect(deferredFetches).toHaveLength(2);

    // Out-of-order: Request 2 succeeds first with fresh R-2 checkpoint; Request 1 times out / 503 later
    deferredFetches[1]!(Response.json(freshPayload));
    const res2 = (await (await p2).json()) as TravelResult;
    expect(res2.traction.status).toBe("required");

    deferredFetches[0]!(new Response("upstream timeout", { status: 503 }));
    const res1 = (await (await p1).json()) as TravelResult;
    expect(res1.traction.status).toBe("unknown");

    // Request 3 hits settled non-empty cache even with empty R2 (proving late timeout-null did NOT poison settled cache)
    stored.clear();
    const res3 = (await (
      await app.request("/v1/travel/corridors/donner-pass-i80", undefined, env)
    ).json()) as TravelResult;
    expect(res3.traction.status).toBe("required");
    expect(deferredFetches).toHaveLength(2);
  });

  it("isolates concurrent UDOT HTTP requests and protects fresh cache from out-of-order all-null failure", async () => {
    const nowMs = Date.now();
    const fresh = buildFreshUdotPayloads(nowMs);
    const rtrDeferred: Array<(res: Response) => void> = [];
    const eventsDeferred: Array<(res: Response) => void> = [];
    const nwsDeferred: Array<(res: Response) => void> = [];

    const fetchFn: FetcherLike = (input) => {
      const url = String(input);
      if (url === UDOT_RTR_FEED) {
        return new Promise<Response>((resolve) => rtrDeferred.push(resolve));
      }
      if (url === UDOT_EVENTS_FEED) {
        return new Promise<Response>((resolve) => eventsDeferred.push(resolve));
      }
      if (url === NWS_UTZ111_ALERTS_FEED) {
        return new Promise<Response>((resolve) => nwsDeferred.push(resolve));
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const stored = new Map<string, string>();
    const bucket = {
      async get(key: string) {
        const val = stored.get(key);
        if (!val) return null;
        return {
          size: new TextEncoder().encode(val).byteLength,
          json: async () => JSON.parse(val),
        };
      },
      async put(key: string, value: string) {
        stored.set(key, value);
      },
    } as unknown as R2Bucket;

    const app = createApp({ fetchFn });
    const env: Env = { ENVIRONMENT: "production", FORECAST_BUCKET: bucket };

    const p1 = app.request("/v1/travel/corridors/little-cottonwood-canyon", undefined, env);
    const p2 = app.request("/v1/travel/corridors/little-cottonwood-canyon", undefined, env);

    await Bun.sleep(10);
    // Two distinct Worker requests launch two independent refresh sets (no shared in-flight promise)
    expect(rtrDeferred).toHaveLength(2);
    expect(eventsDeferred).toHaveLength(2);
    expect(nwsDeferred).toHaveLength(2);

    // Request 2 resolves first with fresh UDOT data
    rtrDeferred[1]!(Response.json(fresh.rtr));
    eventsDeferred[1]!(Response.json(fresh.events));
    nwsDeferred[1]!(Response.json(fresh.nws));
    const res2 = (await (await p2).json()) as TravelResult;
    expect(res2.road.status).toBe("reported");

    // Request 1 resolves later with all 503s (all-null)
    rtrDeferred[0]!(new Response("timeout", { status: 503 }));
    eventsDeferred[0]!(new Response("timeout", { status: 503 }));
    nwsDeferred[0]!(new Response("timeout", { status: 503 }));
    const res1 = (await (await p1).json()) as TravelResult;
    expect(res1.road.status).toBe("unknown");

    // Request 3 still reuses settled non-empty refresh without extra upstream fetches even if R2 is cleared
    stored.clear();
    const res3 = (await (
      await app.request("/v1/travel/corridors/little-cottonwood-canyon", undefined, env)
    ).json()) as TravelResult;
    expect(res3.road.status).toBe("reported");
    expect(rtrDeferred).toHaveLength(2);
  });

  it("retries cleanly after a rejected load in createScopedTtlCache and preserves monotonic settlement", async () => {
    const readCache = createScopedTtlCache<string | null>(60_000);
    let attempts = 0;

    // Rejected load clears in-flight state and does not poison settled cache
    await expect(
      runWithRequestRuntime({ env: {} }, () =>
        readCache(1000, async () => {
          attempts += 1;
          throw new Error("transient network error");
        }),
      ),
    ).rejects.toThrow("transient network error");
    expect(attempts).toBe(1);

    // Next request retries cleanly and populates settled cache
    const ok = await runWithRequestRuntime({ env: {} }, () =>
      readCache(1000, async () => {
        attempts += 1;
        return "fresh-value";
      }),
    );
    expect(ok).toBe("fresh-value");
    expect(attempts).toBe(2);

    // Cached value is reused within TTL without extra loads
    const hit = await runWithRequestRuntime({ env: {} }, () =>
      readCache(2000, async () => {
        attempts += 1;
        return "should-not-run";
      }),
    );
    expect(hit).toBe("fresh-value");
    expect(attempts).toBe(2);
  });
});
