import { describe, expect, test } from "bun:test";
import { AlertsResponseSchema, ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import { createApp } from "../src/app";
import { parseDashboardLimit } from "../src/routes/dashboard";
import { parseDecimalNumber } from "../src/routes/query-number";
import { corridors } from "../src/services/travel-status";
import { parseUdotTrafficEvents } from "../src/services/travel-udot";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { archiveForecastLedger, clearInMemoryCaches, putCachedAlerts } from "../src/storage/cache";
import type { Env } from "../src/types";

const little = corridors.find(({ id }) => id === "little-cottonwood-canyon")!;
const now = Date.parse("2026-12-19T22:00:00Z");

function udotEvents(attributes: Record<string, unknown>) {
  const payload = {
    features: [
      {
        attributes: {
          OBJECTID: 1,
          RoadwayName: "SR-210",
          Location: "SR-210 Little Cottonwood Canyon",
          Direction: "Both",
          IsFullClosure: 0,
          LastUpdated: "12/19/2026 03:00 PM",
          EndTime: null,
          ...attributes,
        },
      },
    ],
  };
  return parseUdotTrafficEvents(payload, little, now);
}

describe("UDOT events do not overstate restrictions", () => {
  test.each([
    "Shoulder closed for maintenance",
    "Right lane closed near the mouth of the canyon",
    "Ramp closure for paving",
  ])("partial closure is not a road closure: %s", (Description) => {
    const result = udotEvents({ Description });
    expect(result.closures).toEqual([]);
    expect(result.alerts).toHaveLength(1);
  });

  test("road and all-lane closures are still closures", () => {
    expect(udotEvents({ Description: "All lanes closed" }).closures).toHaveLength(1);
    expect(udotEvents({ Description: "Road closed, shoulder closed" }).closures).toHaveLength(1);
    expect(udotEvents({ Description: "Lane closed", IsFullClosure: 1 }).closures).toHaveLength(1);
  });

  test("an event that has not started is announced but not applied", () => {
    const result = udotEvents({
      Description: "Road closed for avalanche control, traction law in effect",
      IsFullClosure: 1,
      StartTime: "12/20/2026 06:00 AM",
    });
    expect(result.closures).toEqual([]);
    expect(result.tractionOrder).toBeNull();
    expect(result.alerts).toHaveLength(1);
  });

  test.each(["Traction law is no longer in effect", "Traction law has ended"])(
    "%s does not require devices",
    (Description) => {
      expect(udotEvents({ Description }).tractionOrder).toBeNull();
    },
  );
});

test("synthetic fallback forecasts are never archived to the verification ledger", async () => {
  let queries = 0;
  const env: Env = {
    DB: {
      prepare: () => {
        queries++;
        throw new Error("unreachable");
      },
    } as unknown as D1Database,
  };
  const fallback = buildFallbackForecast(getResortBySlug("alta")!, {});
  expect(ForecastResponseSchema.parse(fallback).provenance.cacheStatus).toBe("fallback");
  await archiveForecastLedger(env, fallback, "cirque-test");
  expect(queries).toBe(0);
});

test.each([
  ["HTTP 503", async () => new Response("down", { status: 503 })],
  [
    "network error",
    async () => {
      throw new Error("timeout");
    },
  ],
])("alerts refresh keeps the cached warning on %s", async (_label, fetchFn) => {
  clearInMemoryCaches();
  const nowIso = new Date().toISOString();
  await putCachedAlerts(
    {},
    "alta",
    AlertsResponseSchema.parse({
      resortSlug: "alta",
      resortName: "Alta",
      updatedAt: nowIso,
      alerts: [
        {
          id: "cached",
          event: "Winter Storm Warning",
          severity: "severe",
          headline: "Winter Storm Warning",
          description: "",
          startsAt: nowIso,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          source: "NWS",
        },
      ],
    }),
  );
  const res = await createApp({ fetchFn }).request("/v1/resorts/alta/alerts?refresh=true");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(AlertsResponseSchema.parse(await res.json()).alerts.map((a) => a.id)).toEqual(["cached"]);
  clearInMemoryCaches();
});

describe("search errors are never edge-cached", () => {
  test("an over-long query is a 400 that carries no public Cache-Control", async () => {
    const res = await createApp().request(`/v1/resorts/search?q=${"a".repeat(101)}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control") ?? "").not.toContain("public");
  });
});

describe("geocoding junk never costs the valid global matches", () => {
  test("non-object entries are skipped and a blank admin1 falls back to the country", async () => {
    const fetchFn: FetcherLike = async () =>
      Response.json({
        results: [
          null,
          "Hintertux",
          {
            name: "Hintertux",
            latitude: 47.11,
            longitude: 11.86,
            elevation: 1500,
            country_code: "AT",
            admin1: "",
            country: "Austria",
            timezone: "Europe/Vienna",
          },
        ],
      });
    const res = await createApp({ fetchFn }).request("/v1/resorts/search?q=hintertux");
    expect(res.status).toBe(200);
    // One malformed entry used to throw out of the loop and degrade the whole answer to curated-only.
    expect(res.headers.get("Cache-Control")).toContain("public");
    const results = (await res.json()) as Array<{ isCurated: boolean; name: string; region: string; country: string }>;
    const global = results.filter((result) => !result.isCurated);
    expect(global).toHaveLength(1);
    expect(global[0]).toMatchObject({ name: "Hintertux", region: "Austria", country: "AT" });
  });
});

describe("weather alerts always carry readable timestamps", () => {
  test("an unreadable onset or expiry falls back instead of making an alert that cannot expire", async () => {
    clearInMemoryCaches();
    const now = Date.now();
    const fetchFn: FetcherLike = async () =>
      Response.json({
        features: [
          {
            properties: {
              id: "unreadable-times",
              event: "Winter Storm Warning",
              severity: "Severe",
              onset: "not-a-date",
              ends: "whenever",
            },
          },
          {
            properties: {
              id: "readable-times",
              event: "Winter Weather Advisory",
              severity: "Minor",
              onset: new Date(now).toISOString(),
              ends: new Date(now + 3_600_000).toISOString(),
            },
          },
        ],
      });
    const res = await createApp({ fetchFn }).request("/v1/resorts/alta/alerts?refresh=true");
    expect(res.status).toBe(200);
    const { alerts } = AlertsResponseSchema.parse(await res.json());
    expect(alerts.map((alert) => alert.id)).toEqual(["unreadable-times", "readable-times"]);
    for (const alert of alerts) {
      expect(Number.isFinite(Date.parse(alert.startsAt))).toBe(true);
      expect(Number.isFinite(Date.parse(alert.expiresAt))).toBe(true);
    }
    clearInMemoryCaches();
  });

  test("a stored alert whose expiry cannot be read is not listed as active", async () => {
    clearInMemoryCaches();
    const nowIso = new Date().toISOString();
    await putCachedAlerts(
      {},
      "alta",
      AlertsResponseSchema.parse({
        resortSlug: "alta",
        resortName: "Alta",
        updatedAt: nowIso,
        status: "current",
        alerts: [
          {
            id: "unreadable-expiry",
            event: "Winter Storm Warning",
            severity: "severe",
            headline: "Winter Storm Warning",
            description: "",
            startsAt: nowIso,
            expiresAt: "whenever",
            source: "NWS",
          },
        ],
      }),
    );
    const res = await createApp().request("/v1/resorts/alta/alerts");
    expect(res.status).toBe(200);
    expect(AlertsResponseSchema.parse(await res.json()).alerts).toEqual([]);
    clearInMemoryCaches();
  });
});

describe("GET /v1/resorts continent filter", () => {
  test.each(["__proto__", "constructor", "Constructor"])(
    "an inherited Object property name (%s) is an unknown continent, not a filter",
    async (continent) => {
      const app = createApp();
      const res = await app.request(`/v1/resorts?continent=${continent}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    },
  );

  test("known continents still filter", async () => {
    const app = createApp();
    const res = await app.request("/v1/resorts?continent=japan");
    const resorts = (await res.json()) as Array<{ country: string }>;
    expect(resorts.length).toBeGreaterThan(0);
    expect(resorts.every((resort) => resort.country === "JP")).toBe(true);
  });
});

describe("numeric query parameters are decimal only", () => {
  // Number("0x10") is 16 and Number("0b11") is 3: a client typo became a plausible value
  test.each(["0x10", "0b11", "0o7"])("point forecast rejects %s as lat, lon and elevationM", async (raw) => {
    const app = createApp();
    expect((await app.request(`/v1/forecast/point?lat=${raw}&lon=1`)).status).toBe(400);
    expect((await app.request(`/v1/forecast/point?lat=1&lon=${raw}`)).status).toBe(400);
    expect((await app.request(`/v1/forecast/point?lat=1&lon=1&elevationM=${raw}`)).status).toBe(400);
  });

  test("the ledger rejects a non-decimal limit", async () => {
    const res = await createApp().request("/v1/accuracy/ledger?limit=0x10");
    expect(res.status).toBe(400);
  });

  test("the dashboard falls back to its default limit instead of reading hex", () => {
    expect(parseDashboardLimit("0x1")).toBe(20);
    expect(parseDashboardLimit("0b1")).toBe(20);
    expect(parseDashboardLimit("3")).toBe(3);
    expect(parseDashboardLimit(" 4 ")).toBe(4);
    expect(parseDashboardLimit(5)).toBe(5);
  });

  test("parseDecimalNumber accepts ordinary decimals and exponents only", () => {
    for (const [raw, expected] of [
      ["5", 5],
      [" 5 ", 5],
      ["-0.5", -0.5],
      ["+3", 3],
      [".5", 0.5],
      ["1e1", 10],
      ["2.4E3", 2400],
      [7, 7],
    ] as const) {
      expect(parseDecimalNumber(raw)).toBe(expected);
    }
    for (const raw of ["0x10", "0b11", "0o7", "1_0", "Infinity", "NaN", "", "  ", "1,5", "5px"]) {
      expect(parseDecimalNumber(raw)).toBeNaN();
    }
    expect(parseDecimalNumber(Number.POSITIVE_INFINITY)).toBeNaN();
  });
});

test("archiveForecastLedger attributes 24h and 48h rows to their respective edge model versions", async () => {
  const { Database } = await import("bun:sqlite");
  const { readFileSync } = await import("node:fs");
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  sqlite.exec(
    readFileSync(new URL("../migrations/0002_verification_ledger.sql", import.meta.url), "utf8"),
  );
  const mockDb = {
    prepare: (sql: string) => {
      const bindArgs = (args: unknown[]) => ({
        raw: async () => sqlite.query(sql).values(...(args as never[])),
        all: async () => ({ results: sqlite.query(sql).all(...(args as never[])) }),
        first: async () => sqlite.query(sql).get(...(args as never[])) ?? null,
        run: async () => {
          const result = sqlite.query(sql).run(...(args as never[]));
          return { success: true, meta: { changes: result.changes } };
        },
      });
      return { bind: (...args: unknown[]) => bindArgs(args), ...bindArgs([]) };
    },
  } as unknown as D1Database;

  const forecast = buildFallbackForecast(getResortBySlug("alta")!, {});
  forecast.provenance.cacheStatus = "live";
  await archiveForecastLedger(
    { DB: mockDb } as Env,
    forecast,
    "cirque-3.0-conus",
    "cirque-3.1-conus-mh",
  );

  const rows = sqlite
    .query("SELECT horizon_hours, edge_model_version FROM forecast_ledger ORDER BY horizon_hours")
    .all() as Array<{ horizon_hours: number; edge_model_version: string }>;
  expect(rows).toEqual([
    { horizon_hours: 24, edge_model_version: "cirque-3.0-conus" },
    { horizon_hours: 48, edge_model_version: "cirque-3.1-conus-mh" },
  ]);
});
