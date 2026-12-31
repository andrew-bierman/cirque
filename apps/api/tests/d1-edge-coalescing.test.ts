import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { AccuracyScorecardSchema, ForecastResponseSchema } from "@cirque/contracts";
import accuracyFixture from "../../../packages/contracts/fixtures/accuracy-scorecard.json";
import forecastAltaFixture from "../../../packages/contracts/fixtures/forecast-alta.json";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearTrackRecordCache } from "../src/routes/track-record";
import { DEFAULT_CIRQUE_EDGE_MODEL } from "../src/services/edge-ml";
import { scoreClosedLedgerEntries } from "../src/services/ledger-scorer";
import {
  archiveForecastLedger,
  clearLedgerMemoryCaches,
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  invalidateLedgerCaches,
} from "../src/storage/ledger";
import type { Env } from "../src/types";

function createCountingMockD1(options?: { delayMs?: number }): {
  db: D1Database;
  sqlite: Database;
  getQueryCount: () => number;
  getMaxConcurrentQueries: () => number;
  resetCounts: () => void;
} {
  const sqlite = new Database(":memory:");
  const initSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
  const ledgerSql = readFileSync(
    new URL("../migrations/0002_verification_ledger.sql", import.meta.url),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(ledgerSql);

  let queryCount = 0;
  let activeQueries = 0;
  let maxConcurrentQueries = 0;
  const delayMs = options?.delayMs ?? 0;

  const track = async <T>(fn: () => T): Promise<T> => {
    queryCount += 1;
    activeQueries += 1;
    if (activeQueries > maxConcurrentQueries) {
      maxConcurrentQueries = activeQueries;
    }
    try {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return fn();
    } finally {
      activeQueries -= 1;
    }
  };

  const db = {
    prepare: (sql: string) => {
      const bindArgs = (args: unknown[]) => {
        const bindings = args as SQLQueryBindings[];
        return {
          raw: () => track(() => sqlite.query(sql).values(...bindings)),
          all: () => track(() => ({ results: sqlite.query(sql).all(...bindings) })),
          first: (col?: string) =>
            track(() => {
              const row = sqlite.query(sql).get(...bindings) as Record<string, unknown> | null;
              if (!row) return null;
              return col ? (row[col] ?? null) : row;
            }),
          run: () =>
            track(() => {
              const result = sqlite.query(sql).run(...bindings);
              return { success: true, meta: { changes: result.changes } };
            }),
        };
      };

      return {
        bind: (...args: unknown[]) => bindArgs(args),
        ...bindArgs([]),
      };
    },
  } as unknown as D1Database;

  return {
    db,
    sqlite,
    getQueryCount: () => queryCount,
    getMaxConcurrentQueries: () => maxConcurrentQueries,
    resetCounts: () => {
      queryCount = 0;
      maxConcurrentQueries = 0;
    },
  };
}

function insertLedgerAndScore(
  sqlite: Database,
  id: string,
  resortSlug: string,
  observedSnowCm: number,
  scoredAt: string,
  issuedAt = "2026-12-28T00:00:00.000Z",
): void {
  const windowEnd = new Date(Date.parse(issuedAt) + 24 * 3600_000).toISOString();
  sqlite
    .query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      resortSlug,
      issuedAt,
      issuedAt,
      windowEnd,
      24,
      "mid",
      8,
      12,
      16,
      JSON.stringify({ ecmwf_ifs: 14 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
  sqlite
    .query(
      `INSERT INTO verification_scores (
        id, ledger_id, resort_slug, observed_snow_cm, observed_swe_mm,
        cirque_error_cm, crps_cm, within_p10_p90, raw_model_errors_json, scored_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `score:${id}`,
      id,
      resortSlug,
      observedSnowCm,
      200,
      12 - observedSnowCm,
      0.5,
      1,
      JSON.stringify({ ecmwf_ifs: 14 - observedSnowCm }),
      scoredAt,
    );
}

describe("D1 ledger caching, parallelization, and coalescing", () => {
  it("runs getVerificationLedger queries in parallel and coalesces concurrent identical reads", async () => {
    clearLedgerMemoryCaches();
    const { db, sqlite, getQueryCount, getMaxConcurrentQueries, resetCounts } = createCountingMockD1({
      delayMs: 20,
    });
    insertLedgerAndScore(sqlite, "alta:1", "alta", 11, "2026-12-29T06:00:00.000Z");
    resetCounts();

    const env: Env = { DB: db };
    const [first, second, third] = await Promise.all([
      getVerificationLedger(env, { resort: "alta", limit: 10 }),
      getVerificationLedger(env, { resort: "alta", limit: 10 }),
      getVerificationLedger(env, { resort: "alta", limit: 10 }),
    ]);

    expect(first).toEqual(second);
    expect(second).toEqual(third);
    expect(first.entries).toHaveLength(1);
    expect(first.scores).toHaveLength(1);
    expect(first.totalArchived).toBe(1);
    // 3 parallel D1 queries (ledger, scores, count) shared across all 3 concurrent callers.
    expect(getQueryCount()).toBe(3);
    expect(getMaxConcurrentQueries()).toBeGreaterThanOrEqual(2);

    // Subsequent warm read hits the generation-coherent L1 cache without touching D1.
    const warm = await getVerificationLedger(env, { resort: "alta", limit: 10 });
    expect(warm).toEqual(first);
    expect(getQueryCount()).toBe(3);

    // Invalidation after a new ledger write refreshes immediately on the next read.
    insertLedgerAndScore(sqlite, "alta:2", "alta", 16, "2026-12-29T09:00:00.000Z");
    invalidateLedgerCaches(db);
    const refreshed = await getVerificationLedger(env, { resort: "alta", limit: 10 });
    expect(refreshed.entries).toHaveLength(2);
    expect(getQueryCount()).toBe(6);
  });

  it("caches and coalesces getLiveVerificationSummary per D1 binding and invalidates on write", async () => {
    clearLedgerMemoryCaches();
    const { db, sqlite, getQueryCount, resetCounts } = createCountingMockD1({ delayMs: 15 });
    const env: Env = { DB: db };

    // Empty summary is never sticky-cached so subsequent inserts appear immediately.
    const empty = await getLiveVerificationSummary(env);
    expect(empty.sampleCount).toBe(0);

    insertLedgerAndScore(sqlite, "alta:live-1", "alta", 10, "2026-12-29T06:00:00.000Z");
    resetCounts();

    const [a, b] = await Promise.all([
      getLiveVerificationSummary(env),
      getLiveVerificationSummary(env),
    ]);
    expect(a.sampleCount).toBe(1);
    expect(b.sampleCount).toBe(1);
    expect(getQueryCount()).toBe(1);

    // Warm TTL hit should not touch D1 again.
    const cached = await getLiveVerificationSummary(env);
    expect(cached.sampleCount).toBe(1);
    expect(getQueryCount()).toBe(1);

    // Adding a second score + invalidating refreshes the cached summary.
    insertLedgerAndScore(sqlite, "snowbird:live-2", "snowbird", 14, "2026-12-29T07:00:00.000Z");
    invalidateLedgerCaches(db);

    const refreshed = await getLiveVerificationSummary(env);
    expect(refreshed.sampleCount).toBe(2);
    expect(getQueryCount()).toBe(2);
  });

  it("caches and coalesces getLatestScorecard per D1 binding", async () => {
    clearLedgerMemoryCaches();
    const { db, sqlite, getQueryCount, resetCounts } = createCountingMockD1({ delayMs: 15 });
    const customScorecard = {
      ...AccuracyScorecardSchema.parse(accuracyFixture),
      benchmarkName: "Coalesced Snapshot",
    };
    sqlite
      .query(
        `INSERT INTO verification_snapshots (
          id, benchmark_name, region, reference_station, evaluation_period, updated_at, scorecard_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "snap-coalesce",
        customScorecard.benchmarkName,
        "Wasatch",
        "1308:UT:SNTL",
        "2026-12",
        "2026-12-29T12:00:00.000Z",
        JSON.stringify(customScorecard),
      );
    resetCounts();

    const env: Env = { DB: db };
    const [first, second] = await Promise.all([getLatestScorecard(env), getLatestScorecard(env)]);
    expect(first.benchmarkName).toBe("Coalesced Snapshot");
    expect(second.benchmarkName).toBe("Coalesced Snapshot");
    expect(getQueryCount()).toBe(1);

    const third = await getLatestScorecard(env);
    expect(third.benchmarkName).toBe("Coalesced Snapshot");
    expect(getQueryCount()).toBe(1);
  });

  it("parallelizes R2 and D1 writes in archiveForecastLedger and invalidates cached summaries", async () => {
    clearLedgerMemoryCaches();
    const { db, sqlite, getMaxConcurrentQueries, resetCounts } = createCountingMockD1({
      delayMs: 15,
    });
    const r2Puts: string[] = [];
    const forecast = ForecastResponseSchema.parse({
      ...forecastAltaFixture,
      provenance: { ...forecastAltaFixture.provenance, cacheStatus: "live" },
    });
    const env: Env = {
      DB: db,
      FORECAST_BUCKET: {
        put: async (key: string) => {
          r2Puts.push(key);
        },
      } as unknown as R2Bucket,
    };

    insertLedgerAndScore(sqlite, "alta:before", "alta", 12, "2026-12-29T06:00:00.000Z");
    await getLiveVerificationSummary(env);
    resetCounts();

    await archiveForecastLedger(env, forecast, "cirque-3.0-conus", "cirque-3.1-conus-mh");
    expect(r2Puts).toHaveLength(1);
    expect(getMaxConcurrentQueries()).toBeGreaterThanOrEqual(2);

    const ledger = await getVerificationLedger(env, { resort: forecast.resortSlug, limit: 10 });
    expect(ledger.entries.some((e) => e.horizonHours === 24)).toBe(true);
    expect(ledger.entries.some((e) => e.horizonHours === 48)).toBe(true);
  });

  it("scores multiple resorts with bounded concurrency and invalidates live-summary cache", async () => {
    clearLedgerMemoryCaches();
    const { db, sqlite, getQueryCount, resetCounts } = createCountingMockD1();
    const slugs = ["chamonix", "zermatt", "st-anton", "verbier", "niseko", "hakuba"];
    const start = "2026-12-20T00:00:00.000Z";
    const end = "2026-12-21T00:00:00.000Z";
    for (const slug of slugs) {
      sqlite
        .query(
          `INSERT INTO forecast_ledger (
            id, resort_slug, issued_at, target_window_start, target_window_end,
            horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
            model_totals_json, edge_model_version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `${slug}:${start}:24h:mid`,
          slug,
          start,
          start,
          end,
          24,
          "mid",
          5,
          10,
          15,
          JSON.stringify({ ecmwf_ifs: 11 }),
          DEFAULT_CIRQUE_EDGE_MODEL.version,
        );
    }

    // Prime live summary cache with an existing score before scoring the new resorts.
    insertLedgerAndScore(sqlite, "alta:seeded", "alta", 12, "2026-12-21T06:00:00.000Z");
    const env: Env = { DB: db };
    const before = await getLiveVerificationSummary(env);
    expect(before.sampleCount).toBe(1);

    let activeFetches = 0;
    let maxActiveFetches = 0;
    const hourlyTimes = Array.from({ length: 48 }, (_, h) =>
      new Date(Date.parse(start) + h * 3600_000).toISOString().slice(0, 16),
    );
    const hourlySnow = Array.from({ length: 48 }, () => 0.5);

    const fetchImpl: FetcherLike = async () => {
      activeFetches += 1;
      if (activeFetches > maxActiveFetches) maxActiveFetches = activeFetches;
      await new Promise((resolve) => setTimeout(resolve, 25));
      activeFetches -= 1;
      return Response.json({ hourly: { time: hourlyTimes, snowfall: hourlySnow } });
    };

    const scored = await scoreClosedLedgerEntries(env, {
      now: new Date("2026-12-22T12:00:00.000Z"),
      fetchImpl,
      concurrency: 3,
    });
    expect(scored).toEqual({ scored: slugs.length, skipped: 0 });
    expect(maxActiveFetches).toBeGreaterThan(1);
    expect(maxActiveFetches).toBeLessThanOrEqual(3);

    resetCounts();
    const after = await getLiveVerificationSummary(env);
    expect(after.sampleCount).toBe(1 + slugs.length);
    expect(getQueryCount()).toBe(1);
  });

  it("keeps concurrent track-record D1 queries per request, serves warm L1 hits, and invalidates on write", async () => {
    clearLedgerMemoryCaches();
    clearTrackRecordCache();
    const { db, sqlite, getQueryCount, resetCounts } = createCountingMockD1({ delayMs: 25 });
    const app = createApp({ now: () => Date.parse("2026-12-29T18:00:00.000Z") });
    const env: Env = { DB: db };

    // Empty track record is never sticky-cached so freshly scored days appear immediately.
    const emptyRes = await app.request("/v1/resorts/alta/track-record", {}, env);
    expect(emptyRes.status).toBe(200);
    const emptyPayload = (await emptyRes.json()) as { days: unknown[] };
    expect(emptyPayload.days).toHaveLength(0);

    // 13:00Z = 6:00 AM MST at Alta, inside the daily morning forecast window.
    insertLedgerAndScore(
      sqlite,
      "alta:tr-1",
      "alta",
      11,
      "2026-12-29T14:00:00.000Z",
      "2026-12-28T13:00:00.000Z",
    );
    resetCounts();

    const [r1, r2, r3] = await Promise.all([
      app.request("/v1/resorts/alta/track-record", {}, env),
      app.request("/v1/resorts/alta/track-record", {}, env),
      app.request("/v1/resorts/alta/track-record", {}, env),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);
    expect(((await r1.json()) as { days: unknown[] }).days).toHaveLength(1);
    expect(getQueryCount()).toBe(3);

    // Warm sequential request hits isolate-local L1 cache (0 extra D1 queries).
    const r4 = await app.request("/v1/resorts/alta/track-record", {}, env);
    expect(r4.status).toBe(200);
    expect(getQueryCount()).toBe(3);

    // Ledger write invalidation bumps the D1 cache generation and forces a fresh D1 read.
    invalidateLedgerCaches(db);
    const r5 = await app.request("/v1/resorts/alta/track-record", {}, env);
    expect(r5.status).toBe(200);
    expect(getQueryCount()).toBe(4);
  });
});
