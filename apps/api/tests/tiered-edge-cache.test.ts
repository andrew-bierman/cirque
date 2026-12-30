import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  ForecastResponseSchema,
  type ForecastResponse,
  type ObservationsResponse,
  RESORTS_CATALOG,
} from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import {
  MAX_CONCURRENT_CACHE_READS,
  MAX_CONCURRENT_RESORT_FETCHES,
  fetchCompareForecasts,
} from "../src/routes/compare";
import { markImmutableJsonPayload, respondWithConditionalJson } from "../src/routes/http-cache";
import {
  CACHE_API_REVALIDATE_TTL_MS,
  FORECAST_TTL_MS,
  MEMORY_L1_TTL_MS,
  clearInMemoryCaches,
  getCachedForecast,
  getCachedObservations,
  putCachedForecast,
  putCachedObservations,
} from "../src/storage/cache";
import type { Env } from "../src/types";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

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
      temperature_2m: fill(-5),
      relative_humidity_2m: fill(80),
      precipitation: fill(0.5),
      wind_speed_10m: fill(15),
      wind_gusts_10m: fill(25),
      wind_direction_10m: fill(290),
      freezing_level_height: fill(1900),
    },
  };
}

function createMockUpstream(delayMs = 0) {
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchFn: FetcherLike = async () => {
    calls += 1;
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    if (delayMs > 0) await Bun.sleep(delayMs);
    try {
      return Response.json(openMeteoPayload());
    } finally {
      inFlight -= 1;
    }
  };
  return {
    fetchFn,
    get calls() {
      return calls;
    },
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

function createTrackedBucket(options?: { delayMs?: number; failReads?: boolean }) {
  const store = new Map<string, string>();
  let gets = 0;
  let puts = 0;
  let inFlightGets = 0;
  let maxInFlightGets = 0;
  let failReads = options?.failReads ?? false;

  const bucket = {
    get: async (key: string) => {
      gets += 1;
      inFlightGets += 1;
      if (inFlightGets > maxInFlightGets) maxInFlightGets = inFlightGets;
      if (options?.delayMs) await Bun.sleep(options.delayMs);
      try {
        if (failReads) throw new Error("R2 transient error");
        const raw = store.get(key);
        return raw === undefined ? null : { json: async () => JSON.parse(raw) };
      } finally {
        inFlightGets -= 1;
      }
    },
    put: async (key: string, value: string) => {
      puts += 1;
      store.set(key, value);
    },
  } as unknown as R2Bucket;

  return {
    store,
    env: { FORECAST_BUCKET: bucket } satisfies Env,
    get gets() {
      return gets;
    },
    get puts() {
      return puts;
    },
    get maxInFlightGets() {
      return maxInFlightGets;
    },
    setFailReads(next: boolean) {
      failReads = next;
    },
  };
}

function createTrackedCacheApi() {
  const edge = new Map<string, { body: string; headers: Headers; expiresAt: number }>();
  let matches = 0;
  let puts = 0;

  const cache = {
    match: async (url: string) => {
      matches += 1;
      const entry = edge.get(url);
      if (!entry || entry.expiresAt <= Date.now()) return undefined;
      return new Response(entry.body, { headers: new Headers(entry.headers) });
    },
    put: async (url: string, res: Response) => {
      puts += 1;
      const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1]);
      const body = await res.text();
      edge.set(url, {
        body,
        headers: new Headers(res.headers),
        expiresAt: Date.now() + (Number.isFinite(maxAge) ? maxAge * 1000 : 0),
      });
    },
  };

  return {
    cache,
    edge,
    get matches() {
      return matches;
    },
    get puts() {
      return puts;
    },
  };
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

async function sampleForecast(slug = "alta"): Promise<ForecastResponse> {
  const app = createApp({ fetchFn: createMockUpstream().fetchFn });
  const res = await app.request(`/v1/resorts/${slug}/forecast`);
  expect(res.status).toBe(200);
  return ForecastResponseSchema.parse(await res.json());
}

describe("tiered L1/L2/L3 edge cache and parallel fan-out", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    setSystemTime(NOW);
  });

  afterEach(() => {
    setSystemTime();
    clearInMemoryCaches();
  });

  it("serves warm L1 memory hits without touching L2 Cache API or L3 R2, then promotes L3->L2->L1 on cold isolate", async () => {
    const forecast = await sampleForecast("alta");
    clearInMemoryCaches();

    const bucket = createTrackedBucket();
    const edgeCache = createTrackedCacheApi();

    await withCacheApi(edgeCache.cache, async () => {
      await putCachedForecast(bucket.env, "alta", forecast);
      expect(bucket.puts).toBe(1);
      expect(edgeCache.puts).toBe(1);

      // Hot L1 hit: zero Cache API or R2 reads within MEMORY_L1_TTL_MS
      const l1Hit = await getCachedForecast(bucket.env, "alta");
      expect(l1Hit?.provenance.cacheStatus).toBe("hit");
      expect(edgeCache.matches).toBe(0);
      expect(bucket.gets).toBe(0);

      // After MEMORY_L1_TTL_MS, isolate revalidates against L2 Cache API (still 0 R2 reads)
      setSystemTime(NOW + MEMORY_L1_TTL_MS + 1);
      const l2Hit = await getCachedForecast(bucket.env, "alta");
      expect(l2Hit?.provenance.cacheStatus).toBe("hit");
      expect(edgeCache.matches).toBe(1);
      expect(bucket.gets).toBe(0);

      // Cold isolate + expired Cache API reads L3 R2 once and promotes via waitUntil
      clearInMemoryCaches();
      setSystemTime(NOW + CACHE_API_REVALIDATE_TTL_MS + 1);
      const pendingPromotions: Promise<unknown>[] = [];
      const l3Hit = await getCachedForecast(bucket.env, "alta", {
        waitUntil: (p) => {
          pendingPromotions.push(p);
        },
      });
      expect(l3Hit?.provenance.cacheStatus).toBe("hit");
      expect(bucket.gets).toBe(1);
      await Promise.all(pendingPromotions);
      expect(edgeCache.puts).toBe(2);

      // Subsequent read hits newly promoted L1 without touching R2 again
      const postPromoteHit = await getCachedForecast(bucket.env, "alta");
      expect(postPromoteHit?.provenance.cacheStatus).toBe("hit");
      expect(bucket.gets).toBe(1);
    });
  });

  it("picks up cross-isolate R2 updates after L1 TTL and falls back to unexpired L1 on R2 outage", async () => {
    const original = await sampleForecast("alta");
    clearInMemoryCaches();

    const bucket = createTrackedBucket();
    await putCachedForecast(bucket.env, "alta", original);

    // Simulate another isolate refreshing R2 with a newer forecast
    const updatedAt = new Date(NOW + MEMORY_L1_TTL_MS).toISOString();
    const refreshed: ForecastResponse = {
      ...original,
      provenance: { ...original.provenance, generatedAt: updatedAt, cacheStatus: "live" },
    };
    bucket.store.set(
      "forecasts/alta.json",
      JSON.stringify({
        storedAt: NOW + MEMORY_L1_TTL_MS,
        ttlMs: FORECAST_TTL_MS,
        expiresAt: NOW + MEMORY_L1_TTL_MS + FORECAST_TTL_MS,
        data: refreshed,
      }),
    );

    // Past L1 window, isolate revalidates against R2 and sees the newer forecast
    setSystemTime(NOW + MEMORY_L1_TTL_MS + 1);
    const revalidated = await getCachedForecast(bucket.env, "alta");
    expect(revalidated?.provenance.generatedAt).toBe(updatedAt);
    expect(bucket.gets).toBe(1);

    // Past next L1 window, if R2 fails, still-unexpired L1 entry serves cleanly instead of missing
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      bucket.setFailReads(true);
      setSystemTime(NOW + 2 * MEMORY_L1_TTL_MS + 2);
      const resilient = await getCachedForecast(bucket.env, "alta");
      expect(resilient?.provenance.generatedAt).toBe(updatedAt);
      expect(resilient?.provenance.cacheStatus).toBe("hit");
    } finally {
      console.warn = origWarn;
    }
  });

  it("promotes observations from L3 R2 into L1/L2 and serves warm hits without re-reading R2", async () => {
    const bucket = createTrackedBucket();
    const obs: ObservationsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: new Date(NOW).toISOString(),
      stations: [],
    };
    await putCachedObservations(bucket.env, "alta", obs);
    clearInMemoryCaches();

    const first = await getCachedObservations(bucket.env, "alta");
    expect(first).toEqual(obs);
    expect(bucket.gets).toBe(1);

    const second = await getCachedObservations(bucket.env, "alta");
    expect(second).toEqual(obs);
    expect(bucket.gets).toBe(1);
  });

  it("fans out cached resort reads in parallel beyond MAX_CONCURRENT_RESORT_FETCHES while bounding upstream misses", async () => {
    const resorts = RESORTS_CATALOG.slice(0, 12);
    const seedUpstream = createMockUpstream();
    const bucket = createTrackedBucket({ delayMs: 8 });

    // Pre-seed 8 resorts in R2, leave 4 as true cache misses
    for (const resort of resorts.slice(0, 8)) {
      const f = await sampleForecast(resort.slug);
      await putCachedForecast(bucket.env, resort.slug, f);
    }
    clearInMemoryCaches();

    const missUpstream = createMockUpstream(8);
    const result = await fetchCompareForecasts(resorts, bucket.env, {
      fetchFn: missUpstream.fetchFn,
    });

    expect(result.items.map((i) => i.slug)).toEqual(resorts.map((r) => r.slug));
    expect(result.unavailableSlugs).toEqual([]);
    // Phase 1 fanned out R2 reads well above the Open-Meteo cap of 3
    expect(bucket.maxInFlightGets).toBeGreaterThan(MAX_CONCURRENT_RESORT_FETCHES);
    expect(bucket.maxInFlightGets).toBeLessThanOrEqual(MAX_CONCURRENT_CACHE_READS);
    // Phase 2 strictly bounded upstream Open-Meteo fetches to <= MAX_CONCURRENT_RESORT_FETCHES
    expect(missUpstream.calls).toBe(4);
    expect(missUpstream.maxInFlight).toBeLessThanOrEqual(MAX_CONCURRENT_RESORT_FETCHES);
    expect(seedUpstream.calls).toBe(0);
  });

  it("preserves single-pass JSON serialization headers, ETag, 304, CORS, and Server-Timing", async () => {
    const app = createApp({ fetchFn: createMockUpstream().fetchFn });
    const first = await app.request("/v1/compare?slugs=alta,unknown-resort");
    expect(first.status).toBe(200);
    expect(first.headers.get("Content-Type")).toContain("application/json");
    expect(first.headers.get("ETag")).toBeTruthy();
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(first.headers.get("X-Cirque-Unavailable-Slugs")).toBe("unknown-resort");
    expect(first.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(first.headers.get("Server-Timing")).toBeTruthy();

    const etag = first.headers.get("ETag")!;
    const second = await app.request("/v1/compare?slugs=alta,unknown-resort", {
      headers: { "If-None-Match": etag },
    });
    expect(second.status).toBe(304);
    expect(second.headers.get("ETag")).toBe(etag);
  });

  it("coalesces concurrent cold L2/L3 cache reads for forecasts and observations into a single R2 get", async () => {
    const forecast = await sampleForecast("alta");
    clearInMemoryCaches();

    const bucket = createTrackedBucket({ delayMs: 15 });
    await putCachedForecast(bucket.env, "alta", forecast);
    const obs: ObservationsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: new Date(NOW).toISOString(),
      stations: [],
    };
    await putCachedObservations(bucket.env, "alta", obs);
    clearInMemoryCaches();

    const forecastReads = await Promise.all([
      getCachedForecast(bucket.env, "alta"),
      getCachedForecast(bucket.env, "alta"),
      getCachedForecast(bucket.env, "alta"),
      getCachedForecast(bucket.env, "alta"),
    ]);
    expect(bucket.gets).toBe(1);
    for (const hit of forecastReads) {
      expect(hit?.provenance.cacheStatus).toBe("hit");
      expect(hit?.resortSlug).toBe("alta");
    }

    const obsReads = await Promise.all([
      getCachedObservations(bucket.env, "alta"),
      getCachedObservations(bucket.env, "alta"),
      getCachedObservations(bucket.env, "alta"),
    ]);
    expect(bucket.gets).toBe(2);
    for (const hit of obsReads) {
      expect(hit).toEqual(obs);
    }
  });

  it("skips R2 JSON/Zod re-parsing and cancels the stream when R2 ETag is unchanged on L1 revalidation", async () => {
    const original = await sampleForecast("alta");
    clearInMemoryCaches();

    const store = new Map<string, { raw: string; etag: string }>();
    let gets = 0;
    let jsonReads = 0;
    let bodyCancels = 0;

    const r2Bucket = {
      get: async (key: string) => {
        gets += 1;
        const entry = store.get(key);
        if (!entry) return null;
        return {
          etag: entry.etag,
          body: {
            cancel: async () => {
              bodyCancels += 1;
            },
          },
          json: async () => {
            jsonReads += 1;
            return JSON.parse(entry.raw);
          },
        };
      },
      put: async (key: string, value: string) => {
        const etag = `"etag-v${store.size + 1}"`;
        store.set(key, { raw: value, etag });
        return { etag };
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: r2Bucket };
    await putCachedForecast(env, "alta", original);

    // Expire L1 while R2 still holds the exact same ETag
    setSystemTime(NOW + MEMORY_L1_TTL_MS + 1);
    const revalidated = await getCachedForecast(env, "alta");
    expect(revalidated?.provenance.generatedAt).toBe(original.provenance.generatedAt);
    expect(gets).toBe(1);
    expect(jsonReads).toBe(0);
    expect(bodyCancels).toBe(1);

    // Update R2 with a new ETag -> must parse the new body cleanly
    const nextGeneratedAt = new Date(NOW + 2 * MEMORY_L1_TTL_MS).toISOString();
    const updated: ForecastResponse = {
      ...original,
      provenance: { ...original.provenance, generatedAt: nextGeneratedAt, cacheStatus: "live" },
    };
    store.set("forecasts/alta.json", {
      etag: '"etag-v2"',
      raw: JSON.stringify({
        storedAt: NOW + 2 * MEMORY_L1_TTL_MS,
        ttlMs: FORECAST_TTL_MS,
        expiresAt: NOW + 2 * MEMORY_L1_TTL_MS + FORECAST_TTL_MS,
        data: updated,
      }),
    });

    setSystemTime(NOW + 2 * MEMORY_L1_TTL_MS + 2);
    const refreshed = await getCachedForecast(env, "alta");
    expect(refreshed?.provenance.generatedAt).toBe(nextGeneratedAt);
    expect(gets).toBe(2);
    expect(jsonReads).toBe(1);
  });

  it("reuses pre-serialized JSON and SHA-256 ETag for immutable L1 payloads while preserving mutable object freshness", async () => {
    const immutablePayload = { slug: "alta", snow24hCm: 24 };
    markImmutableJsonPayload(immutablePayload);

    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let digestCalls = 0;
    crypto.subtle.digest = (async (...args: Parameters<SubtleCrypto["digest"]>) => {
      digestCalls += 1;
      return originalDigest(...args);
    }) as SubtleCrypto["digest"];

    try {
      const set1 = { headers: {} as Record<string, string | number> };
      const res1 = await respondWithConditionalJson({
        request: new Request("http://localhost/v1/test"),
        set: set1,
        payload: immutablePayload,
      });
      expect(res1.status).toBe(200);
      const etag1 = String(set1.headers["ETag"]);
      expect(etag1).toBeTruthy();
      expect(digestCalls).toBe(1);

      const set2 = { headers: {} as Record<string, string | number> };
      const res2 = await respondWithConditionalJson({
        request: new Request("http://localhost/v1/test", {
          headers: { "if-none-match": etag1 },
        }),
        set: set2,
        payload: immutablePayload,
      });
      expect(res2.status).toBe(304);
      expect(set2.headers["ETag"]).toBe(etag1);
      // Warm immutable hit must reuse cached ETag without re-hashing
      expect(digestCalls).toBe(1);

      // Unmarked mutable object must always reflect mutations cleanly
      const mutablePayload = { value: 1 };
      const setA = { headers: {} as Record<string, string | number> };
      await respondWithConditionalJson({
        request: new Request("http://localhost/v1/mut"),
        set: setA,
        payload: mutablePayload,
      });
      mutablePayload.value = 2;
      const setB = { headers: {} as Record<string, string | number> };
      await respondWithConditionalJson({
        request: new Request("http://localhost/v1/mut"),
        set: setB,
        payload: mutablePayload,
      });
      expect(setA.headers["ETag"]).not.toBe(setB.headers["ETag"]);
    } finally {
      crypto.subtle.digest = originalDigest;
    }
  });

  it("serves static /v1/resorts catalog with pre-serialized ETag reuse across repeated requests", async () => {
    const app = createApp();
    const first = await app.request("/v1/resorts");
    expect(first.status).toBe(200);
    const etag = first.headers.get("ETag");
    expect(etag).toBeTruthy();

    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let digestCalls = 0;
    crypto.subtle.digest = (async (...args: Parameters<SubtleCrypto["digest"]>) => {
      digestCalls += 1;
      return originalDigest(...args);
    }) as SubtleCrypto["digest"];

    try {
      const second = await app.request("/v1/resorts", {
        headers: { "If-None-Match": etag! },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get("ETag")).toBe(etag);
      expect(digestCalls).toBe(0);
    } finally {
      crypto.subtle.digest = originalDigest;
    }
  });
});
