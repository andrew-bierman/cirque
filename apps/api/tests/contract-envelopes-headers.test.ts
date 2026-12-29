/// <reference types="@cloudflare/workers-types" />
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import {
  computeEtag,
  EDGE_SW_CACHE_CONTROL,
  matchesIfNoneMatch,
  respondWithConditionalJson,
} from "../src/routes/http-cache";
import { clearInMemoryCaches } from "../src/storage/cache";

describe("http-cache helpers", () => {
  it("computes deterministic strong and weak ETags", async () => {
    const payload = { ok: true, count: 3 };
    const strongA = await computeEtag(payload);
    const strongB = await computeEtag(JSON.stringify(payload));
    const weak = await computeEtag(payload, { weak: true });

    expect(strongA).toBe(strongB);
    expect(strongA).toMatch(/^"[0-9a-f]{32}"$/);
    expect(weak).toBe(`W/${strongA}`);
  });

  it("evaluates If-None-Match with RFC 9110 weak comparison and edge cases", () => {
    const etag = '"0123456789abcdef0123456789abcdef"';
    expect(matchesIfNoneMatch(null, etag)).toBe(false);
    expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
    expect(matchesIfNoneMatch("", etag)).toBe(false);
    expect(matchesIfNoneMatch("   ", etag)).toBe(false);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch(`W/${etag}`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", W/${etag}`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", `, "")).toBe(false);
    expect(matchesIfNoneMatch('"other"', etag)).toBe(false);
  });

  it("sets ETag, Cache-Control, and deduplicated Vary headers and returns 304 on match", async () => {
    const payload = { resort: "alta", snow24hCm: 18 };
    const set = { headers: { Vary: "Origin" } as Record<string, string | number> };
    const first = await respondWithConditionalJson({
      request: new Request("http://localhost/v1/test"),
      set,
      payload,
      vary: ["Accept-Encoding", "origin"],
    });

    expect(first.status).toBe(200);
    expect(set.headers["Cache-Control"]).toBe(EDGE_SW_CACHE_CONTROL);
    expect(set.headers["Vary"]).toBe("Origin, Accept-Encoding");
    const etag = String(set.headers["ETag"]);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(await first.json()).toEqual(payload);

    const secondSet = { headers: {} as Record<string, string | number> };
    const notModified = await respondWithConditionalJson({
      request: new Request("http://localhost/v1/test", {
        headers: { "if-none-match": `W/${etag}` },
      }),
      set: secondSet,
      payload,
      vary: "Accept-Encoding",
    });

    expect(notModified.status).toBe(304);
    expect(secondSet.headers["ETag"]).toBe(etag);
    expect(secondSet.headers["Cache-Control"]).toBe(EDGE_SW_CACHE_CONTROL);
    expect(secondSet.headers["Vary"]).toBe("Accept-Encoding");
    expect(await notModified.text()).toBe("");
  });
});

describe("API error-envelope and Cache-Control contracts", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  afterEach(() => {
    clearInMemoryCaches();
  });

  it("returns consistent 404 envelopes with Cache-Control: no-store across resort and corridor routes", async () => {
    const app = createApp();

    const resortRoutes = [
      "/v1/resorts/nonexistent-resort/forecast",
      "/v1/resorts/nonexistent-resort/observations",
      "/v1/resorts/nonexistent-resort/alerts",
      "/v1/resorts/nonexistent-resort/track-record",
    ];

    for (const path of resortRoutes) {
      const res = await app.fetch(new Request(`http://localhost${path}`), {});
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(await res.json(), path).toEqual({
        error: "Resort not found",
        slug: "nonexistent-resort",
      });
    }

    const accuracyRoutes = [
      "/v1/accuracy/ledger?resort=nonexistent-resort",
      "/v1/accuracy/archive?date=2026-12-29&resort=nonexistent-resort",
    ];
    for (const path of accuracyRoutes) {
      const res = await app.fetch(new Request(`http://localhost${path}`), {});
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(await res.json(), path).toEqual({
        error: "Resort not found",
        slug: "nonexistent-resort",
        resort: "nonexistent-resort",
      });
    }

    for (const path of [
      "/v1/compare?slugs=nonexistent-resort",
      "/v1/dashboard?slugs=nonexistent-resort",
    ]) {
      const res = await app.fetch(new Request(`http://localhost${path}`), {});
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(await res.json(), path).toEqual({
        error: "No matching resorts found for slugs",
        slugs: ["nonexistent-resort"],
      });
    }

    const corridorRes = await app.fetch(
      new Request("http://localhost/v1/travel/corridors/nonexistent-corridor"),
      {},
    );
    expect(corridorRes.status).toBe(404);
    expect(corridorRes.headers.get("cache-control")).toBe("no-store");
    expect(await corridorRes.json()).toEqual({
      error: "No travel provider configured for this corridor",
      corridor: "nonexistent-corridor",
    });

    const unknownRes = await app.fetch(new Request("http://localhost/v1/does-not-exist"), {});
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("cache-control")).toBe("no-store");
    expect(await unknownRes.json()).toEqual({
      error: "Not found",
      path: "/v1/does-not-exist",
    });
  });

  it("returns 400 error envelopes with Cache-Control: no-store on invalid parameters", async () => {
    const app = createApp();
    const invalidPaths = [
      "/v1/accuracy/archive?resort=alta",
      "/v1/accuracy/ledger?limit=notanumber",
      "/v1/forecast/point?lat=999&lon=-111",
      "/v1/forecast/point?lat=40.5&lon=-111&timezone=Not/A_Zone",
      `/v1/resorts/search?q=${"a".repeat(129)}`,
    ];

    for (const path of invalidPaths) {
      const res = await app.fetch(new Request(`http://localhost${path}`), {});
      expect(res.status, path).toBe(400);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      const body = (await res.json()) as { error?: unknown };
      expect(typeof body.error, path).toBe("string");
      expect((body.error as string).length, path).toBeGreaterThan(0);
    }
  });

  it("returns 503 envelopes with Cache-Control: no-store when forecast or track-record backends fail", async () => {
    const app = createApp({
      fetchFn: async () => new Response("upstream down", { status: 503 }),
    });

    const forecastRes = await app.fetch(
      new Request("http://localhost/v1/resorts/alta/forecast"),
      {},
    );
    expect(forecastRes.status).toBe(503);
    expect(forecastRes.headers.get("cache-control")).toBe("no-store");
    expect(Number(forecastRes.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await forecastRes.json()).toMatchObject({
      error: "forecast_unavailable",
    });

    const brokenDb = {
      prepare: () => {
        throw new Error("D1 unavailable");
      },
    } as unknown as D1Database;
    const trackRes = await app.fetch(
      new Request("http://localhost/v1/resorts/alta/track-record"),
      { DB: brokenDb },
    );
    expect(trackRes.status).toBe(503);
    expect(trackRes.headers.get("cache-control")).toBe("no-store");
    expect(await trackRes.json()).toEqual({
      error: "track_record_unavailable",
      message: "The record of past forecasts could not be read.",
    });
  });
});
