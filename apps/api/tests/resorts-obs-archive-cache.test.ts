import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createApp } from "../src/app";
import { clearArchiveRouteCache } from "../src/routes/accuracy";
import { clearInMemoryCaches, putCachedObservations } from "../src/storage/cache";
import type { Env } from "../src/types";

describe("API edge cache hot paths (resorts region, accuracy archive, observations)", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    clearArchiveRouteCache();
  });

  afterEach(() => {
    clearInMemoryCaches();
    clearArchiveRouteCache();
    setSystemTime();
  });

  it("caches region-filtered /v1/resorts payloads with zero JSON.stringify on repeat 200/304 hits", async () => {
    const app = createApp();
    const first = await app.fetch(
      new Request("http://localhost/v1/resorts?continent=north-america&region=wasatch"),
      {},
    );
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy();
    const firstBody = (await first.json()) as Array<{ slug: string }>;
    expect(firstBody.some((r) => r.slug === "alta")).toBe(true);

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const hit200 = await app.fetch(
        new Request("http://localhost/v1/resorts?continent=north-america&region=WASATCH"),
        {},
      );
      expect(hit200.status).toBe(200);
      expect(hit200.headers.get("etag")).toBe(etag);

      const hit304 = await app.fetch(
        new Request("http://localhost/v1/resorts?continent=north-america&region=wasatch", {
          headers: { "if-none-match": etag },
        }),
        {},
      );
      expect(hit304.status).toBe(304);
      expect(stringifyCalls).toBe(0);
    } finally {
      JSON.stringify = origStringify;
    }
  });

  it("caches /v1/accuracy/archive per R2 bucket with zero R2 list and zero JSON.stringify on warm hits", async () => {
    const baseMs = Date.UTC(2026, 11, 30, 12, 0, 0);
    setSystemTime(baseMs);

    let bucketALists = 0;
    const bucketA = {
      list: async (opts?: { prefix?: string }) => {
        bucketALists += 1;
        return {
          objects: [
            {
              key: `${opts?.prefix ?? "archive/verification/"}2026-12-30T05-00-00-000Z.json`,
              size: 512,
              uploaded: new Date("2026-12-30T05:00:05.000Z"),
            },
          ],
          truncated: false,
        };
      },
    } as unknown as R2Bucket;

    let bucketBLists = 0;
    const bucketB = {
      list: async () => {
        bucketBLists += 1;
        return { objects: [], truncated: false };
      },
    } as unknown as R2Bucket;

    const app = createApp();
    const envA: Env = { FORECAST_BUCKET: bucketA };
    const envB: Env = { FORECAST_BUCKET: bucketB };

    const first = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-30"),
      envA,
    );
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(bucketALists).toBe(1);

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const warm200 = await app.fetch(
        new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-30"),
        envA,
      );
      expect(warm200.status).toBe(200);
      expect(warm200.headers.get("etag")).toBe(etag);

      const warm304 = await app.fetch(
        new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-30", {
          headers: { "if-none-match": etag },
        }),
        envA,
      );
      expect(warm304.status).toBe(304);
      expect(bucketALists).toBe(1);
      expect(stringifyCalls).toBe(0);
    } finally {
      JSON.stringify = origStringify;
    }

    // Distinct R2 bucket stays isolated.
    const otherBucket = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-30"),
      envB,
    );
    expect(otherBucket.status).toBe(200);
    expect(bucketBLists).toBe(1);

    // Cache expires cleanly after 60s TTL.
    setSystemTime(baseMs + 61_000);
    await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-30"),
      envA,
    );
    expect(bucketALists).toBe(2);
  });

  it("reuses warm cached observations with zero JSON.stringify and still drops readings after 24h", async () => {
    const baseMs = Date.UTC(2026, 11, 30, 12, 0, 0);
    setSystemTime(baseMs);

    const env: Env = {};
    await putCachedObservations(env, "alta", {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      stations: [
        {
          stationId: "766",
          stationName: "Snowbird",
          network: "SNOTEL",
          elevationM: 2938,
          observedAt: new Date(baseMs - 23.9 * 3_600_000).toISOString(),
          snowDepthCm: 145,
          sweMm: 420,
          tempC: -5,
          snow24hCm: 18,
          snow72hCm: 42,
        },
      ],
      updatedAt: new Date(baseMs).toISOString(),
    });

    const app = createApp();
    const first = await app.fetch(new Request("http://localhost/v1/resorts/alta/observations"), env);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      const warm304 = await app.fetch(
        new Request("http://localhost/v1/resorts/alta/observations", {
          headers: { "if-none-match": etag },
        }),
        env,
      );
      expect(warm304.status).toBe(304);
      expect(stringifyCalls).toBe(0);
    } finally {
      JSON.stringify = origStringify;
    }

    // Advance 10 minutes so the 23.9h-old station reading crosses the 24h staleness threshold
    // while remaining inside the 20-minute L1 observations cache TTL.
    setSystemTime(baseMs + 10 * 60_000);
    const aged = await app.fetch(new Request("http://localhost/v1/resorts/alta/observations"), env);
    expect(aged.status).toBe(200);
    const agedBody = (await aged.json()) as {
      stations: unknown[];
      unavailableStations?: Array<{ stationId: string }>;
    };
    expect(agedBody.stations).toHaveLength(0);
    expect(agedBody.unavailableStations?.map((s) => s.stationId)).toEqual(["766"]);
  });
});
