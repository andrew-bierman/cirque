import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { RESORTS_CATALOG } from "@cirque/contracts";
import { readFileSync } from "node:fs";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import {
  FORECAST_REFRESH_CRON,
  type ScheduledDeps,
  refreshFeaturedResorts,
  refreshModelOnlyResorts,
  refreshSnotelResorts,
  runScheduled,
} from "../src/scheduled";
import { scoreClosedLedgerEntries } from "../src/services/ledger-scorer";
import { FORECAST_TTL_MS, clearInMemoryCaches } from "../src/storage/cache";
import type { Env } from "../src/types";

const HOUR_MS = 3_600_000;
const START = Date.UTC(2026, 11, 27);
/** D1 refuses a statement with more bound values than this. */
const D1_MAX_BINDINGS = 100;

beforeEach(() => {
  clearInMemoryCaches();
  setSystemTime(START);
});
afterEach(() => {
  clearInMemoryCaches();
  setSystemTime();
});

function createEnv() {
  const sqlite = new Database(":memory:");
  for (const file of ["0001_init.sql", "0002_verification_ledger.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  }
  const counts = { d1: 0, bucket: 0 };
  const bind = (sql: string, args: SQLQueryBindings[]) => {
    const query = <T>(run: (statement: ReturnType<Database["query"]>) => T) => {
      if (args.length > D1_MAX_BINDINGS) throw new Error("too many SQL variables");
      counts.d1 += 1;
      return run(sqlite.query(sql));
    };
    return {
      raw: async () => query((statement) => statement.values(...args)),
      all: async () => ({ results: query((statement) => statement.all(...args)) }),
      first: async () => query((statement) => statement.get(...args)),
      run: async () => ({ success: true, meta: query((statement) => statement.run(...args)) }),
    };
  };
  const stored = new Map<string, string>();
  const env = {
    DB: {
      prepare: (sql: string) => ({
        ...bind(sql, []),
        bind: (...args: SQLQueryBindings[]) => bind(sql, args),
      }),
    },
    FORECAST_BUCKET: {
      get: async (key: string) => {
        counts.bucket += 1;
        const raw = stored.get(key);
        return raw === undefined ? null : { json: async () => JSON.parse(raw), text: async () => raw };
      },
      put: async (key: string, value: string) => {
        counts.bucket += 1;
        stored.set(key, value);
      },
    },
  } as unknown as Env;
  return { env, sqlite, counts };
}

/** Steady snow everywhere. `silentStation` never reports; others post `hoursLate` hours late. */
function createFeeds(silentStation?: string, hoursLate = 0) {
  const urls: string[] = [];
  const fetchFn: FetcherLike = async (input) => {
    const url = new URL(String(input));
    urls.push(url.href);
    if (url.hostname === "wcc.sc.egov.usda.gov") {
      const now = Date.now();
      const series = (elementCode: string, storedUnitCode: string, value: (h: number) => number) => ({
        stationElement: { elementCode, storedUnitCode },
        values: Array.from({ length: 24 * 14 }, (_, h) => ({
          date: new Date(now - h * HOUR_MS).toISOString(),
          value: value(h),
        })).slice(hoursLate),
      });
      const triplets = url.searchParams.get("stationTriplets")!.split(",");
      return Response.json(
        triplets
          .filter((stationTriplet) => stationTriplet !== silentStation)
          .map((stationTriplet) => ({
            stationTriplet,
            data: [series("SNWD", "in", (h) => 100 - h / 24), series("WTEQ", "in", () => 20)],
          })),
      );
    }
    if (url.hostname !== "api.open-meteo.com") throw new Error(`Unexpected ${url.hostname}`);
    const pastDays = Number(url.searchParams.get("past_days") ?? 0);
    const midnight = Math.floor(Date.now() / (24 * HOUR_MS)) * 24 * HOUR_MS;
    const time = Array.from({ length: (pastDays + 15) * 24 }, (_, h) =>
      new Date(midnight + (h - pastDays * 24) * HOUR_MS).toISOString().slice(0, 16),
    );
    const hourly: Record<string, unknown[]> = { time };
    if (pastDays > 0) hourly.snowfall = time.map(() => 0.5);
    const values = {
      temperature_2m: -8,
      relative_humidity_2m: 85,
      precipitation: 1,
      snowfall: 1.2,
      wind_speed_10m: 16,
      wind_gusts_10m: 26,
      freezing_level_height: 1500,
    };
    for (const model of url.searchParams.get("models")?.split(",") ?? []) {
      for (const [field, value] of Object.entries(values)) {
        hourly[`${field}_${model}`] = time.map(() => value);
      }
    }
    return Response.json({ timezone: "UTC", utc_offset_seconds: 0, elevation: 2800, hourly });
  };
  return { fetchFn, urls };
}

function createDeps(fetchFn: FetcherLike, overrides: Partial<ScheduledDeps> = {}) {
  const refreshed: string[] = [];
  const refreshWith =
    (refresh: typeof refreshSnotelResorts): typeof refreshSnotelResorts =>
    async (env, options) => {
      const result = await refresh(env, { ...options, fetchFn });
      expect(result.failed).toEqual([]);
      refreshed.push(...result.refreshed);
      return result;
    };
  const deps: ScheduledDeps = {
    refreshFeaturedResorts: refreshWith(refreshFeaturedResorts),
    refreshSnotelResorts: refreshWith(refreshSnotelResorts),
    refreshModelOnlyResorts: refreshWith(refreshModelOnlyResorts),
    scoreClosedLedgerEntries: (env) => scoreClosedLedgerEntries(env, { fetchImpl: fetchFn }),
    refreshCaltransChainSnapshot: async () => null,
    refreshCaltransNwsSnapshot: async () => null,
    refreshUdotTravelSnapshots: async () => ({ rtr: null, events: null, nws: null }),
    refreshCdotNwsSnapshot: async () => null,
    ...overrides,
  };
  return { deps, refreshed };
}

const countRows = (sqlite: Database, table: string) =>
  (sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

const listOverdueResorts = (sqlite: Database) =>
  (
    sqlite
      .query(
        `SELECT DISTINCT resort_slug FROM forecast_ledger WHERE target_window_end < ?
         AND id NOT IN (SELECT ledger_id FROM verification_scores)`,
      )
      .values(new Date(Date.now() - 24 * HOUR_MS).toISOString()) as string[][]
  ).map(([slug]) => slug);

describe("the three-hourly forecast run", () => {
  test("refreshes every catalog resort exactly once", async () => {
    const { env, sqlite } = createEnv();
    const { deps, refreshed } = createDeps(createFeeds().fetchFn);
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, deps);
    expect(refreshed.toSorted()).toEqual(RESORTS_CATALOG.map(({ slug }) => slug).toSorted());
    expect(countRows(sqlite, "forecast_ledger")).toBe(RESORTS_CATALOG.length * 2);
  });

  test(
    "keeps up over days, though one resort can never be scored",
    async () => {
      // Snowbird's only station
      const { fetchFn, urls } = createFeeds("766:UT:SNTL");
      const { env, sqlite, counts } = createEnv();
      const { deps } = createDeps(fetchFn);
      const busiest = { rowsScored: 0, feedRequests: 0, storageRequests: 0 };

      for (let run = 0; run < 3 * 8; run++) {
        setSystemTime(START + run * 3 * HOUR_MS);
        clearInMemoryCaches();
        const before = countRows(sqlite, "verification_scores");
        urls.length = 0;
        counts.d1 = 0;
        counts.bucket = 0;
        await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, deps);
        expect(listOverdueResorts(sqlite).filter((slug) => slug !== "snowbird")).toEqual([]);
        const rowsScored = countRows(sqlite, "verification_scores") - before;
        busiest.rowsScored = Math.max(busiest.rowsScored, rowsScored);
        busiest.feedRequests = Math.max(busiest.feedRequests, urls.length);
        busiest.storageRequests = Math.max(busiest.storageRequests, counts.d1 + counts.bucket);
      }

      expect(listOverdueResorts(sqlite)).toEqual(["snowbird"]);
      expect(busiest.rowsScored).toBe(RESORTS_CATALOG.length * 2 - 2);
      // Models and past snowfall or stations for each resort, and current readings where there are any
      const withStations = RESORTS_CATALOG.filter(({ stations }) => stations.length > 0).length;
      expect(busiest.feedRequests).toBe(RESORTS_CATALOG.length * 2 + withStations);
      // Cloudflare limits how many requests one run may make
      expect(busiest.feedRequests + busiest.storageRequests).toBeLessThan(500);
    },
    120_000,
  );

  test("a window waits for its last station readings before it is scored", async () => {
    const { env, sqlite } = createEnv();
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, createDeps(createFeeds().fetchFn).deps);
    const { fetchFn } = createFeeds(undefined, 2);
    const countScoredWindows = async (hours: number) => {
      setSystemTime(START + hours * HOUR_MS);
      await scoreClosedLedgerEntries(env, { fetchImpl: fetchFn });
      return countRows(sqlite, "verification_scores");
    };
    expect(await countScoredWindows(24)).toBe(0);
    expect(await countScoredWindows(27)).toBe(RESORTS_CATALOG.length);
    // The closing reading counts in full: one inch over the whole day
    const observed = sqlite
      .query("SELECT observed_snow_cm FROM verification_scores WHERE resort_slug = 'alta'")
      .values();
    expect(observed).toEqual([[2.54]]);
  });

  test("a missed day is worked off, and rows over ten days old are left alone", async () => {
    const { fetchFn, urls } = createFeeds();
    const { env, sqlite } = createEnv();
    const { deps } = createDeps(fetchFn);
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, deps);
    setSystemTime(START + 13 * 24 * HOUR_MS);
    urls.length = 0;
    expect(await scoreClosedLedgerEntries(env, { fetchImpl: fetchFn })).toEqual({
      scored: 0,
      skipped: 0,
    });
    expect(urls).toEqual([]);
    setSystemTime(START + 3 * 24 * HOUR_MS);
    expect(await scoreClosedLedgerEntries(env, { fetchImpl: fetchFn })).toEqual({
      scored: countRows(sqlite, "forecast_ledger"),
      skipped: 0,
    });
  });

  test("scoring and refreshing cannot cost each other their work", async () => {
    const { env, sqlite } = createEnv();
    const { fetchFn } = createFeeds();
    const failing = createDeps(fetchFn, {
      scoreClosedLedgerEntries: async () => {
        throw new Error("scoring failed");
      },
    });
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, failing.deps);
    expect(countRows(sqlite, "forecast_ledger")).toBe(RESORTS_CATALOG.length * 2);

    setSystemTime(START + 51 * HOUR_MS);
    const { deps } = createDeps(fetchFn, {
      refreshFeaturedResorts: async () => {
        throw new Error("refresh failed");
      },
    });
    await expect(runScheduled({ cron: FORECAST_REFRESH_CRON }, env, deps)).rejects.toThrow(
      "refresh failed",
    );
    expect(countRows(sqlite, "verification_scores")).toBe(RESORTS_CATALOG.length * 2);
  });

  test("one resort's failure leaves the others scored", async () => {
    const { env, sqlite } = createEnv();
    const { fetchFn } = createFeeds();
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, env, createDeps(fetchFn).deps);
    setSystemTime(START + 51 * HOUR_MS);
    const { latitude } = RESORTS_CATALOG.find(({ slug }) => slug === "niseko")!;
    const result = await scoreClosedLedgerEntries(env, {
      fetchImpl: async (input, init) => {
        if (String(input).includes(`latitude=${latitude}`)) throw new Error("no route");
        return fetchFn(input, init);
      },
    });
    expect(result).toEqual({ scored: RESORTS_CATALOG.length * 2 - 2, skipped: 2 });
    expect(countRows(sqlite, "verification_scores")).toBe(result.scored);
  });

  test("forecast cache TTL exceeds the scheduled refresh cadence and matches wrangler.toml", () => {
    const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    expect(wrangler).toContain(`"${FORECAST_REFRESH_CRON}"`);
    const match = /^0 \*\/(\d+) \* \* \*$/.exec(FORECAST_REFRESH_CRON);
    expect(match).not.toBeNull();
    const cronIntervalMs = Number(match![1]) * HOUR_MS;
    expect(FORECAST_TTL_MS).toBeGreaterThan(cronIntervalMs);
  });

  test("overlaps forecast and SNOTEL fetches per resort and skips unused regional model loads", async () => {
    const { env } = createEnv();
    const readKeys: string[] = [];
    let openMeteoResolved = false;
    let snotelStartedWhileOpenMeteoPending = false;
    let releaseOpenMeteo!: () => void;
    const openMeteoGate = new Promise<void>((resolve) => {
      releaseOpenMeteo = resolve;
    });

    const trackedEnv = {
      ...env,
      FORECAST_BUCKET: {
        ...env.FORECAST_BUCKET!,
        get: async (key: string) => {
          readKeys.push(key);
          return env.FORECAST_BUCKET!.get(key);
        },
      },
    } as unknown as Env;

    const baseFeeds = createFeeds();
    const overlappedFetch: FetcherLike = async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === "api.open-meteo.com") {
        await openMeteoGate;
        openMeteoResolved = true;
      } else if (url.hostname === "wcc.sc.egov.usda.gov") {
        if (!openMeteoResolved) {
          snotelStartedWhileOpenMeteoPending = true;
        }
        releaseOpenMeteo();
      }
      return baseFeeds.fetchFn(input, init);
    };

    // Exclude all SNOTEL resorts except Alta so we test a single US SNOTEL resort deterministically.
    const excludeSlugs = new Set(
      RESORTS_CATALOG.filter((r) => r.slug !== "alta").map((r) => r.slug),
    );
    const result = await refreshSnotelResorts(trackedEnv, {
      fetchFn: overlappedFetch,
      batchSize: 1,
      excludeSlugs,
    });
    expect(result).toEqual({ refreshed: ["alta"], failed: [] });
    expect(snotelStartedWhileOpenMeteoPending).toBe(true);
    // US-only SNOTEL batch must not read global ("CH") edge model weights from R2.
    expect(readKeys.some((key) => key.includes("global"))).toBe(false);

    // Empty batch short-circuits with zero R2 reads.
    const readsBeforeEmpty = readKeys.length;
    const emptyResult = await refreshSnotelResorts(trackedEnv, {
      fetchFn: baseFeeds.fetchFn,
      excludeSlugs: new Set(RESORTS_CATALOG.map((r) => r.slug)),
    });
    expect(emptyResult).toEqual({ refreshed: [], failed: [] });
    expect(readKeys.length).toBe(readsBeforeEmpty);
  });

  test("serves /v1/travel/corridors with stable ETag 304 and resolves known/unknown corridor IDs", async () => {
    const app = createApp({ fetchFn: async () => new Response("{}", { status: 200 }) });
    const first = await app.fetch(new Request("http://localhost/v1/travel/corridors"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("ETag");
    expect(etag).toBeTruthy();

    const second = await app.fetch(
      new Request("http://localhost/v1/travel/corridors", {
        headers: { "If-None-Match": etag! },
      }),
      {},
    );
    expect(second.status).toBe(304);

    const missing = await app.fetch(
      new Request("http://localhost/v1/travel/corridors/nonexistent-pass"),
      {},
    );
    expect(missing.status).toBe(404);
  });
});
