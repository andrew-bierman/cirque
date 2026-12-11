import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { corridors, createUdotProvider } from "../src/services/travel-status";

const now = Date.parse("2026-12-11T21:00:00Z");
const [little, big] = corridors;
const header = ",Location Reference,Roadway,MP Range,County,Direction,Traction Devices Required,Restriction Type";
const littleLine = ",Little Cottonwood Canyon,SR-210,4 - 13,Salt Lake,,No,None";
const bigLine = ',Big Cottonwood Canyon,SR-190,2 - 20,"Salt Lake, Summit",Both Directions,Yes,All Vehicles';
const csv = [header, littleLine, bigLine].join("\r\n");
const canary = { ENVIRONMENT: "development", UDOT_BULLETIN_CANARY: "true" };

function fake(response = csv) {
  const calls: URL[] = [];
  const read: FetcherLike = async input => {
    calls.push(new URL(String(input)));
    return new Response(response);
  };
  return { calls, read };
}

describe("keyless UDOT travel status", () => {
  test("no default upstream requests and no inferred clear, open or inactive result", async () => {
    const { calls, read } = fake();
    const provider = createUdotProvider(read, () => now);
    const data = await provider.read(little!, { ENVIRONMENT: "production", UDOT_BULLETIN_CANARY: "true" });
    expect(calls).toHaveLength(0);
    expect([data.road.status, data.traction.status, data.closure.status, data.alerts.status])
      .toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(data.traction.publishedOrder).toBeNull();
    expect(data.closure.source.url).toContain("cottonwoodcanyons.udot.utah.gov");
    expect(data.road.source.updatedAt).toBeNull();
  });

  test("distinguishes two corridor observations without treating undated bulletin as fresh", async () => {
    const { calls, read } = fake();
    const provider = createUdotProvider(read, () => now);
    const [west, east] = await Promise.all([provider.read(little!, canary), provider.read(big!, canary)]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.hostname).toBe("docs.google.com");
    expect(calls[0]?.searchParams.has("key")).toBe(false);
    expect(west.traction).toMatchObject({
      status: "unknown", reason: "source_timestamp_not_published",
      publishedOrder: { devicesRequired: false }, source: { updatedAt: null },
    });
    expect(east.traction).toMatchObject({
      status: "unknown",
      publishedOrder: { devicesRequired: true, type: "All Vehicles", direction: "Both Directions" },
      source: { updatedAt: null },
    });
  });

  test("rejects duplicate, partial and contradictory published rows", async () => {
    const malformed = [
      [header, littleLine, littleLine].join("\n"),
      littleLine,
      [header, littleLine.replace("No,None", "Yes,None")].join("\n"),
      [header, littleLine.replace("No,None", "No,All Vehicles")].join("\n"),
      [header, bigLine].join("\n"),
    ];
    for (const payload of malformed) {
      const data = await createUdotProvider(fake(payload).read, () => now).read(little!, canary);
      expect(data.traction.reason).toBe("no_unambiguous_match");
      expect(data.traction.publishedOrder).toBeNull();
    }
  });

  test("coalesces reads without leaking canary evidence into production or inventing freshness", async () => {
    const { calls, read } = fake();
    let clock = now;
    const provider = createUdotProvider(read, () => clock);
    await provider.read(little!, canary);
    const production = await provider.read(little!, {});
    expect(production.traction.publishedOrder).toBeNull();
    clock += 60_001;
    const result = await provider.read(little!, canary);
    expect(calls).toHaveLength(2);
    expect(result.traction.source.updatedAt).toBeNull();
    expect(result.checkedAt).not.toBe(production.checkedAt);
  });

  test("serves recognized corridors and returns 404 for unsupported ones", async () => {
    const { calls, read } = fake();
    const app = createApp({ fetchFn: read });
    const path = "/v1/travel/corridors/";
    expect((await app.request(path + "unknown")).status).toBe(404);
    const response = await app.request(path + "little-cottonwood-canyon");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json() as { road: { reason: string }; closure: { status: string } };
    expect(body.road.reason).toBe("no_qualified_keyless_feed");
    expect(body.closure.status).toBe("unknown");
    expect(calls).toHaveLength(0);
  });

  test("degrades to unknown if the public bulletin can't be read", async () => {
    const service = createUdotProvider(async () => new Response("unavailable", { status: 503 }), () => now);
    const data = await service.read(little!, canary);
    expect(data.traction.reason).toBe("feed_unavailable");
    expect(data.traction.publishedOrder).toBeNull();
  });
});
