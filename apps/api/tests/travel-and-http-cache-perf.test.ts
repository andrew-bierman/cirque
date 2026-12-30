import { describe, expect, test } from "bun:test";
import {
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "../src/routes/http-cache";
import { parseUtcTimestampMs } from "../src/services/ledger-scorer";
import {
  CALTRANS_CHAIN_FEED,
  refreshCaltransChainSnapshot,
} from "../src/services/travel-caltrans";
import {
  TRAVEL_MAX_RESPONSE_BYTES,
  clearTravelR2Cache,
  fetchQualifiedFeaturesJson,
  isOversizedContentLength,
  parseNwsZoneAlerts,
} from "../src/services/travel-nws";
import { corridors } from "../src/services/travel-status";
import {
  NWS_UTZ111_ALERTS_FEED,
  UDOT_EVENTS_SNAPSHOT,
  UDOT_NWS_SNAPSHOT,
  UDOT_RTR_FEED,
  UDOT_RTR_SNAPSHOT,
  createUdotProvider,
} from "../src/services/travel-udot";
import {
  getUdotBulletinOrder,
  parseArcGisUtcDateTime,
  parseUdotTrafficEvents,
} from "../src/services/travel-udot-parsers";
import type { Env } from "../src/types";

const LCC = corridors.find(({ id }) => id === "little-cottonwood-canyon")!;

describe("Wave 38 travel parsers, selective UDOT refresh, ledger timestamps, and HTTP cache", () => {
  test("parseArcGisUtcDateTime parses valid timestamps and strictly rejects invalid calendar dates", () => {
    expect(parseArcGisUtcDateTime("12/19/2026 03:20 PM")).toBe(Date.UTC(2026, 11, 19, 15, 20, 0));
    expect(parseArcGisUtcDateTime(" 01/01/2026  12:00  am ")).toBe(Date.UTC(2026, 0, 1, 0, 0, 0));
    expect(parseArcGisUtcDateTime("02/29/2024 12:30 PM")).toBe(Date.UTC(2024, 1, 29, 12, 30, 0));
    expect(parseArcGisUtcDateTime("02/29/2025 12:30 PM")).toBeNull();
    expect(parseArcGisUtcDateTime("04/31/2025 08:00 AM")).toBeNull();
    expect(parseArcGisUtcDateTime("01/01/0050 08:00 AM")).toBeNull();
    expect(parseArcGisUtcDateTime("12/19/2026 00:15 AM")).toBeNull();
    expect(parseArcGisUtcDateTime("12/19/2026 13:15 PM")).toBeNull();
    expect(parseArcGisUtcDateTime("12/19/2026 08:60 AM")).toBeNull();
    expect(parseArcGisUtcDateTime("not-a-date")).toBeNull();
    expect(parseArcGisUtcDateTime(null)).toBeNull();
  });

  test("getUdotBulletinOrder streams CRLF/LF CSV lines and rejects duplicates early", () => {
    const header =
      ",Location Reference,Roadway,MP Range,County,Direction,Traction Devices Required,Restriction Type";
    const lccRow = ',Little Cottonwood Canyon,SR-210,4 - 13,"Salt Lake, Utah",Up,Yes,4WD or Chains';
    const bccRow = ",Big Cottonwood Canyon,SR-190,2 - 20,Salt Lake,Both,No,None";

    expect(getUdotBulletinOrder(`${header}\r\n${lccRow}\r\n${bccRow}`, LCC)).toEqual({
      devicesRequired: true,
      type: "4WD or Chains",
      direction: "Up",
    });

    expect(getUdotBulletinOrder(`${header}\n${lccRow}\n${lccRow}\n${bccRow}`, LCC)).toBeNull();
  });

  test("parseUdotTrafficEvents matches across RoadwayName/Location/Description and fails closed on duplicate OBJECTID", () => {
    const now = Date.UTC(2026, 11, 19, 16, 0, 0);
    const payload = {
      features: [
        {
          attributes: {
            OBJECTID: 1,
            RoadwayName: "I-15",
            Location: "Salt Lake Valley",
            Description: "Unrelated fender bender",
            LastUpdated: "12/19/2026 03:50 PM",
          },
        },
        {
          attributes: {
            OBJECTID: 2,
            RoadwayName: "Utah Highway",
            Location: "Mouth of Little Cottonwood Canyon",
            Description: "Traction law active for uphill traffic",
            Direction: "Up",
            EventSubType: "Traction Law",
            LastUpdated: "12/19/2026 03:55 PM",
          },
        },
      ],
    };

    const parsed = parseUdotTrafficEvents(payload, LCC, now);
    expect(parsed.hasPayload).toBe(true);
    expect(parsed.tractionOrder).toEqual({
      devicesRequired: true,
      type: "Traction Law",
      direction: "Up",
    });
    expect(parsed.alerts).toHaveLength(1);

    // Duplicate OBJECTID fails closed even if second record is expired
    const dup = parseUdotTrafficEvents(
      {
        features: [
          payload.features[1],
          {
            attributes: {
              OBJECTID: 2,
              RoadwayName: "SR-210",
              Description: "Expired duplicate",
              LastUpdated: "12/10/2026 01:00 PM",
              EndTime: "12/10/2026 02:00 PM",
            },
          },
        ],
      },
      LCC,
      now,
    );
    expect(dup.hasPayload).toBe(true);
    expect(dup.tractionOrder).toBeNull();
    expect(dup.alerts).toEqual([]);
  });

  test("createUdotProvider selectively refreshes only stale UDOT/NWS feeds instead of all three", async () => {
    clearTravelR2Cache();
    const now = Date.UTC(2026, 11, 19, 16, 0, 0);
    const rtrRaw = JSON.stringify({
      features: [
        {
          attributes: {
            OBJECTID_1: 11,
            CANYON: "Little Cottonwood Canyon",
            Route_Name: "SR-210",
            DIRECTION: "Up",
            Current_Travel_Time__min_: 20,
            Free_Flow_Travel_Time__min_: 14,
            LATEST_LOCAL_DATETIME: now - 5 * 60_000,
          },
        },
      ],
    });
    const eventsRaw = JSON.stringify({ features: [] });
    const freshNwsRaw = JSON.stringify({
      updated: new Date(now - 2 * 60_000).toISOString(),
      features: [
        {
          properties: {
            id: "urn:oid:utz111:1",
            headline: "Winter Storm Warning",
            sent: new Date(now - 10 * 60_000).toISOString(),
            expires: new Date(now + 60 * 60_000).toISOString(),
          },
        },
      ],
    });

    const stored = new Map<string, { raw: string; uploadedMs: number }>([
      [UDOT_RTR_SNAPSHOT, { raw: rtrRaw, uploadedMs: now - 5 * 60_000 }],
      [UDOT_EVENTS_SNAPSHOT, { raw: eventsRaw, uploadedMs: now - 5 * 60_000 }],
      // NWS intentionally omitted/missing so ONLY NWS needs refresh
    ]);
    const fetchedUrls: string[] = [];
    const writtenKeys: string[] = [];

    const bucket = {
      async get(key: string) {
        const hit = stored.get(key);
        if (!hit) return null;
        return {
          size: hit.raw.length,
          uploaded: new Date(hit.uploadedMs),
          json: async () => JSON.parse(hit.raw),
        };
      },
      async put(key: string, value: string) {
        writtenKeys.push(key);
        stored.set(key, { raw: value, uploadedMs: now });
      },
    } as unknown as R2Bucket;

    const provider = createUdotProvider(
      async (url) => {
        const href = String(url);
        fetchedUrls.push(href);
        if (href === NWS_UTZ111_ALERTS_FEED) {
          return new Response(freshNwsRaw, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("unexpected fetch", { status: 500 });
      },
      () => now,
    );

    const res = await provider.read(LCC, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket,
    });

    expect(fetchedUrls).toEqual([NWS_UTZ111_ALERTS_FEED]);
    expect(writtenKeys).toEqual([UDOT_NWS_SNAPSHOT]);
    expect(res.road.status).toBe("reported");
    expect(res.alerts.status).toBe("reported");
    expect(res.alerts.items[0]?.message).toBe("Winter Storm Warning");

    // Next test: RTR stale while Events & NWS are fresh -> fetches ONLY RTR
    stored.delete(UDOT_RTR_SNAPSHOT);
    const fetchedUrls2: string[] = [];
    const writtenKeys2: string[] = [];
    const bucket2 = {
      async get(key: string) {
        const hit = stored.get(key);
        if (!hit) return null;
        return {
          size: hit.raw.length,
          uploaded: new Date(hit.uploadedMs),
          json: async () => JSON.parse(hit.raw),
        };
      },
      async put(key: string, value: string) {
        writtenKeys2.push(key);
        stored.set(key, { raw: value, uploadedMs: now });
      },
    } as unknown as R2Bucket;

    const provider2 = createUdotProvider(
      async (url) => {
        const href = String(url);
        fetchedUrls2.push(href);
        if (href === UDOT_RTR_FEED) {
          return new Response(rtrRaw, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("unexpected fetch", { status: 500 });
      },
      () => now,
    );

    const res2 = await provider2.read(LCC, {
      ENVIRONMENT: "production",
      FORECAST_BUCKET: bucket2,
    });
    expect(fetchedUrls2).toEqual([UDOT_RTR_FEED]);
    expect(writtenKeys2).toEqual([UDOT_RTR_SNAPSHOT]);
    expect(res2.road.status).toBe("reported");
  });

  test("rejects oversized Content-Length before buffering body text in NWS and Caltrans fetchers", async () => {
    let textCalled = false;
    let bodyCancelled = false;
    const makeOversizedResponse = () => {
      const response = new Response('{"features":[]}', {
        status: 200,
        headers: { "content-length": String(TRAVEL_MAX_RESPONSE_BYTES + 1) },
      });
      Object.defineProperty(response, "text", {
        value: async () => {
          textCalled = true;
          return '{"features":[]}';
        },
      });
      Object.defineProperty(response, "body", {
        value: {
          cancel: async () => {
            bodyCancelled = true;
          },
        },
      });
      return response;
    };

    expect(isOversizedContentLength(makeOversizedResponse(), TRAVEL_MAX_RESPONSE_BYTES)).toBe(true);

    const nwsResult = await fetchQualifiedFeaturesJson(
      async () => makeOversizedResponse(),
      NWS_UTZ111_ALERTS_FEED,
    );
    expect(nwsResult).toBeNull();
    expect(textCalled).toBe(false);
    expect(bodyCancelled).toBe(true);

    bodyCancelled = false;
    const caltransResult = await refreshCaltransChainSnapshot(
      {} as Env,
      async (url) => {
        expect(String(url)).toBe(CALTRANS_CHAIN_FEED);
        return makeOversizedResponse();
      },
    );
    expect(caltransResult).toBeNull();
    expect(textCalled).toBe(false);
    expect(bodyCancelled).toBe(true);
  });

  test("parseNwsZoneAlerts sorts numerically descending and exposes newest timestamp", () => {
    const now = Date.parse("2026-12-19T18:00:00Z");
    const parsed = parseNwsZoneAlerts(
      {
        features: [
          {
            properties: {
              id: "older",
              headline: "Older Advisory",
              sent: "2026-12-19T14:00:00Z",
              expires: "2026-12-20T00:00:00Z",
            },
          },
          {
            properties: {
              id: "newest",
              headline: "Newest Warning",
              sent: "2026-12-19T17:30:00Z",
              expires: "2026-12-20T00:00:00Z",
            },
          },
          {
            properties: {
              id: "mid",
              headline: "Middle Watch",
              sent: "2026-12-19T16:00:00Z",
              expires: "2026-12-20T00:00:00Z",
            },
          },
        ],
      },
      now,
    );

    expect(parsed.items.map((item) => item.message)).toEqual([
      "Newest Warning",
      "Middle Watch",
      "Older Advisory",
    ]);
    expect(parsed.latestUpdatedAt).toBe("2026-12-19T17:30:00.000Z");
  });

  test("parseUtcTimestampMs fast path matches Date.parse and rejects impossible dates", () => {
    expect(parseUtcTimestampMs("2026-12-09T00:00")).toBe(Date.UTC(2026, 11, 9, 0, 0, 0));
    expect(parseUtcTimestampMs("2026-12-09T14:35:22")).toBe(Date.UTC(2026, 11, 9, 14, 35, 22));
    expect(parseUtcTimestampMs("2024-02-29T23:59Z")).toBe(Date.UTC(2024, 1, 29, 23, 59, 0));
    expect(parseUtcTimestampMs("2026-12-09T14:00:00+02:00")).toBe(Date.UTC(2026, 11, 9, 12, 0, 0));
    expect(parseUtcTimestampMs("2026-12-09T14:00:00.500Z")).toBe(Date.UTC(2026, 11, 9, 14, 0, 0, 500));
    expect(Number.isNaN(parseUtcTimestampMs("2025-02-29T12:00"))).toBe(true);
    expect(Number.isNaN(parseUtcTimestampMs("2025-04-31T12:00"))).toBe(true);
    expect(Number.isNaN(parseUtcTimestampMs(""))).toBe(true);
    expect(Number.isNaN(parseUtcTimestampMs(123))).toBe(true);
  });

  test("respondWithConditionalJson shares one SHA-256 digest across strong and weak ETags and deduplicates Vary fast path", async () => {
    const payload = { ok: true, id: "wave-38-shared-etag" };
    markImmutableJsonPayload(payload);

    let digestCalls = 0;
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (async (algorithm, data) => {
      digestCalls += 1;
      return originalDigest(algorithm, data);
    }) as typeof crypto.subtle.digest;

    try {
      const strongSet = { headers: { Vary: "Accept-Encoding" } as Record<string, string | number> };
      const strongRes = await respondWithConditionalJson({
        request: new Request("https://cirque.ski/v1/test"),
        set: strongSet,
        payload,
        weak: false,
        vary: "accept-encoding",
      });
      expect(strongRes.status).toBe(200);
      expect(strongSet.headers["Vary"]).toBe("Accept-Encoding");

      const weakSet = { headers: { Vary: "Origin" } as Record<string, string | number> };
      const weakRes = await respondWithConditionalJson({
        request: new Request("https://cirque.ski/v1/test"),
        set: weakSet,
        payload,
        weak: true,
        vary: "Accept-Encoding",
      });
      expect(weakRes.status).toBe(200);
      expect(weakSet.headers["Vary"]).toBe("Origin, Accept-Encoding");
      expect(weakSet.headers["ETag"]).toBe(`W/${strongSet.headers["ETag"]}`);
      expect(digestCalls).toBe(1);
    } finally {
      crypto.subtle.digest = originalDigest;
    }
  });
});
