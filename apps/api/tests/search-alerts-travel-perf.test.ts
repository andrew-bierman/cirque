import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearSearchGeocodingCache } from "../src/routes/search";
import { parseCaltransCheckpoints } from "../src/services/travel-caltrans";
import { clearInMemoryCaches } from "../src/storage/cache";

describe("API edge cache & coalescing hot paths (search, alerts, travel)", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    clearSearchGeocodingCache();
  });

  afterEach(() => {
    clearInMemoryCaches();
    clearSearchGeocodingCache();
    setSystemTime();
  });

  it("serves warm /v1/resorts/search hits (empty, 1-char, and global) with zero JSON.stringify", async () => {
    let fetchCalls = 0;
    const fetchFn: FetcherLike = async () => {
      fetchCalls += 1;
      return Response.json({
        results: [
          {
            name: "Silverton",
            admin1: "Colorado",
            country_code: "US",
            latitude: 37.8119,
            longitude: -107.6645,
            elevation: 2837,
            timezone: "America/Denver",
          },
        ],
      });
    };
    const app = createApp({ fetchFn });

    const warmEmpty = await app.fetch(new Request("http://localhost/v1/resorts/search?q="), {});
    const emptyEtag = warmEmpty.headers.get("etag")!;
    expect(emptyEtag).toBeTruthy();

    const warmOne = await app.fetch(new Request("http://localhost/v1/resorts/search?q=a"), {});
    const oneEtag = warmOne.headers.get("etag")!;
    expect(oneEtag).toBeTruthy();

    const warmGlobal = await app.fetch(
      new Request("http://localhost/v1/resorts/search?q=Silverton"),
      {},
    );
    const globalEtag = warmGlobal.headers.get("etag")!;
    expect(globalEtag).toBeTruthy();
    expect(fetchCalls).toBe(1);

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const [empty304, one304, globalHit, global304] = await Promise.all([
        app.fetch(
          new Request("http://localhost/v1/resorts/search?q=", {
            headers: { "if-none-match": emptyEtag },
          }),
          {},
        ),
        app.fetch(
          new Request("http://localhost/v1/resorts/search?q=A", {
            headers: { "if-none-match": oneEtag },
          }),
          {},
        ),
        app.fetch(new Request("http://localhost/v1/resorts/search?q=silverton"), {}),
        app.fetch(
          new Request("http://localhost/v1/resorts/search?q=%20SILVERTON%20", {
            headers: { "if-none-match": globalEtag },
          }),
          {},
        ),
      ]);

      expect(empty304.status).toBe(304);
      expect(one304.status).toBe(304);
      expect(globalHit.status).toBe(200);
      expect(global304.status).toBe(304);
      expect(stringifyCalls).toBe(0);
      expect(fetchCalls).toBe(1);
    } finally {
      JSON.stringify = origStringify;
    }
  });

  it("reuses pre-serialized alerts payload and expiry index until an alert actually expires", async () => {
    const baseMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    setSystemTime(baseMs);
    const expiresAt = new Date(baseMs + 2 * 3_600_000).toISOString();

    let nwsCalls = 0;
    const fetchFn: FetcherLike = async () => {
      nwsCalls += 1;
      return new Response(
        JSON.stringify({
          features: [
            {
              id: "nws-storm-1",
              properties: {
                event: "Winter Storm Warning",
                severity: "Severe",
                headline: "Heavy snow expected",
                description: "12-18 inches expected",
                onset: new Date(baseMs - 3_600_000).toISOString(),
                ends: expiresAt,
                senderName: "NWS Salt Lake City UT",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/geo+json" } },
      );
    };

    const app = createApp({ fetchFn });
    const first = await app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();
    expect(nwsCalls).toBe(1);

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const warmHit = await app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {});
      expect(warmHit.status).toBe(200);
      expect(warmHit.headers.get("etag")).toBe(etag);

      const warm304 = await app.fetch(
        new Request("http://localhost/v1/resorts/alta/alerts", {
          headers: { "if-none-match": etag },
        }),
        {},
      );
      expect(warm304.status).toBe(304);
      expect(stringifyCalls).toBe(0);
    } finally {
      JSON.stringify = origStringify;
    }

    // Advance past alert expiry (still within cache TTL? No, L1 TTL is 10m; advance 2.5h -> refetch,
    // or test expiry within 10m TTL directly via short expiry).
    clearInMemoryCaches();
    const soonExpiresAt = new Date(baseMs + 60_000).toISOString();
    const shortFetchFn: FetcherLike = async () =>
      new Response(
        JSON.stringify({
          features: [
            {
              id: "nws-soon",
              properties: {
                event: "Winter Weather Advisory",
                severity: "Moderate",
                headline: "Expiring soon",
                description: "",
                onset: new Date(baseMs - 60_000).toISOString(),
                ends: soonExpiresAt,
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/geo+json" } },
      );

    const shortApp = createApp({ fetchFn: shortFetchFn });
    const activeRes = await shortApp.fetch(
      new Request("http://localhost/v1/resorts/alta/alerts"),
      {},
    );
    const activeBody = (await activeRes.json()) as { alerts: Array<{ id: string }> };
    expect(activeBody.alerts.map((a) => a.id)).toEqual(["nws-soon"]);

    setSystemTime(baseMs + 120_000);
    const expiredRes = await shortApp.fetch(
      new Request("http://localhost/v1/resorts/alta/alerts"),
      {},
    );
    const expiredBody = (await expiredRes.json()) as { alerts: Array<{ id: string }> };
    expect(expiredBody.alerts).toEqual([]);
  });

  it("caches Caltrans Pacific wall-time conversion across PST/PDT and rejects DST gaps/duplicates", () => {
    const makePayload = (recordDate: string, recordTime: string) => ({
      data: [
        {
          cc: {
            index: "3-PLA-80-69.01-W-202",
            inService: "true",
            location: {
              district: "3",
              route: "I-80",
              direction: "West",
              milepost: "170.37",
            },
            recordTimestamp: { recordDate, recordTime },
            statusData: {
              status: "R-2",
              statusTimestamp: { statusDate: recordDate, statusTime: recordTime },
            },
          },
        },
      ],
    });

    // Standard PST (-08:00): 2026-12-11 13:00:00 PT = 21:00:00Z
    const pstNow = Date.parse("2026-12-11T21:01:00Z");
    const pst1 = parseCaltransCheckpoints(makePayload("2026-12-11", "13:00:00"), pstNow)!;
    const pst2 = parseCaltransCheckpoints(makePayload("2026-12-11", "13:00:00"), pstNow)!;
    expect(pst1[0]?.updatedAt).toBe("2026-12-11T21:00:00.000Z");
    expect(pst2[0]?.updatedAt).toBe("2026-12-11T21:00:00.000Z");
    expect(pst2[0]?.fresh).toBe(true);

    // Daylight PDT (-07:00): 2026-07-11 13:00:00 PT = 20:00:00Z
    const pdtNow = Date.parse("2026-07-11T20:01:00Z");
    const pdt = parseCaltransCheckpoints(makePayload("2026-07-11", "13:00:00"), pdtNow)!;
    expect(pdt[0]?.updatedAt).toBe("2026-07-11T20:00:00.000Z");

    // Spring-forward nonexistent hour (2026-03-08 02:30:00 PT) stays null
    const springGap = parseCaltransCheckpoints(
      makePayload("2026-03-08", "02:30:00"),
      Date.parse("2026-03-08T11:00:00Z"),
    )!;
    expect(springGap[0]?.updatedAt).toBeNull();

    // Fall-back ambiguous hour (2026-11-01 01:30:00 PT) stays null
    const fallDup = parseCaltransCheckpoints(
      makePayload("2026-11-01", "01:30:00"),
      Date.parse("2026-11-01T10:00:00Z"),
    )!;
    expect(fallDup[0]?.updatedAt).toBeNull();
  });

  it("serves /v1/travel/corridors with zero JSON.stringify on repeat 200 and 304 hits", async () => {
    const app = createApp();

    // Warm /v1/travel/corridors ETag
    const firstList = await app.fetch(new Request("http://localhost/v1/travel/corridors"), {});
    const listEtag = firstList.headers.get("etag")!;
    expect(listEtag).toBeTruthy();

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const listHit = await app.fetch(new Request("http://localhost/v1/travel/corridors"), {});
      expect(listHit.status).toBe(200);
      expect(listHit.headers.get("etag")).toBe(listEtag);

      const list304 = await app.fetch(
        new Request("http://localhost/v1/travel/corridors", {
          headers: { "if-none-match": listEtag },
        }),
        {},
      );
      expect(list304.status).toBe(304);
      expect(stringifyCalls).toBe(0);
    } finally {
      JSON.stringify = origStringify;
    }
  });
});
