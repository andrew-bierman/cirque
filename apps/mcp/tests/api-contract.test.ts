/// <reference types="@cloudflare/workers-types" />
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createApp } from "../../api/src/app";
import { clearInMemoryCaches, putCachedAlerts } from "../../api/src/storage/cache";
import { createCirqueServer } from "../src/server";

/** These tools run against the real Cirque API app. Only the third-party feeds are stubbed. */
type Feed = "open-meteo" | "nws" | "snotel";
type Feeds = Partial<Record<Feed, () => Response>>;

const FEED_HOSTS: Record<string, Feed> = {
  "api.open-meteo.com": "open-meteo",
  "api.weather.gov": "nws",
  "wcc.sc.egov.usda.gov": "snotel",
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
      return raw === undefined ? null : { json: async () => JSON.parse(raw) };
    },
    put: async (key: string, value: string) => void store.set(key, value),
  } as never;
}

async function callTool(name: string, args: Record<string, unknown>, feeds: Feeds, bucket = createBucket()) {
  const app = createApp({
    fetchFn: async (input) => {
      const { hostname } = new URL(String(input));
      const feed = FEED_HOSTS[hostname];
      if (!feed) throw new Error(`Unexpected request to ${hostname}`);
      return feeds[feed]?.() ?? new Response("down", { status: 503 });
    },
  });
  const server = createCirqueServer("http://localhost", ((input: URL, init?: RequestInit) =>
    app.fetch(new Request(input, init), { FORECAST_BUCKET: bucket })) as typeof fetch);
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
