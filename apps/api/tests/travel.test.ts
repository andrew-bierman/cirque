import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import {
  FORECAST_REFRESH_CRON,
  TRAVEL_REFRESH_CRON,
  runScheduled,
  type ScheduledDeps,
} from "../src/scheduled";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import {
  CALTRANS_CHAIN_FEED,
  CALTRANS_CHAIN_SNAPSHOT,
  CALTRANS_NWS_SNAPSHOT,
  NWS_DONNER_ALERTS_FEED,
  createCaltransProvider,
  refreshCaltransChainSnapshot,
} from "../src/services/travel-caltrans";
import {
  CDOT_NWS_SNAPSHOT,
  NWS_COZ034_ALERTS_FEED,
  corridors,
  createCdotProvider,
  createUdotProvider,
  type TravelResult,
} from "../src/services/travel-status";

const now = Date.parse("2026-12-11T21:00:00Z");
const little = corridors.find(({ id }) => id === "little-cottonwood-canyon");
const big = corridors.find(({ id }) => id === "big-cottonwood-canyon");
const header =
  ",Location Reference,Roadway,MP Range,County,Direction,Traction Devices Required,Restriction Type";
const littleLine = ",Little Cottonwood Canyon,SR-210,4 - 13,Salt Lake,,No,None";
const bigLine =
  ',Big Cottonwood Canyon,SR-190,2 - 20,"Salt Lake, Summit",Both Directions,Yes,All Vehicles';
const csv = [header, littleLine, bigLine].join("\r\n");
const canary = { ENVIRONMENT: "development", UDOT_BULLETIN_CANARY: "true" };

function fake(response = csv) {
  const calls: URL[] = [];
  const read: FetcherLike = async (input) => {
    calls.push(new URL(String(input)));
    return new Response(response);
  };
  return { calls, read };
}

describe("keyless UDOT travel status", () => {
  test("no default upstream requests and no inferred clear, open or inactive result", async () => {
    const { calls, read } = fake();
    const provider = createUdotProvider(read, () => now);
    const data = await provider.read(little!, {
      ENVIRONMENT: "production",
      UDOT_BULLETIN_CANARY: "true",
    });
    expect(calls).toHaveLength(0);
    expect([
      data.road.status,
      data.traction.status,
      data.closure.status,
      data.alerts.status,
    ]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(data.traction.publishedOrder).toBeNull();
    expect(data.closure.source.url).toContain(
      "cottonwoodcanyons.udot.utah.gov",
    );
    expect(data.road.source.updatedAt).toBeNull();
  });

  test("distinguishes two corridor observations without treating undated bulletin as fresh", async () => {
    const { calls, read } = fake();
    const provider = createUdotProvider(read, () => now);
    const [west, east] = await Promise.all([
      provider.read(little!, canary),
      provider.read(big!, canary),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.hostname).toBe("docs.google.com");
    expect(calls[0]?.searchParams.has("key")).toBe(false);
    expect(west.traction).toMatchObject({
      status: "unknown",
      reason: "source_timestamp_not_published",
      publishedOrder: { devicesRequired: false },
      source: { updatedAt: null },
    });
    expect(east.traction).toMatchObject({
      status: "unknown",
      publishedOrder: {
        devicesRequired: true,
        type: "All Vehicles",
        direction: "Both Directions",
      },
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
      const data = await createUdotProvider(fake(payload).read, () => now).read(
        little!,
        canary,
      );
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
    const body = (await response.json()) as {
      road: { reason: string };
      closure: { status: string };
    };
    expect(body.road.reason).toBe("no_qualified_keyless_feed");
    expect(body.closure.status).toBe("unknown");
    expect(calls).toHaveLength(0);
  });

  test("degrades to unknown if the public bulletin can't be read", async () => {
    const service = createUdotProvider(
      async () => new Response("unavailable", { status: 503 }),
      () => now,
    );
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
      location: {
        district: "3",
        route: "I-80",
        direction: "East",
        milepost: "170.57",
      },
      inService: "true",
      recordTimestamp: { recordDate: "2026-12-11", recordTime: time },
      statusData: {
        status: code,
        statusTimestamp: { statusDate: "2026-12-10", statusTime: "10:00:00" },
      },
      ...override,
    },
  });

  test("serves the Donner snapshot through the API and fails closed without upstream reads", async () => {
    const upstreamCalls: string[] = [];
    const bucketReads: string[] = [];
    const snapshotKey = "travel/caltrans/d3-chain-controls.json";
    let snapshot: string | null = null;
    const bucket = {
      async get(key: string) {
        bucketReads.push(key);
        if (key !== snapshotKey || snapshot === null) return null;
        const body = new Response(snapshot);
        return {
          size: new TextEncoder().encode(snapshot).byteLength,
          json: () => body.json(),
        };
      },
    } as unknown as R2Bucket;

    // The route captures its clock at app creation. Keep the fixture independent of the test date.
    const app = (() => {
      const originalNow = Date.now;
      try {
        Date.now = () => now;
        return createApp({
          fetchFn: async (input) => {
            upstreamCalls.push(String(input));
            return new Response(null, { status: 503 });
          },
        });
      } finally {
        Date.now = originalNow;
      }
    })();

    async function read() {
      const response = await app.request(
        "/v1/travel/corridors/donner-pass-i80",
        undefined,
        {
          ENVIRONMENT: "production",
          CALTRANS_CHAIN_CANARY: "true",
          FORECAST_BUCKET: bucket,
        },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const result = (await response.json()) as TravelResult;
      expect(result.corridor.id).toBe("donner-pass-i80");
      expect(result.checkedAt).toBe("2026-12-11T21:00:00.000Z");
      expect(
        [result.road, result.closure, result.alerts].map((section) => [
          section.status,
          section.source.updatedAt,
        ]),
      ).toEqual([
        ["unknown", null],
        ["unknown", null],
        ["unknown", null],
      ]);
      return result.traction;
    }

    for (const unavailable of [
      null,
      "{invalid json",
      " ".repeat(512 * 1024 + 1),
    ]) {
      snapshot = unavailable;
      expect(await read()).toMatchObject({
        status: "unknown",
        checkpoints: [],
        source: { updatedAt: null },
        reason: "no_qualified_snapshot_or_match",
      });
    }

    snapshot = JSON.stringify({
      data: [
        fixture("R-2"),
        fixture("R-0", "12:59:00", {
          index: "3-PLA-80-69.01-W-202",
          location: {
            district: "3",
            route: "I-80",
            direction: "West",
            milepost: "170.37",
          },
        }),
      ],
    });
    const fresh = await read();
    expect(fresh).toMatchObject({
      status: "required",
      scope: "sampled_checkpoints_only",
      publishedOrder: null,
      source: {
        url: CALTRANS_CHAIN_FEED,
        updatedAt: "2026-12-11T20:59:00.000Z",
      },
    });
    expect(fresh.checkpoints).toHaveLength(2);
    expect(fresh.checkpoints).toContainEqual(
      expect.objectContaining({
        direction: "East",
        milepost: 170.57,
        code: "R-2",
        updatedAt: "2026-12-11T20:59:00.000Z",
        statusChangedAt: "2026-12-10T18:00:00.000Z",
        fresh: true,
      }),
    );
    expect(fresh.checkpoints).toContainEqual(
      expect.objectContaining({
        direction: "West",
        milepost: 170.37,
        code: "R-0",
        fresh: true,
      }),
    );

    snapshot = JSON.stringify({ data: [fixture("R-2", "12:54:59")] });
    const stale = await read();
    expect(stale).toMatchObject({
      status: "unknown",
      source: { updatedAt: null },
      reason: "stale_or_unverifiable_snapshot",
      checkpoints: [
        {
          direction: "East",
          updatedAt: "2026-12-11T20:54:59.000Z",
          fresh: false,
        },
      ],
    });
    expect(bucketReads).toEqual(
      Array.from({ length: 5 }, () => [snapshotKey, CALTRANS_NWS_SNAPSHOT]).flat(),
    );
    expect(upstreamCalls).toEqual([]);
  });

  test("fresh R-0 never clears the corridor; stale, future and out-of-scope rows don't activate", async () => {
    const calls: URL[] = [];
    const provider = createCaltransProvider(
      async (url) => {
        calls.push(new URL(String(url)));
        return Response.json({
          data: [
            fixture("R-0"),
            fixture("R-3", "13:03:00", {
              index: "3-PLA-80-69.01-W-202",
              location: {
                district: "3",
                route: "I-80",
                direction: "West",
                milepost: "170.37",
              },
            }),
            fixture("R-2", "12:30:00", {
              index: "3-NEV-80-R009R-E-191",
              location: {
                district: "3",
                route: "I-80",
                direction: "East",
                milepost: "180.12",
              },
            }),
            fixture("R-3", "12:59:00", { index: "unrelated-I-80" }),
          ],
        });
      },
      () => now,
    );
    const app = await provider.read(donner, local);
    expect(calls.map(String)).toEqual([CALTRANS_CHAIN_FEED]);
    expect(app.traction.status).toBe("unknown");
    expect(app.traction.checkpoints?.map((x) => x.fresh)).toEqual([
      false,
      true,
      false,
    ]);
    expect(app.closure.status).toBe("unknown");
  });

  test("conflicting duplicate indexes fail closed, and RC is not interpreted as a closure", async () => {
    const provider = createCaltransProvider(
      async () =>
        Response.json({
          data: [
            fixture("R-2"),
            fixture("R-0"),
            fixture("RC", "12:59:00", {
              index: "3-PLA-80-69.01-W-202",
              location: {
                district: "3",
                route: "I-80",
                direction: "West",
                milepost: "170.37",
              },
            }),
          ],
        }),
      () => now,
    );
    const result = await provider.read(donner, local);
    expect(result.traction.checkpoints?.map((x) => x.code)).toEqual(["RC"]);
    expect(result.traction.status).toBe("unknown");
    expect(result.closure.status).toBe("unknown");
  });

  test("lists all supported corridors including i-70-vail-pass and serves i-70-vail-pass with 200", async () => {
    const app = createApp({
      fetchFn: async () => new Response(null, { status: 503 }),
    });

    const listRes = await app.request("/v1/travel/corridors");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      corridors: Array<{ id: string; provider: string }>;
    };
    expect(listBody.corridors.map((c) => c.id)).toEqual([
      "donner-pass-i80",
      "little-cottonwood-canyon",
      "big-cottonwood-canyon",
      "i-70-vail-pass",
    ]);

    const vailRes = await app.request("/v1/travel/corridors/i-70-vail-pass");
    expect(vailRes.status).toBe(200);
    expect(vailRes.headers.get("cache-control")).toBe("no-store");
    const vailBody = (await vailRes.json()) as TravelResult;
    expect(vailBody.corridor.id).toBe("i-70-vail-pass");
    expect(vailBody.corridor.provider).toBe("cdot");
    expect(vailBody.road.status).toBe("unknown");
    expect(vailBody.road.reason).toBe("no_qualified_keyless_feed");
    expect(vailBody.road.source.url).toContain("cotrip.org");
  });

  test("coalesces R2-backed Caltrans refresh when writable bucket is missing or stale", async () => {
    const upstreamCalls: string[] = [];
    const puts: Array<{ key: string; value: string }> = [];
    let stored: string | null = null;
    const bucket = {
      async get(key: string) {
        if (key !== "travel/caltrans/d3-chain-controls.json" || stored === null)
          return null;
        const body = new Response(stored);
        return {
          size: new TextEncoder().encode(stored).byteLength,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        puts.push({ key, value });
        stored = value;
      },
    } as unknown as R2Bucket;

    const provider = createCaltransProvider(
      async (url) => {
        const href = String(url);
        upstreamCalls.push(href);
        if (href === NWS_DONNER_ALERTS_FEED) {
          return Response.json({
            updated: new Date(now - 60_000).toISOString(),
            features: [
              {
                properties: {
                  id: "urn:oid:donner:active",
                  headline: "Winter Storm Warning for Donner Summit",
                  sent: new Date(now - 10 * 60_000).toISOString(),
                  expires: new Date(now + 60 * 60_000).toISOString(),
                },
              },
              {
                properties: {
                  id: "urn:oid:donner:expired",
                  headline: "Expired Tahoe Advisory",
                  sent: new Date(now - 3 * 60 * 60_000).toISOString(),
                  expires: new Date(now - 5 * 60_000).toISOString(),
                },
              },
            ],
          });
        }
        return Response.json({ data: [fixture("R-2")] });
      },
      () => now,
    );

    const [first, second] = await Promise.all([
      provider.read(donner, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
      provider.read(donner, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
    ]);

    expect(upstreamCalls.toSorted()).toEqual(
      [CALTRANS_CHAIN_FEED, NWS_DONNER_ALERTS_FEED].toSorted(),
    );
    expect(puts.map((p) => p.key).toSorted()).toEqual(
      [CALTRANS_CHAIN_SNAPSHOT, CALTRANS_NWS_SNAPSHOT].toSorted(),
    );
    expect(first.traction.status).toBe("required");
    expect(second.traction.status).toBe("required");
    expect(first.traction.checkpoints?.[0]?.fresh).toBe(true);
    expect(first.alerts.status).toBe("reported");
    expect(first.alerts.items).toHaveLength(1);
    expect(first.alerts.items[0]?.message).toContain("Donner Summit");
    expect(first.alerts.source.url).toBe(NWS_DONNER_ALERTS_FEED);
    expect(first.road.status).toBe("unknown");
    expect(first.closure.status).toBe("unknown");
  });

  test("keeps Donner alerts unknown with no_active_alerts_reported when CAZ072/CAZ133 feed is empty", async () => {
    const rawNws = JSON.stringify({
      updated: new Date(now - 60_000).toISOString(),
      features: [],
    });
    const bucket = {
      async get(key: string) {
        if (key !== CALTRANS_NWS_SNAPSHOT) return null;
        return {
          size: new TextEncoder().encode(rawNws).byteLength,
          uploaded: new Date(now - 60_000),
          json: async () => JSON.parse(rawNws),
        };
      },
    } as unknown as R2Bucket;

    let fetched = 0;
    const provider = createCaltransProvider(
      async () => {
        fetched += 1;
        return new Response(null, { status: 500 });
      },
      () => now,
    );

    const result = await provider.read(donner, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket,
    });
    expect(fetched).toBe(0);
    expect(result.alerts.status).toBe("unknown");
    expect(result.alerts.reason).toBe("no_active_alerts_reported");
    expect(result.alerts.source.url).toBe(NWS_DONNER_ALERTS_FEED);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isNwsSnapshotFresh } from "../src/services/travel-nws";
import {
  NWS_UTZ111_ALERTS_FEED,
  UDOT_EVENTS_FEED,
  UDOT_EVENTS_SNAPSHOT,
  UDOT_NWS_SNAPSHOT,
  UDOT_RTR_FEED,
  UDOT_RTR_SNAPSHOT,
  isEventsSnapshotFresh,
  parseNwsUtz111Alerts,
  parseUdotTrafficEvents,
  parseUdotTravelTimes,
  refreshUdotTravelSnapshots,
} from "../src/services/travel-udot";

function loadTravelFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(resolve(import.meta.dir, "fixtures/travel", name), "utf8"),
  );
}

describe("UDOT keyless ArcGIS & NWS travel feeds", () => {
  test("parses recorded real UDOT Cottonwood travel times for SR-210 and SR-190 with directional Up/Down observations", () => {
    const rtrPayload = loadTravelFixture("udot-rtr-cottonwood.json") as {
      features: Array<{ attributes: { LATEST_LOCAL_DATETIME: number } }>;
    };
    const latestMs = Math.max(
      ...rtrPayload.features.map((f) => f.attributes.LATEST_LOCAL_DATETIME),
    );
    const evalNow = latestMs + 5 * 60_000;

    const lcc = parseUdotTravelTimes(rtrPayload, little!, evalNow);
    const bcc = parseUdotTravelTimes(rtrPayload, big!, evalNow);

    expect(lcc.hasFreshRows).toBe(true);
    expect(lcc.observations.some((o) => o.segment.startsWith("Up:"))).toBe(
      true,
    );
    expect(lcc.observations.some((o) => o.segment.startsWith("Down:"))).toBe(
      true,
    );
    expect(lcc.latestUpdatedAt).toBe(new Date(latestMs).toISOString());

    expect(bcc.hasFreshRows).toBe(true);
    expect(bcc.observations.some((o) => o.segment.startsWith("Up:"))).toBe(
      true,
    );
    expect(bcc.observations.some((o) => o.segment.startsWith("Down:"))).toBe(
      true,
    );
  });

  test("rejects stale, missing, future, and duplicate UDOT RTR records", () => {
    const rtrPayload = loadTravelFixture("udot-rtr-cottonwood.json") as {
      features: Array<{ attributes: Record<string, unknown> }>;
    };
    const latestMs = Math.max(
      ...rtrPayload.features.map((f) =>
        Number(f.attributes.LATEST_LOCAL_DATETIME),
      ),
    );

    // Stale (> 30 min old)
    const stale = parseUdotTravelTimes(
      rtrPayload,
      little!,
      latestMs + 31 * 60_000,
    );
    expect(stale.hasFreshRows).toBe(false);
    expect(stale.observations).toEqual([]);

    // Future (> 60s ahead)
    const future = parseUdotTravelTimes(
      rtrPayload,
      little!,
      latestMs - 120_000,
    );
    expect(future.hasFreshRows).toBe(false);

    // Duplicate OBJECTID_1 fails closed
    const lccFirst = rtrPayload.features.find(
      (f) => f.attributes.CANYON === "Little Cottonwood Canyon",
    )!;
    const dupPayload = { features: [lccFirst, lccFirst] };
    const dup = parseUdotTravelTimes(dupPayload, little!, latestMs + 1000);
    expect(dup.hasFreshRows).toBe(false);
    expect(dup.observations).toEqual([]);
  });

  test("normalizes directional closures, full closures, traction orders, and NWS alerts without inferring open", () => {
    const evalNow = Date.UTC(2026, 11, 19, 15, 30, 0);
    const eventsPayload = {
      features: [
        {
          attributes: {
            OBJECTID: 101,
            RoadwayName: "SR-210",
            Location: "SR-210 Little Cottonwood Canyon",
            Description:
              "Uphill avalanche control closure; traction law active",
            Direction: "Up",
            EventCategory: "Closure",
            EventSubType: "Avalanche Control",
            IsFullClosure: 1,
            LastUpdated: "12/19/2026 03:20 PM",
            EndTime: "12/19/2026 06:00 PM",
          },
        },
        {
          attributes: {
            OBJECTID: 102,
            RoadwayName: "SR-190",
            Location: "SR-190 Big Cottonwood Canyon",
            Description: "Full canyon closure",
            Direction: "Both Directions",
            EventCategory: "Closure",
            EventSubType: "Road Closure",
            IsFullClosure: 1,
            LastUpdated: "12/19/2026 03:25 PM",
            EndTime: null,
          },
        },
      ],
    };

    const lccEvents = parseUdotTrafficEvents(eventsPayload, little!, evalNow);
    expect(lccEvents.closures).toHaveLength(1);
    expect(lccEvents.closures[0]?.scope).toBe("directional");
    expect(lccEvents.closures[0]?.direction).toBe("Up");
    expect(lccEvents.tractionOrder).toMatchObject({ devicesRequired: true });
    expect(lccEvents.alerts).toHaveLength(1);

    const bccEvents = parseUdotTrafficEvents(eventsPayload, big!, evalNow);
    expect(bccEvents.closures).toHaveLength(1);
    expect(bccEvents.closures[0]?.scope).toBe("both_directions");

    // NWS alerts: active vs expired
    const nwsPayload = {
      features: [
        {
          properties: {
            id: "urn:oid:2.49.0.1.840.0.active",
            headline:
              "Winter Storm Warning issued for Wasatch Mountains South of I-80",
            sent: "2026-12-19T14:00:00Z",
            expires: "2026-12-20T00:00:00Z",
          },
        },
        {
          properties: {
            id: "urn:oid:2.49.0.1.840.0.expired",
            headline: "Expired Advisory",
            sent: "2026-12-18T14:00:00Z",
            expires: "2026-12-19T12:00:00Z",
          },
        },
      ],
    };
    const nws = parseNwsUtz111Alerts(nwsPayload, evalNow);
    expect(nws.items).toHaveLength(1);
    expect(nws.items[0]?.message).toContain("Winter Storm Warning");
  });

  test("coalesces R2-backed UDOT refresh and degrades to unknown on provider outage", async () => {
    const rtrFixture = loadTravelFixture("udot-rtr-cottonwood.json") as {
      features: Array<{ attributes: { LATEST_LOCAL_DATETIME: number } }>;
    };
    const eventsFixture = loadTravelFixture("udot-traffic-events.json");
    const nwsFixture = loadTravelFixture("nws-utz111-alerts.json");
    const latestMs = Math.max(
      ...rtrFixture.features.map((f) => f.attributes.LATEST_LOCAL_DATETIME),
    );

    const stored = new Map<string, string>();
    const puts: string[] = [];
    const upstreamUrls: string[] = [];
    const bucket = {
      async get(key: string) {
        const val = stored.get(key);
        if (val === undefined) return null;
        const body = new Response(val);
        return {
          size: new TextEncoder().encode(val).byteLength,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        puts.push(key);
        stored.set(key, value);
      },
    } as unknown as R2Bucket;

    const provider = createUdotProvider(
      async (url) => {
        const s = String(url);
        upstreamUrls.push(s);
        if (s === UDOT_RTR_FEED) return Response.json(rtrFixture);
        if (s === UDOT_EVENTS_FEED) return Response.json(eventsFixture);
        if (s === NWS_UTZ111_ALERTS_FEED) return Response.json(nwsFixture);
        return new Response("Not found", { status: 404 });
      },
      () => latestMs + 5 * 60_000,
    );

    const [lccRes, bccRes] = await Promise.all([
      provider.read(little!, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
      provider.read(big!, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
    ]);

    expect(upstreamUrls).toHaveLength(3);
    expect(puts.sort()).toEqual(
      [UDOT_EVENTS_SNAPSHOT, UDOT_NWS_SNAPSHOT, UDOT_RTR_SNAPSHOT].sort(),
    );
    expect(lccRes.road.status).toBe("reported");
    expect(bccRes.road.status).toBe("reported");
    expect(lccRes.closure.status).toBe("unknown");

    // Outage test: HTTP 500 with empty bucket degrades to unknown
    const emptyBucket = {
      async get() {
        return null;
      },
      async put() {},
    } as unknown as R2Bucket;
    const outageProvider = createUdotProvider(
      async () => new Response("Upstream error", { status: 500 }),
      () => latestMs + 5 * 60_000,
    );
    const outage = await outageProvider.read(little!, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: emptyBucket,
    });
    expect(outage.road.status).toBe("unknown");
    expect(outage.closure.status).toBe("unknown");
    expect(outage.traction.status).toBe("unknown");
  });

  test("documents travel corridor routes in /openapi/json and narrows UDOT_EVENTS_FEED query (#349)", async () => {
    const app = createApp({
      fetchFn: async () => new Response(null, { status: 503 }),
    });
    const specRes = await app.request("/openapi/json");
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      paths: Record<
        string,
        {
          get?: {
            summary?: string;
            tags?: string[];
            parameters?: Array<{ name: string; in: string }>;
          };
        }
      >;
    };

    expect(spec.paths["/v1/travel/corridors"]?.get?.summary).toBeTruthy();
    expect(spec.paths["/v1/travel/corridors"]?.get?.tags).toContain("Travel");
    const detailOp = spec.paths["/v1/travel/corridors/{id}"]?.get;
    expect(detailOp?.summary).toBeTruthy();
    expect(detailOp?.tags).toContain("Travel");
    expect(
      detailOp?.parameters?.some((p) => p.name === "id" && p.in === "path"),
    ).toBe(true);

    const eventsUrl = new URL(UDOT_EVENTS_FEED);
    const where = eventsUrl.searchParams.get("where") ?? "";
    expect(where).not.toBe("1=1");
    for (const token of [
      "RoadwayName",
      "Location",
      "Description",
      "SR-210",
      "SR210",
      "SR-190",
      "SR190",
      "COTTONWOOD",
      "ALTA",
      "SNOWBIRD",
      "BRIGHTON",
      "SOLITUDE",
    ]) {
      expect(where).toContain(token);
    }
  });

  test("refreshes UDOT snapshots when events or nws snapshots are missing or stale even if RTR is fresh (#349)", async () => {
    const rtrFixture = loadTravelFixture("udot-rtr-cottonwood.json") as {
      features: Array<{ attributes: { LATEST_LOCAL_DATETIME: number } }>;
    };
    const eventsFixture = loadTravelFixture("udot-traffic-events.json");
    const nwsFixture = loadTravelFixture("nws-utz111-alerts.json") as {
      features: unknown[];
      updated: string;
    };
    const latestMs = Math.max(
      ...rtrFixture.features.map((f) => f.attributes.LATEST_LOCAL_DATETIME),
    );
    const evalNow = latestMs + 5 * 60_000;

    // Case 1: RTR is fresh in R2, but events & NWS snapshots are missing
    const stored1 = new Map<string, { value: string; uploaded?: Date }>([
      [
        UDOT_RTR_SNAPSHOT,
        {
          value: JSON.stringify(rtrFixture),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
    ]);
    const upstream1: string[] = [];
    const bucket1 = {
      async get(key: string) {
        const entry = stored1.get(key);
        if (!entry) return null;
        const body = new Response(entry.value);
        return {
          size: new TextEncoder().encode(entry.value).byteLength,
          uploaded: entry.uploaded,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        stored1.set(key, { value, uploaded: new Date(evalNow) });
      },
    } as unknown as R2Bucket;

    const provider1 = createUdotProvider(
      async (url) => {
        const s = String(url);
        upstream1.push(s);
        if (s === UDOT_RTR_FEED) return Response.json(rtrFixture);
        if (s === UDOT_EVENTS_FEED) return Response.json(eventsFixture);
        if (s === NWS_UTZ111_ALERTS_FEED) return Response.json(nwsFixture);
        return new Response("Not found", { status: 404 });
      },
      () => evalNow,
    );

    await provider1.read(little!, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket1,
    });
    expect(upstream1.sort()).toEqual([UDOT_EVENTS_FEED, NWS_UTZ111_ALERTS_FEED].sort());
    expect(stored1.has(UDOT_EVENTS_SNAPSHOT)).toBe(true);
    expect(stored1.has(UDOT_NWS_SNAPSHOT)).toBe(true);

    // Case 2: RTR and events are fresh, but NWS snapshot has stale updated timestamp (> 30m old)
    const staleNws = {
      ...nwsFixture,
      updated: new Date(evalNow - 45 * 60_000).toISOString(),
    };
    const freshNws = {
      ...nwsFixture,
      updated: new Date(evalNow - 60_000).toISOString(),
    };
    const stored2 = new Map<string, { value: string; uploaded?: Date }>([
      [
        UDOT_RTR_SNAPSHOT,
        {
          value: JSON.stringify(rtrFixture),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
      [
        UDOT_EVENTS_SNAPSHOT,
        {
          value: JSON.stringify(eventsFixture),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
      [
        UDOT_NWS_SNAPSHOT,
        {
          value: JSON.stringify(staleNws),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
    ]);
    const upstream2: string[] = [];
    const bucket2 = {
      async get(key: string) {
        const entry = stored2.get(key);
        if (!entry) return null;
        const body = new Response(entry.value);
        return {
          size: new TextEncoder().encode(entry.value).byteLength,
          uploaded: entry.uploaded,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        stored2.set(key, { value, uploaded: new Date(evalNow) });
      },
    } as unknown as R2Bucket;

    const provider2 = createUdotProvider(
      async (url) => {
        const s = String(url);
        upstream2.push(s);
        if (s === UDOT_RTR_FEED) return Response.json(rtrFixture);
        if (s === UDOT_EVENTS_FEED) return Response.json(eventsFixture);
        if (s === NWS_UTZ111_ALERTS_FEED) return Response.json(freshNws);
        return new Response("Not found", { status: 404 });
      },
      () => evalNow,
    );

    await provider2.read(little!, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket2,
    });
    expect(upstream2).toEqual([NWS_UTZ111_ALERTS_FEED]);

    // Case 3: RTR and NWS are fresh, but events snapshot R2 uploaded time is stale (> 30m old)
    const stored3 = new Map<string, { value: string; uploaded?: Date }>([
      [
        UDOT_RTR_SNAPSHOT,
        {
          value: JSON.stringify(rtrFixture),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
      [
        UDOT_EVENTS_SNAPSHOT,
        {
          value: JSON.stringify(eventsFixture),
          uploaded: new Date(evalNow - 45 * 60_000),
        },
      ],
      [
        UDOT_NWS_SNAPSHOT,
        {
          value: JSON.stringify(freshNws),
          uploaded: new Date(evalNow - 60_000),
        },
      ],
    ]);
    const upstream3: string[] = [];
    const bucket3 = {
      async get(key: string) {
        const entry = stored3.get(key);
        if (!entry) return null;
        const body = new Response(entry.value);
        return {
          size: new TextEncoder().encode(entry.value).byteLength,
          uploaded: entry.uploaded,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        stored3.set(key, { value, uploaded: new Date(evalNow) });
      },
    } as unknown as R2Bucket;

    const provider3 = createUdotProvider(
      async (url) => {
        const s = String(url);
        upstream3.push(s);
        if (s === UDOT_RTR_FEED) return Response.json(rtrFixture);
        if (s === UDOT_EVENTS_FEED) return Response.json(eventsFixture);
        if (s === NWS_UTZ111_ALERTS_FEED) return Response.json(freshNws);
        return new Response("Not found", { status: 404 });
      },
      () => evalNow,
    );

    await provider3.read(little!, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket3,
    });
    expect(upstream3).toEqual([UDOT_EVENTS_FEED]);
  });

  test("never treats an undated NWS or events snapshot as current", () => {
    const evalNow = Date.UTC(2026, 11, 19, 15, 30, 0);
    const freshMs = evalNow - 60_000;

    // An R2 upload time is enough on its own, and so is a timestamp inside the payload.
    expect(
      isNwsSnapshotFresh({ features: [] }, freshMs, evalNow),
    ).toBe(true);
    expect(
      isNwsSnapshotFresh(
        { features: [], updated: new Date(freshMs).toISOString() },
        null,
        evalNow,
      ),
    ).toBe(true);
    expect(
      isEventsSnapshotFresh(
        { features: [{ attributes: { LastUpdated: "12/19/2026 03:25 PM" } }] },
        null,
        evalNow,
      ),
    ).toBe(true);

    // Nothing dates these, so their age cannot be verified and they are never current.
    expect(isNwsSnapshotFresh({ features: [] }, null, evalNow)).toBe(false);
    expect(
      isNwsSnapshotFresh({ features: [], updated: "not a timestamp" }, null, evalNow),
    ).toBe(false);
    expect(isEventsSnapshotFresh({ features: [] }, null, evalNow)).toBe(false);
    expect(
      isEventsSnapshotFresh(
        { features: [{ attributes: { LastUpdated: "not a timestamp" } }] },
        null,
        evalNow,
      ),
    ).toBe(false);
  });

  test("refreshes snapshots whose age cannot be verified instead of reporting them as current", async () => {
    const rtrFixture = loadTravelFixture("udot-rtr-cottonwood.json") as {
      features: Array<{ attributes: { LATEST_LOCAL_DATETIME: number } }>;
    };
    const eventsFixture = loadTravelFixture("udot-traffic-events.json");
    const nwsFixture = loadTravelFixture("nws-utz111-alerts.json");
    const latestMs = Math.max(
      ...rtrFixture.features.map((f) => f.attributes.LATEST_LOCAL_DATETIME),
    );
    const evalNow = latestMs + 5 * 60_000;

    // R2 reports no upload time for these, and neither payload carries a usable timestamp.
    const stored = new Map<string, string>([
      [UDOT_RTR_SNAPSHOT, JSON.stringify(rtrFixture)],
      [
        UDOT_EVENTS_SNAPSHOT,
        JSON.stringify({
          features: [{ attributes: { OBJECTID: 1, LastUpdated: "not a timestamp" } }],
        }),
      ],
      [
        UDOT_NWS_SNAPSHOT,
        JSON.stringify({ features: [], updated: "not a timestamp" }),
      ],
    ]);
    const bucket = {
      async get(key: string) {
        const value = stored.get(key);
        if (value === undefined) return null;
        const body = new Response(value);
        return {
          size: new TextEncoder().encode(value).byteLength,
          json: () => body.json(),
        };
      },
      async put(key: string, value: string) {
        stored.set(key, value);
      },
    } as unknown as R2Bucket;

    const upstream: string[] = [];
    const provider = createUdotProvider(
      async (url) => {
        const s = String(url);
        upstream.push(s);
        if (s === UDOT_RTR_FEED) return Response.json(rtrFixture);
        if (s === UDOT_EVENTS_FEED) return Response.json(eventsFixture);
        if (s === NWS_UTZ111_ALERTS_FEED) return Response.json(nwsFixture);
        return new Response("Not found", { status: 404 });
      },
      () => evalNow,
    );

    const result = await provider.read(little!, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket,
    });

    expect(upstream.sort()).toEqual(
      [UDOT_EVENTS_FEED, NWS_UTZ111_ALERTS_FEED].sort(),
    );
    expect(result.road.status).toBe("reported");
    expect(stored.get(UDOT_EVENTS_SNAPSHOT)).toBe(JSON.stringify(eventsFixture));
    expect(stored.get(UDOT_NWS_SNAPSHOT)).toBe(JSON.stringify(nwsFixture));
  });
});

describe("error bodies sent with HTTP 200", () => {
  function makeBucket(entries: Record<string, unknown>) {
    const stored = new Map(
      Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]),
    );
    const bucket = {
      async get(key: string) {
        const value = stored.get(key);
        if (value === undefined) return null;
        return { size: value.length, json: async () => JSON.parse(value) };
      },
      async put(key: string, value: string) {
        stored.set(key, value);
      },
    } as unknown as R2Bucket;
    return { bucket, stored };
  }

  test("an ArcGIS error does not erase a known canyon closure", async () => {
    const evalNow = Date.UTC(2026, 11, 19, 15, 30, 0);
    const { bucket } = makeBucket({
      [UDOT_EVENTS_SNAPSHOT]: {
        features: [
          {
            attributes: {
              OBJECTID: 102,
              RoadwayName: "SR-210",
              Location: "SR-210 Little Cottonwood Canyon",
              Description: "Full canyon closure",
              Direction: "Both Directions",
              EventCategory: "Closure",
              IsFullClosure: 1,
              LastUpdated: "12/19/2026 03:25 PM",
              EndTime: null,
            },
          },
        ],
      },
    });
    const env = { ENVIRONMENT: "production", FORECAST_BUCKET: bucket };
    const failing = async () =>
      Response.json({
        error: { code: 504, message: "Your request has timed out." },
      });

    expect(await refreshUdotTravelSnapshots(env, failing)).toEqual({
      rtr: null,
      events: null,
      nws: null,
    });
    const result = await createUdotProvider(failing, () => evalNow).read(
      little!,
      env,
    );
    expect(result.closure.status).toBe("closed");
  });

  test("a Caltrans body without rows does not replace the snapshot", async () => {
    const { bucket, stored } = makeBucket({
      [CALTRANS_CHAIN_SNAPSHOT]: { data: [] },
    });
    const before = stored.get(CALTRANS_CHAIN_SNAPSHOT);
    const env = { FORECAST_BUCKET: bucket };
    expect(
      await refreshCaltransChainSnapshot(env, async () =>
        Response.json({ error: "maintenance" }),
      ),
    ).toBeNull();
    expect(stored.get(CALTRANS_CHAIN_SNAPSHOT)).toBe(before);
  });
});

describe("scheduled cron routing for travel snapshots", () => {
  function makeDeps() {
    const calls: string[] = [];
    const deps: ScheduledDeps = {
      async refreshFeaturedResorts() {
        calls.push("featured");
        return { refreshed: ["alta"], failed: [] };
      },
      async refreshSnotelResorts() {
        calls.push("snotel");
        return { refreshed: ["jackson-hole"], failed: [] };
      },
      async refreshModelOnlyResorts() {
        calls.push("model-only");
        return { refreshed: ["zermatt"], failed: [] };
      },
      async scoreClosedLedgerEntries() {
        calls.push("score");
        return { scored: 0, skipped: 0 };
      },
      async refreshCaltransChainSnapshot() {
        calls.push("caltrans");
        return null;
      },
      async refreshCaltransNwsSnapshot() {
        calls.push("caltrans-nws");
        return null;
      },
      async refreshUdotTravelSnapshots() {
        calls.push("udot");
        return { rtr: null, events: null, nws: null };
      },
      async refreshCdotNwsSnapshot() {
        calls.push("cdot-nws");
        return null;
      },
    };
    return { calls, deps };
  }

  test("frequent travel cron only refreshes Caltrans, UDOT, and CDOT NWS snapshots", async () => {
    const { calls, deps } = makeDeps();
    await runScheduled({ cron: TRAVEL_REFRESH_CRON }, {}, deps);
    expect(calls).toEqual(["caltrans", "caltrans-nws", "udot", "cdot-nws"]);
  });

  test("3-hour forecast cron runs resort refreshes and scoring without travel snapshots", async () => {
    const { calls, deps } = makeDeps();
    await runScheduled({ cron: FORECAST_REFRESH_CRON }, {}, deps);
    expect(calls).toEqual(["featured", "snotel", "model-only", "score"]);
  });

  test("frequent travel cron isolates individual provider failures", async () => {
    const { calls, deps } = makeDeps();
    deps.refreshCaltransChainSnapshot = async () => {
      calls.push("caltrans-fail");
      throw new Error("Caltrans 503");
    };
    await runScheduled({ cron: TRAVEL_REFRESH_CRON }, {}, deps);
    expect(calls).toEqual(["caltrans-fail", "caltrans-nws", "udot", "cdot-nws"]);
  });
});

describe("I-70 Vail Pass & Eisenhower Tunnel keyless NWS COZ034 alerts", () => {
  const vailPass = corridors.find(({ id }) => id === "i-70-vail-pass")!;

  test("reports active COZ034 NWS alerts while keeping road/traction/closure fail-closed", async () => {
    const upstreamCalls: string[] = [];
    const puts: Array<{ key: string; value: string }> = [];
    let stored: string | null = null;
    const bucket = {
      async get(key: string) {
        if (key !== CDOT_NWS_SNAPSHOT || stored === null) return null;
        return {
          size: new TextEncoder().encode(stored).byteLength,
          uploaded: new Date(now - 60_000),
          json: async () => JSON.parse(stored!),
        };
      },
      async put(key: string, value: string) {
        puts.push({ key, value });
        stored = value;
      },
    } as unknown as R2Bucket;

    const provider = createCdotProvider(
      async (url) => {
        upstreamCalls.push(String(url));
        return Response.json({
          updated: new Date(now - 2 * 60_000).toISOString(),
          features: [
            {
              properties: {
                id: "urn:oid:coz034:active",
                headline:
                  "Winter Storm Warning issued for Summit County and Vail Pass",
                sent: new Date(now - 10 * 60_000).toISOString(),
                expires: new Date(now + 60 * 60_000).toISOString(),
              },
            },
            {
              properties: {
                id: "urn:oid:coz034:expired",
                headline: "Expired Advisory",
                sent: new Date(now - 3 * 60 * 60_000).toISOString(),
                expires: new Date(now - 5 * 60_000).toISOString(),
              },
            },
          ],
        });
      },
      () => now,
    );

    const [first, second] = await Promise.all([
      provider.read(vailPass, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
      provider.read(vailPass, {
        ENVIRONMENT: "production",
        FORECAST_BUCKET: bucket,
      }),
    ]);

    expect(upstreamCalls).toEqual([NWS_COZ034_ALERTS_FEED]);
    expect(puts).toHaveLength(1);
    expect(first.alerts.status).toBe("reported");
    expect(first.alerts.items).toHaveLength(1);
    expect(first.alerts.items[0]?.message).toContain("Vail Pass");
    expect(first.alerts.source.url).toBe(NWS_COZ034_ALERTS_FEED);
    expect(second.alerts.status).toBe("reported");
    expect(first.road.status).toBe("unknown");
    expect(first.road.reason).toBe("no_qualified_keyless_feed");
    expect(first.traction.status).toBe("unknown");
    expect(first.closure.status).toBe("unknown");
  });

  test("keeps alerts status unknown with no_active_alerts_reported when COZ034 feed is empty", async () => {
    const raw = JSON.stringify({
      updated: new Date(now - 60_000).toISOString(),
      features: [],
    });
    const bucket = {
      async get(key: string) {
        if (key !== CDOT_NWS_SNAPSHOT) return null;
        return {
          size: new TextEncoder().encode(raw).byteLength,
          uploaded: new Date(now - 60_000),
          json: async () => JSON.parse(raw),
        };
      },
    } as unknown as R2Bucket;

    let fetched = 0;
    const provider = createCdotProvider(
      async () => {
        fetched += 1;
        return new Response(null, { status: 500 });
      },
      () => now,
    );

    const result = await provider.read(vailPass, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket,
    });
    expect(fetched).toBe(0);
    expect(result.alerts.status).toBe("unknown");
    expect(result.alerts.reason).toBe("no_active_alerts_reported");
    expect(result.alerts.source.url).toBe(NWS_COZ034_ALERTS_FEED);
  });
});
