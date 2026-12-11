import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { CALTRANS_CHAIN_FEED, CALTRANS_CHAIN_SNAPSHOT, createCaltransProvider } from "../src/services/travel-caltrans";
import { corridors, createUdotProvider } from "../src/services/travel-status";

const now = Date.parse("2026-12-11T21:00:00Z");
const little = corridors.find(({ id }) => id === "little-cottonwood-canyon");
const big = corridors.find(({ id }) => id === "big-cottonwood-canyon");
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

describe("Caltrans keyless Donner chain checkpoints", () => {
  const donner = corridors.find(({ id }) => id === "donner-pass-i80")!;
  const local = { ENVIRONMENT: "development", CALTRANS_CHAIN_CANARY: "true" };
  const fixture = (code: string, time = "12:59:00", override = {}) => ({
    cc: {
      index: "3-PLA-80-69.22-E-190",
      location: { district: "3", route: "I-80", direction: "East", milepost: "170.57" },
      inService: "true",
      recordTimestamp: { recordDate: "2026-12-11", recordTime: time },
      statusData: { status: code, statusTimestamp: { statusDate: "2026-12-10", statusTime: "10:00:00" } },
      ...override,
    },
  });

  test("read-only keyed-by-corridor snapshot lookup, never external fanout in production", async () => {
    const calls: string[] = [];
    const upstream: FetcherLike = async () => { throw new Error("Unexpected external fetch"); };
    const bucket = {
      get: async (key: string) => {
        calls.push(key);
        return { size: 500, json: async () => ({ data: [fixture("R-2")] }) };
      },
    } as unknown as R2Bucket;
    const provider = createCaltransProvider(upstream, () => now);
    const noSnapshot = await provider.read(donner, { ENVIRONMENT: "production", CALTRANS_CHAIN_CANARY: "true" });
    expect(noSnapshot.traction.status).toBe("unknown");
    const result = await provider.read(donner, { ENVIRONMENT: "production", FORECAST_BUCKET: bucket });
    expect(calls).toEqual([CALTRANS_CHAIN_SNAPSHOT]);
    expect(result.traction.status).toBe("required");
    expect(result.traction.scope).toBe("sampled_checkpoints_only");
    expect(result.traction.checkpoints?.[0]).toMatchObject({
      direction: "East", milepost: 170.57, code: "R-2", updatedAt: "2026-12-11T20:59:00.000Z",
      statusChangedAt: "2026-12-10T18:00:00.000Z", fresh: true,
    });
    expect(result.closure.status).toBe("unknown");
  });

  test("fresh R-0 never clears the corridor; stale, future and out-of-scope rows don't activate", async () => {
    const calls: URL[] = [];
    const provider = createCaltransProvider(async url => {
      calls.push(new URL(String(url)));
      return Response.json({ data: [
        fixture("R-0"),
        fixture("R-3", "13:03:00", {
          index: "3-PLA-80-69.01-W-202",
          location: { district: "3", route: "I-80", direction: "West", milepost: "170.37" },
        }),
        fixture("R-2", "12:30:00", {
          index: "3-NEV-80-R009R-E-191",
          location: { district: "3", route: "I-80", direction: "East", milepost: "180.12" },
        }),
        fixture("R-3", "12:59:00", { index: "unrelated-I-80" }),
      ] });
    }, () => now);
    const app = await provider.read(donner, local);
    expect(calls.map(String)).toEqual([CALTRANS_CHAIN_FEED]);
    expect(app.traction.status).toBe("unknown");
    expect(app.traction.checkpoints?.map(x => x.fresh)).toEqual([false, true, false]);
    expect(app.closure.status).toBe("unknown");
  });

  test("conflicting duplicate indexes fail closed, and RC is not interpreted as a closure", async () => {
    const provider = createCaltransProvider(async () => Response.json({
      data: [
        fixture("R-2"), fixture("R-0"),
        fixture("RC", "12:59:00", {
          index: "3-PLA-80-69.01-W-202",
          location: { district: "3", route: "I-80", direction: "West", milepost: "170.37" },
        }),
      ],
    }), () => now);
    const result = await provider.read(donner, local);
    expect(result.traction.checkpoints?.map(x => x.code)).toEqual(["RC"]);
    expect(result.traction.status).toBe("unknown");
    expect(result.closure.status).toBe("unknown");
  });
});
