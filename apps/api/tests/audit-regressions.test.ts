import { describe, expect, test } from "bun:test";
import { AlertsResponseSchema, ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import { createApp } from "../src/app";
import { corridors } from "../src/services/travel-status";
import { parseUdotTrafficEvents } from "../src/services/travel-udot";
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
