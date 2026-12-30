import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ForecastResponseSchema,
  type ObservationsResponse,
} from "@cirque/contracts";
import forecastAltaFixture from "../../../packages/contracts/fixtures/forecast-alta.json";
import { respondWithConditionalJson } from "../src/routes/http-cache";
import {
  CACHE_API_REVALIDATE_TTL_MS,
  FORECAST_FAILURE_TTL_MS,
  FORECAST_TTL_MS,
  MEMORY_L1_TTL_MS,
  clearInMemoryCaches,
  getCachedForecast,
  getCachedObservations,
  getKeptForecast,
  hasRecentForecastFailure,
  keepLastForecast,
  putCachedForecast,
  putCachedObservations,
  recordForecastFailure,
} from "../src/storage/cache";
import {
  clearLedgerMemoryCaches,
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  parseNumericRecord,
} from "../src/storage/ledger";
import type { Env } from "../src/types";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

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

function createMockD1(): { db: D1Database; sqlite: Database } {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  sqlite.exec(
    readFileSync(new URL("../migrations/0002_verification_ledger.sql", import.meta.url), "utf8"),
  );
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
            const res = sqlite.query(sql).run(...bindings);
            return { success: true, meta: { changes: res.changes } };
          },
        };
      };
      return { bind: (...args: unknown[]) => bindArgs(args), ...bindArgs([]) };
    },
  } as unknown as D1Database;
  return { db, sqlite };
}

describe("storage cache conditional R2 revalidation, pre-serialization, and ledger perf", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    clearLedgerMemoryCaches();
    setSystemTime(NOW);
  });

  afterEach(() => {
    setSystemTime();
    clearInMemoryCaches();
    clearLedgerMemoryCaches();
  });

  it("uses conditional R2 onlyIf.etagDoesNotMatch (metadata-only unchanged return) and propagates R2 ETag through L2 Cache API", async () => {
    const sample = ForecastResponseSchema.parse({
      ...forecastAltaFixture,
      provenance: { ...forecastAltaFixture.provenance, cacheStatus: "live" },
    });

    const store = new Map<string, { raw: string; etag: string }>();
    const receivedOptions: Array<unknown> = [];
    let fullBodyReads = 0;

    const r2Bucket = {
      get: async (key: string, opts?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
        receivedOptions.push(opts ?? null);
        const entry = store.get(key);
        if (!entry) return null;
        if (opts?.onlyIf?.etagDoesNotMatch === entry.etag) {
          // Real Cloudflare R2 returns metadata-only R2Object without body/json when precondition fails.
          return { key, etag: entry.etag };
        }
        return {
          key,
          etag: entry.etag,
          json: async () => {
            fullBodyReads += 1;
            return JSON.parse(entry.raw);
          },
        };
      },
      put: async (key: string, value: string) => {
        const etag = '"r2-etag-1"';
        store.set(key, { raw: value, etag });
        return { etag };
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: r2Bucket };
    const edge = createTrackedCacheApi();

    await withCacheApi(edge.cache, async () => {
      await putCachedForecast(env, "alta", sample);

      // Simulate cold isolate reading R2 -> promotes to L2 with x-cirque-r2-etag header.
      clearInMemoryCaches();
      setSystemTime(NOW + CACHE_API_REVALIDATE_TTL_MS + 1);
      const fromR2 = await getCachedForecast(env, "alta");
      expect(fromR2?.provenance.cacheStatus).toBe("hit");
      expect(fullBodyReads).toBe(1);
      expect(receivedOptions[0]).toBeNull();

      // New isolate warms from L2 Cache API -> inherits x-cirque-r2-etag without touching R2.
      clearInMemoryCaches();
      const fromL2 = await getCachedForecast(env, "alta");
      expect(fromL2?.provenance.cacheStatus).toBe("hit");
      expect(fullBodyReads).toBe(1);

      // Expire L1 + L2 so this isolate must revalidate against R2 -> sends onlyIf.etagDoesNotMatch!
      setSystemTime(NOW + 2 * CACHE_API_REVALIDATE_TTL_MS + 2);
      const revalidated = await getCachedForecast(env, "alta");
      expect(revalidated?.provenance.cacheStatus).toBe("hit");
      expect(revalidated?.resortSlug).toBe("alta");
      expect(fullBodyReads).toBe(1);
      expect(receivedOptions[1]).toEqual({ onlyIf: { etagDoesNotMatch: '"r2-etag-1"' } });
    });
  });

  it("uses conditional R2 onlyIf.etagDoesNotMatch for observations resource revalidation", async () => {
    const obs: ObservationsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: new Date(NOW).toISOString(),
      stations: [],
    };
    const store = new Map<string, { raw: string; etag: string }>();
    let jsonReads = 0;
    let conditionalChecks = 0;

    const r2Bucket = {
      get: async (key: string, opts?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
        const entry = store.get(key);
        if (!entry) return null;
        if (opts?.onlyIf?.etagDoesNotMatch === entry.etag) {
          conditionalChecks += 1;
          return { key, etag: entry.etag };
        }
        return {
          key,
          etag: entry.etag,
          json: async () => {
            jsonReads += 1;
            return JSON.parse(entry.raw);
          },
        };
      },
      put: async (key: string, value: string) => {
        const etag = '"obs-etag-1"';
        store.set(key, { raw: value, etag });
        return { etag };
      },
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: r2Bucket };
    await putCachedObservations(env, "alta", obs);

    setSystemTime(NOW + MEMORY_L1_TTL_MS + 1);
    const revalidated = await getCachedObservations(env, "alta");
    expect(revalidated).toEqual(obs);
    expect(conditionalChecks).toBe(1);
    expect(jsonReads).toBe(0);
  });

  it("backfills L1 failure cache on Cache API hit and preserves fresher kept forecast", async () => {
    const edge = createTrackedCacheApi();
    const older = ForecastResponseSchema.parse({
      ...forecastAltaFixture,
      provenance: {
        ...forecastAltaFixture.provenance,
        generatedAt: new Date(NOW - 60_000).toISOString(),
        cacheStatus: "live",
      },
    });
    const newer = ForecastResponseSchema.parse({
      ...forecastAltaFixture,
      provenance: {
        ...forecastAltaFixture.provenance,
        generatedAt: new Date(NOW).toISOString(),
        cacheStatus: "live",
      },
    });

    await withCacheApi(edge.cache, async () => {
      await recordForecastFailure("point:40,-111");
      clearInMemoryCaches();

      // First check hits Cache API and backfills L1 memory.
      expect(await hasRecentForecastFailure("point:40,-111")).toBe(true);
      const matchesAfterFirst = edge.matches;
      // Second check hits L1 memory without touching Cache API.
      expect(await hasRecentForecastFailure("point:40,-111")).toBe(true);
      expect(edge.matches).toBe(matchesAfterFirst);

      // Expires cleanly past FORECAST_FAILURE_TTL_MS.
      setSystemTime(NOW + FORECAST_FAILURE_TTL_MS + 1);
      expect(await hasRecentForecastFailure("point:40,-111")).toBe(false);

      // Kept forecast never lets an older edge copy clobber a fresher in-memory copy.
      setSystemTime(NOW);
      await keepLastForecast("pt-1", older, FORECAST_TTL_MS);
      // Write newer directly to memory while edge still holds older.
      await keepLastForecast("pt-1", newer, FORECAST_TTL_MS);
      edge.edge.set("https://cache.cirque.internal/v1/forecast-last/pt-1", {
        body: JSON.stringify(older),
        headers: new Headers({ "content-type": "application/json" }),
        expiresAt: NOW + FORECAST_TTL_MS,
      });
      const kept = await getKeptForecast("pt-1", FORECAST_TTL_MS);
      expect(kept?.provenance.generatedAt).toBe(newer.provenance.generatedAt);
      expect(kept?.provenance.cacheStatus).toBe("stale");
    });
  });

  it("parses numeric records without allocations on non-finite values and marks cached D1 summaries immutable", async () => {
    expect(parseNumericRecord('{"a":1.5,"b":"skip","c":null,"d":2}')).toEqual({ a: 1.5, d: 2 });
    expect(parseNumericRecord("[1,2,3]")).toEqual({});

    const { db, sqlite } = createMockD1();
    const issuedAt = "2026-12-19T00:00:00.000Z";
    const windowEnd = "2026-12-20T00:00:00.000Z";
    sqlite
      .query(
        `INSERT INTO forecast_ledger (
          id, resort_slug, issued_at, target_window_start, target_window_end,
          horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
          model_totals_json, edge_model_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "alta:perf:1",
        "alta",
        issuedAt,
        issuedAt,
        windowEnd,
        24,
        "mid",
        6,
        10,
        14,
        JSON.stringify({ ecmwf_ifs: 12 }),
        "cirque-3.0-conus",
      );
    sqlite
      .query(
        `INSERT INTO verification_scores (
          id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
          cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "score:alta:perf:1",
        "alta:perf:1",
        "alta",
        11,
        180,
        -1,
        0.4,
        1,
        JSON.stringify({ ecmwf_ifs: 1 }),
        "2026-12-20T06:00:00.000Z",
      );

    const env: Env = { DB: db };
    const [scorecard, ledger, summary] = await Promise.all([
      getLatestScorecard(env),
      getVerificationLedger(env, { resort: "alta", limit: 10 }),
      getLiveVerificationSummary(env),
    ]);

    expect(ledger.entries).toHaveLength(1);
    expect(ledger.scores).toHaveLength(1);
    expect(summary.sampleCount).toBe(1);
    expect(summary.regions?.[0]?.key).toBe("us");

    // All three payloads must be pre-marked immutable so conditional JSON reuses their SHA-256 ETag.
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let digestCalls = 0;
    crypto.subtle.digest = (async (...args: Parameters<SubtleCrypto["digest"]>) => {
      digestCalls += 1;
      return originalDigest(...args);
    }) as SubtleCrypto["digest"];

    try {
      for (const payload of [scorecard, ledger, summary]) {
        const before = digestCalls;
        const set1 = { headers: {} as Record<string, string | number> };
        await respondWithConditionalJson({
          request: new Request("http://localhost/v1/accuracy"),
          set: set1,
          payload,
        });
        const etag = String(set1.headers["ETag"]);
        const set2 = { headers: {} as Record<string, string | number> };
        const second = await respondWithConditionalJson({
          request: new Request("http://localhost/v1/accuracy", {
            headers: { "if-none-match": etag },
          }),
          set: set2,
          payload,
        });
        expect(second.status).toBe(304);
        expect(digestCalls - before).toBe(1);
      }
    } finally {
      crypto.subtle.digest = originalDigest;
    }
  });
});
