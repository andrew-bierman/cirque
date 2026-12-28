/// <reference types="@cloudflare/workers-types" />
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createApp } from "../../api/src/app";
import { clearInMemoryCaches, putCachedAlerts } from "../../api/src/storage/cache";
import { createCirqueServer } from "../src/server";

/** These tools run against the real Cirque API app. Only the third-party feeds are stubbed. */
type Feed = "open-meteo" | "nws" | "snotel" | "caltrans";
type Feeds = Partial<Record<Feed, (url: URL) => Response>>;

const FEED_HOSTS: Record<string, Feed> = {
  "api.open-meteo.com": "open-meteo",
  "api.weather.gov": "nws",
  "wcc.sc.egov.usda.gov": "snotel",
  "cwwp2.dot.ca.gov": "caltrans",
};
const NOW = Date.UTC(2026, 11, 19, 12);
const HOUR_MS = 3_600_000;
const iso = (hours: number) => new Date(NOW + hours * HOUR_MS).toISOString();
const NOT_ALL_CLEAR = /not an all-clear/i;

beforeEach(() => {
  clearInMemoryCaches();
  setSystemTime(NOW);
});
afterEach(() => {
  clearInMemoryCaches();
  setSystemTime();
});

function createBucket() {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => {
      const raw = store.get(key);
      return raw === undefined
        ? null
        : {
            size: new TextEncoder().encode(raw).byteLength,
            uploaded: new Date(Date.now()),
            json: async () => JSON.parse(raw),
          };
    },
    put: async (key: string, value: string) => void store.set(key, value),
  } as never;
}

async function callTool(name: string, args: Record<string, unknown>, feeds: Feeds, bucket = createBucket(), db?: D1Database) {
  const app = createApp({
    fetchFn: async (input) => {
      const url = new URL(String(input));
      const feed = FEED_HOSTS[url.hostname];
      if (!feed) throw new Error(`Unexpected request to ${url.hostname}`);
      return feeds[feed]?.(url) ?? new Response("down", { status: 503 });
    },
  });
  const server = createCirqueServer("http://localhost", ((input: URL, init?: RequestInit) =>
    app.fetch(new Request(input, init), { FORECAST_BUCKET: bucket, DB: db })) as typeof fetch);
  const client = new Client({ name: "cirque-api-contract", version: "0.1.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError ?? false,
      content: result.structuredContent as {
        data?: Record<string, unknown>;
        note?: string;
        reason?: string;
      },
    };
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

const NWS_FAILURES: Array<[string, () => Response]> = [
  ["HTTP 500", () => new Response("down", { status: 500 })],
  [
    "a timeout",
    () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    },
  ],
  ["bad JSON", () => new Response('{"features":[')],
];

test.each(NWS_FAILURES)("alerts tool never sounds like an all-clear when NWS answers with %s", async (_, nws) => {
  const nothingSaved = await callTool("get_resort_alerts", { resort: "alta" }, { nws });
  expect(nothingSaved.content.data).toMatchObject({ status: "unavailable", alerts: [] });
  expect(nothingSaved.content.note).toMatch(NOT_ALL_CLEAR);

  const bucket = createBucket();
  const alert = (id: string, expiresAt: string) => ({
    id,
    event: "Winter Storm Warning",
    severity: "severe" as const,
    headline: id,
    description: "",
    startsAt: iso(-1),
    expiresAt,
    source: "NWS",
  });
  await putCachedAlerts({ FORECAST_BUCKET: bucket }, "alta", {
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    alerts: [alert("expired", iso(1)), alert("active", iso(9))],
    updatedAt: iso(0),
  });
  setSystemTime(NOW + 3 * HOUR_MS);
  const saved = await callTool("get_resort_alerts", { resort: "alta" }, { nws }, bucket);
  expect(saved.content.data).toMatchObject({
    status: "unavailable",
    updatedAt: iso(0),
    alerts: [{ id: "active" }],
  });
  expect(saved.content.data?.alerts).toHaveLength(1);
  expect(saved.content.note).toMatch(NOT_ALL_CLEAR);
});

test("alerts tool separates a real all-clear from a resort nobody covers", async () => {
  const feeds = { nws: () => Response.json({ features: [] }) };
  const clear = await callTool("get_resort_alerts", { resort: "alta" }, feeds);
  expect(clear.content.data).toMatchObject({ status: "current", alerts: [] });
  expect(clear.content.note).toBeUndefined();

  const niseko = await callTool("get_resort_alerts", { resort: "niseko" }, feeds);
  expect(niseko.content.data).toMatchObject({ status: "not_covered", alerts: [] });
  expect(niseko.content.note).toMatch(NOT_ALL_CLEAR);
});

test.each([
  ["get_resort_forecast", { resort: "alta" }],
  ["get_point_forecast", { lat: 40.59, lon: -111.64 }],
  ["compare_resorts", { slugs: "alta,snowbird" }],
  ["get_snow_dashboard", {}],
])("%s reports an outage instead of a forecast", async (name, args) => {
  const { isError, content } = await callTool(name, args, {});
  expect(isError).toBe(true);
  expect(content.reason).toBe("forecast_unavailable");
  expect(content.data).toBeUndefined();
});

/** 1 mm of cold precipitation every hour from every model. */
function snowyModels(): Response {
  const hours = 72;
  const fill = (value: number) => Array.from({ length: hours }, () => value);
  return Response.json({
    elevation: 2900,
    utc_offset_seconds: 0,
    hourly: {
      time: Array.from({ length: hours }, (_, h) => new Date(Date.now() + h * HOUR_MS).toISOString().slice(0, 16)),
      temperature_2m: fill(-8),
      relative_humidity_2m: fill(85),
      precipitation: fill(1),
      wind_speed_10m: fill(16),
    },
  });
}

test("every forecast tool says when Alta's forecast is old", async () => {
  const bucket = createBucket();
  await callTool("get_resort_forecast", { resort: "alta" }, { "open-meteo": snowyModels }, bucket);
  setSystemTime(NOW + 5 * HOUR_MS);

  const forecast = await callTool("get_resort_forecast", { resort: "alta" }, {}, bucket);
  expect(forecast.content.data?.provenance).toMatchObject({ cacheStatus: "stale", generatedAt: iso(0) });
  expect(forecast.content.note).toMatch(/last real forecast/);

  const old = { slug: "alta", stale: true, generatedAt: iso(0) };
  const slugs = "alta,snowbird";
  for (const [name, args, list] of [
    ["compare_resorts", { slugs }, "results"],
    ["get_snow_dashboard", { slugs }, "leaders"],
    ["evaluate_powder_alerts", { slugs, rules: [{ minSnow24hCm: 1, minPowderScore: 0 }] }, "matches"],
  ] as const) {
    const { content } = await callTool(name, args, {}, bucket);
    expect(content.data?.[list]).toMatchObject([old]);
    expect(content.data?.unavailableSlugs).toEqual(["snowbird"]);
    expect(content.note).toMatch(/last real forecast/);
  }

  const noMatch = await callTool(
    "evaluate_powder_alerts",
    { slugs, rules: [{ minSnow24hCm: 200, minPowderScore: 0 }] },
    {},
    bucket,
  );
  expect(noMatch.content.data).toMatchObject({ matches: [], staleSlugs: ["alta"], unavailableSlugs: ["snowbird"] });
  expect(noMatch.content.note).toMatch(/last real forecast/);
});

test("current forecasts carry no warning about age", async () => {
  const feeds = { "open-meteo": snowyModels };
  for (const [name, args] of [
    ["get_resort_forecast", { resort: "alta" }],
    ["compare_resorts", { slugs: "alta" }],
    ["evaluate_powder_alerts", { slugs: "alta", rules: [{ minSnow24hCm: 1, minPowderScore: 0 }] }],
  ] as const) {
    const { content } = await callTool(name, args, feeds);
    expect(content.data).toBeDefined();
    expect(content.note).toBeUndefined();
  }
});

test("observations tool turns unreported values into null and names silent stations", async () => {
  const { content } = await callTool("get_resort_observations", { resort: "alta" }, {
    snotel: () =>
      Response.json([
        {
          stationTriplet: "766:UT:SNTL",
          data: [{ stationElement: { elementCode: "SNWD" }, values: [{ date: iso(-1), value: 80 }] }],
        },
      ]),
  });
  expect(content.data?.stations).toMatchObject([
    { stationId: "766:UT:SNTL", snowDepthCm: 203.2, snow24hCm: null, tempC: null, sweMm: null },
  ]);
  expect(content.data?.unavailableStations).toHaveLength(1);
});

test("track record tool passes on the result and what it was compared with", async () => {
  // Rows as D1 returns them: issued at, low, expected, high, fallen
  const rows = Array.from({ length: 6 }, (_, day) => [
    new Date(Date.UTC(2026, 11, 27 + day, 21)).toISOString(), 5, 10, 20, day === 0 ? 40 : 12,
  ]);
  const db = { prepare: () => ({ bind: () => ({ raw: async () => rows }) }) } as unknown as D1Database;
  const { isError, content } = await callTool("get_resort_track_record", { resort: "niseko" }, {}, undefined, db);
  expect(isError).toBe(false);
  expect(content.data).toMatchObject({
    truth: "model_analysis",
    truthNote: expect.stringContaining("It is not a measurement."),
    headline: "5 of 6 snow days landed in the forecast range.",
    score: { snowDays: 6, inRange: 5 },
  });
  expect(content.data?.days).toHaveLength(6);
});

test("track record tool reports an unreadable record, not an empty one", async () => {
  const { isError, content } = await callTool("get_resort_track_record", { resort: "alta" }, {});
  expect(isError).toBe(true);
  expect(content.reason).toBe("track_record_unavailable");
  expect(content.data).toBeUndefined();
});

test("travel corridor tools list all corridors and surface NWS alerts without implying an all-clear", async () => {
  const listed = await callTool("list_travel_corridors", {}, {});
  expect(listed.isError).toBe(false);
  const corridorIds = (listed.content.data?.corridors as Array<{ id: string }> | undefined)?.map((c) => c.id);
  expect(corridorIds).toEqual([
    "donner-pass-i80",
    "little-cottonwood-canyon",
    "big-cottonwood-canyon",
    "i-70-vail-pass",
  ]);

  const activeFeeds: Feeds = {
    nws: (url) =>
      Response.json({
        updated: iso(0),
        features: [
          {
            properties: {
              id: `urn:oid:mcp:${url.searchParams.get("zone")}`,
              headline: `Winter Storm Warning (${url.searchParams.get("zone")})`,
              sent: iso(-1),
              expires: iso(6),
            },
          },
        ],
      }),
    caltrans: () => Response.json({ data: [] }),
  };

  const vail = await callTool("get_travel_corridor", { corridor: "i-70-vail-pass" }, activeFeeds);
  expect(vail.isError).toBe(false);
  expect(vail.content.data?.alerts).toMatchObject({
    status: "reported",
    items: [{ message: "Winter Storm Warning (COZ034)" }],
  });
  expect(vail.content.data?.road).toMatchObject({
    status: "unknown",
    reason: expect.stringMatching(/not clear or open/i),
  });

  const donner = await callTool("get_travel_corridor", { corridor: "donner-pass-i80" }, activeFeeds);
  expect(donner.isError).toBe(false);
  expect(donner.content.data?.alerts).toMatchObject({
    status: "reported",
    items: [{ message: "Winter Storm Warning (CAZ072,CAZ133)" }],
  });

  const emptyDonner = await callTool(
    "get_travel_corridor",
    { corridor: "donner-pass-i80" },
    { nws: () => Response.json({ updated: iso(0), features: [] }), caltrans: () => Response.json({ data: [] }) },
  );
  expect(emptyDonner.isError).toBe(false);
  expect(emptyDonner.content.data?.alerts).toMatchObject({
    status: "unknown",
    reason: expect.stringMatching(/not confirmed clear/i),
  });
});
