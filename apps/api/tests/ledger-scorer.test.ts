import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { RESORTS_CATALOG } from "@cirque/contracts";
import { FORECAST_REFRESH_CRON, type ScheduledDeps, runScheduled } from "../src/scheduled";
import { DEFAULT_CIRQUE_EDGE_MODEL } from "../src/services/edge-ml";
import { scoreClosedLedgerEntries } from "../src/services/ledger-scorer";
import type { Env } from "../src/types";

function createMockD1Database(): { db: D1Database; sqlite: Database } {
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

interface InsertLedgerInput {
  id: string;
  resortSlug: string;
  bandKey: string;
  windowStart: string;
  windowEnd: string;
  horizonHours?: number;
}

function insertLedgerRow(sqlite: Database, input: InsertLedgerInput): void {
  sqlite
    .query(
      `INSERT INTO forecast_ledger (
        id, resort_slug, issued_at, target_window_start, target_window_end,
        horizon_hours, band_key, cirque_p10_cm, cirque_p50_cm, cirque_p90_cm,
        model_totals_json, edge_model_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.resortSlug,
      input.windowStart,
      input.windowStart,
      input.windowEnd,
      input.horizonHours ?? 24,
      input.bandKey,
      6,
      10,
      15,
      JSON.stringify({ ecmwf_ifs: 12 }),
      DEFAULT_CIRQUE_EDGE_MODEL.version,
    );
}

interface MockAwdbStation {
  triplet: string;
  /** SNWD values in cm at "YYYY-MM-DD HH:00" timestamps. */
  snwdCm?: Array<{ date: string; value: number }>;
  /** WTEQ values in mm at "YYYY-MM-DD HH:00" timestamps. */
  wteqMm?: Array<{ date: string; value: number }>;
}

/** Fixtures below are written in UTC; AWDB reports Utah stations in standard time (UTC-8). */
function toAwdbLocal(values: Array<{ date: string; value: number }> = []) {
  return values.map(({ date, value }) => ({
    date: new Date(Date.parse(`${date.replace(" ", "T")}Z`) - 8 * 3600_000)
      .toISOString()
      .slice(0, 16)
      .replace("T", " "),
    value,
  }));
}

function createAwdbFetcher(
  stations: MockAwdbStation[],
  options?: { fail?: boolean; onRequest?: (url: string) => void },
): FetcherLike {
  return async (input) => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    options?.onRequest?.(urlStr);

    if (!urlStr.startsWith("https://wcc.sc.egov.usda.gov/")) {
      return new Response("Not Found", { status: 404 });
    }
    if (options?.fail) {
      return new Response("Upstream timeout", { status: 503 });
    }

    const requested = (new URL(urlStr).searchParams.get("stationTriplets") ?? "")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    const payload = stations
      .filter((station) => requested.includes(station.triplet.toUpperCase()))
      .map((station) => ({
        stationTriplet: station.triplet,
        data: [
          {
            stationElement: { elementCode: "SNWD", storedUnitCode: "cm" },
            values: toAwdbLocal(station.snwdCm),
          },
          {
            stationElement: { elementCode: "WTEQ", storedUnitCode: "mm" },
            values: toAwdbLocal(station.wteqMm),
          },
        ],
      }));

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

function getScore(sqlite: Database, ledgerId: string) {
  return sqlite
    .query(
      "SELECT observed_snow_cm, observed_swe_mm, cirque_error_cm, within_p10_p90 FROM verification_scores WHERE ledger_id = ?",
    )
    .get(ledgerId) as {
    observed_snow_cm: number;
    observed_swe_mm: number | null;
    cirque_error_cm: number;
    within_p10_p90: number;
  } | null;
}

const WINDOW_START = "2026-12-09T00:00:00.000Z";
const WINDOW_END = "2026-12-10T00:00:00.000Z";
const NOW = new Date("2026-12-11T12:00:00.000Z");

describe("scoreClosedLedgerEntries SNOTEL station selection", () => {
  it("scores Alta mid band against nearest Snowbird instead of lower Atwater reporting 0 cm", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "alta:2026-12-09T00:00:00.000Z:24h:mid";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "alta",
      bandKey: "mid",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    // Alta mid band is 2945 m: Snowbird (2938 m) is 7 m away, Atwater (2667 m) is 278 m away.
    // Atwater has complete telemetry but reports zero accumulation; Snowbird reports 7 cm.
    const fetchImpl = createAwdbFetcher([
      {
        triplet: "1308:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 120 },
          { date: "2026-12-10 00:00", value: 120 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 50 }],
      },
      {
        triplet: "766:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 140 },
          { date: "2026-12-10 00:00", value: 147 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 250 }],
      },
    ]);

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 1, skipped: 0 });
    expect(getScore(sqlite, ledgerId)).toEqual({
      observed_snow_cm: 7,
      observed_swe_mm: 250,
      cirque_error_cm: 3,
      within_p10_p90: 1,
    });
  });

  it("selects the station nearest the band elevation (base picks Atwater, summit picks Snowbird)", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const baseLedgerId = "alta:2026-12-09T00:00:00.000Z:24h:base";
    const summitLedgerId = "alta:2026-12-09T00:00:00.000Z:24h:summit";
    insertLedgerRow(sqlite, {
      id: baseLedgerId,
      resortSlug: "alta",
      bandKey: "base",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    insertLedgerRow(sqlite, {
      id: summitLedgerId,
      resortSlug: "alta",
      bandKey: "summit",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    // Atwater (2667 m) is nearest Alta base (2600 m); Snowbird (2938 m) is nearest summit (3374 m).
    const fetchImpl = createAwdbFetcher([
      {
        triplet: "1308:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 100 },
          { date: "2026-12-10 00:00", value: 103 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 111 }],
      },
      {
        triplet: "766:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 140 },
          { date: "2026-12-10 00:00", value: 149 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 250 }],
      },
    ]);

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 2, skipped: 0 });
    expect(getScore(sqlite, baseLedgerId)).toEqual({
      observed_snow_cm: 3,
      observed_swe_mm: 111,
      cirque_error_cm: 7,
      within_p10_p90: 0,
    });
    expect(getScore(sqlite, summitLedgerId)).toEqual({
      observed_snow_cm: 9,
      observed_swe_mm: 250,
      cirque_error_cm: 1,
      within_p10_p90: 1,
    });
  });

  it("falls back to resort.bands.mid elevation when row.bandKey is not a known band", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "alta:2026-12-09T00:00:00.000Z:24h:unknown";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "alta",
      bandKey: "legendary",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    // Mid elevation 2945 m picks Snowbird over Atwater.
    const fetchImpl = createAwdbFetcher([
      {
        triplet: "1308:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 120 },
          { date: "2026-12-10 00:00", value: 120 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 50 }],
      },
      {
        triplet: "766:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 140 },
          { date: "2026-12-10 00:00", value: 147 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 250 }],
      },
    ]);

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 1, skipped: 0 });
    expect(getScore(sqlite, ledgerId)?.observed_snow_cm).toBe(7);
    expect(getScore(sqlite, ledgerId)?.observed_swe_mm).toBe(250);
  });

  it("scores a single-station resort from its only SNOTEL station", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "snowbird:2026-12-09T00:00:00.000Z:24h:summit";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "snowbird",
      bandKey: "summit",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    const requestedUrls: string[] = [];
    const fetchImpl = createAwdbFetcher(
      [
        {
          triplet: "766:UT:SNTL",
          snwdCm: [
            { date: "2026-12-09 00:00", value: 200 },
            { date: "2026-12-10 00:00", value: 207 },
          ],
          wteqMm: [{ date: "2026-12-10 00:00", value: 230 }],
        },
      ],
      { onRequest: (url) => requestedUrls.push(url) },
    );

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 1, skipped: 0 });
    expect(requestedUrls.length).toBe(1);
    expect(new URL(requestedUrls[0]!).searchParams.get("stationTriplets")).toBe("766:UT:SNTL");
    expect(getScore(sqlite, ledgerId)).toEqual({
      observed_snow_cm: 7,
      observed_swe_mm: 230,
      cirque_error_cm: 3,
      within_p10_p90: 1,
    });
  });

  it("falls through to the next-nearest station when the nearest has missing window telemetry", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "alta:2026-12-09T00:00:00.000Z:24h:mid";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "alta",
      bandKey: "mid",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    // Nearest station (Snowbird) only has data days away; Atwater has valid window depth data.
    const fetchImpl = createAwdbFetcher([
      {
        triplet: "1308:UT:SNTL",
        snwdCm: [
          { date: "2026-12-09 00:00", value: 110 },
          { date: "2026-12-10 00:00", value: 114 },
        ],
        wteqMm: [{ date: "2026-12-10 00:00", value: 120 }],
      },
      {
        triplet: "766:UT:SNTL",
        snwdCm: [
          { date: "2026-12-01 00:00", value: 140 },
          { date: "2026-12-02 00:00", value: 147 },
        ],
        wteqMm: [{ date: "2026-12-02 00:00", value: 250 }],
      },
    ]);

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 1, skipped: 0 });
    expect(getScore(sqlite, ledgerId)).toEqual({
      observed_snow_cm: 4,
      observed_swe_mm: 120,
      cirque_error_cm: 6,
      within_p10_p90: 0,
    });
  });

  it("skips when no station has a valid window depth delta", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "alta:2026-12-09T00:00:00.000Z:24h:mid";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "alta",
      bandKey: "mid",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    // Both stations only have out-of-window telemetry.
    const fetchImpl = createAwdbFetcher([
      {
        triplet: "1308:UT:SNTL",
        snwdCm: [
          { date: "2026-12-01 00:00", value: 120 },
          { date: "2026-12-02 00:00", value: 123 },
        ],
        wteqMm: [{ date: "2026-12-02 00:00", value: 111 }],
      },
      {
        triplet: "766:UT:SNTL",
        snwdCm: [
          { date: "2026-12-01 00:00", value: 140 },
          { date: "2026-12-02 00:00", value: 147 },
        ],
        wteqMm: [{ date: "2026-12-02 00:00", value: 250 }],
      },
    ]);

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 0, skipped: 1 });
    expect(getScore(sqlite, ledgerId)).toBeNull();
  });
});

describe("scoreClosedLedgerEntries Open-Meteo path", () => {
  it("keeps non-SNOTEL resorts on Open-Meteo hourly snowfall with null SWE", async () => {
    const { db: mockDb, sqlite } = createMockD1Database();
    const ledgerId = "chamonix:2026-12-09T00:00:00.000Z:24h:mid";
    insertLedgerRow(sqlite, {
      id: ledgerId,
      resortSlug: "chamonix",
      bandKey: "mid",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });

    const openMeteoUrls: string[] = [];
    let snotelCalls = 0;
    const times = Array.from({ length: 25 }, (_, h) => {
      const dt = new Date(Date.parse(WINDOW_START) + h * 3600_000);
      return dt.toISOString().slice(0, 16);
    });
    const fetchImpl: FetcherLike = async (input) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("https://wcc.sc.egov.usda.gov/")) {
        snotelCalls++;
        return new Response("Not Found", { status: 404 });
      }
      if (!urlStr.startsWith("https://api.open-meteo.com/")) {
        return new Response("Not Found", { status: 404 });
      }
      openMeteoUrls.push(urlStr);
      return new Response(
        JSON.stringify({
          hourly: {
            time: times,
            // 0.75 cm/hour across the 24h window = 18 cm
            snowfall: times.map((_, h) => (h < 24 ? 0.75 : 0)),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await scoreClosedLedgerEntries(
      { DB: mockDb } as Env,
      { now: NOW, fetchImpl },
    );

    expect(result).toEqual({ scored: 1, skipped: 0 });
    expect(snotelCalls).toBe(0);
    expect(openMeteoUrls.length).toBe(1);
    const url = new URL(openMeteoUrls[0]!);
    expect(url.searchParams.get("hourly")).toBe("snowfall");
    expect(url.searchParams.get("timezone")).toBe("UTC");
    expect(Number(url.searchParams.get("latitude"))).toBeCloseTo(45.9237, 3);
    expect(getScore(sqlite, ledgerId)).toEqual({
      observed_snow_cm: 18,
      observed_swe_mm: null,
      cirque_error_cm: -8,
      within_p10_p90: 0,
    });
  });
});

describe("scoreClosedLedgerEntries backlog", () => {
  it("is asked to score more windows per cron run than one run can archive", async () => {
    let maxBatch = 0;
    const refreshed = async () => ({ refreshed: [], failed: [] });
    const deps: ScheduledDeps = {
      refreshFeaturedResorts: refreshed,
      refreshSnotelResorts: refreshed,
      refreshModelOnlyResorts: refreshed,
      scoreClosedLedgerEntries: async (_env, options) => {
        maxBatch = options?.maxBatch ?? 0;
        return { scored: 0, skipped: 0 };
      },
      refreshCaltransChainSnapshot: async () => null,
      refreshCaltransNwsSnapshot: async () => null,
      refreshUdotTravelSnapshots: async () => ({ rtr: null, events: null, nws: null }),
      refreshCdotNwsSnapshot: async () => null,
    };
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, {}, deps);
    // A 24h and a 48h window for every resort
    expect(maxBatch).toBeGreaterThan(RESORTS_CATALOG.length * 2);
  });

  it("does not let a months-old window stretch the observation request", async () => {
    const { db, sqlite } = createMockD1Database();
    insertLedgerRow(sqlite, {
      id: "old",
      resortSlug: "alta",
      bandKey: "mid",
      windowStart: "2026-09-01T00:00:00.000Z",
      windowEnd: "2026-09-02T00:00:00.000Z",
    });
    insertLedgerRow(sqlite, {
      id: "recent",
      resortSlug: "alta",
      bandKey: "mid",
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    const beginDates: Array<string | null> = [];
    const fetchImpl = createAwdbFetcher([], {
      onRequest: (url) => beginDates.push(new URL(url).searchParams.get("beginDate")),
    });
    const result = await scoreClosedLedgerEntries({ DB: db } as Env, { now: NOW, fetchImpl });
    expect(result).toEqual({ scored: 0, skipped: 1 });
    expect(beginDates).toEqual(["2026-12-08"]);
  });
});
