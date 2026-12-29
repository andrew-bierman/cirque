import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import { clearInMemoryCaches, putCachedObservations } from "../src/storage/cache";

describe("conditional ETag routes", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("returns ETag and 304 Not Modified on /v1/accuracy/ledger", async () => {
    const app = createApp();
    const first = await app.fetch(new Request("http://localhost/v1/accuracy/ledger"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/accuracy/ledger", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);
  });

  it("returns ETag and 304 Not Modified on /v1/resorts/:slug/observations", async () => {
    const nowIso = new Date().toISOString();
    await putCachedObservations({}, "alta", {
      resortSlug: "alta",
      resortName: "Alta",
      updatedAt: nowIso,
      stations: [
        {
          stationId: "1308:UT:SNTL",
          stationName: "Snowbird",
          network: "SNOTEL",
          elevationM: 2938,
          observedAt: nowIso,
          snowDepthCm: 150,
          snow24hCm: 12,
          snow72hCm: 20,
          sweMm: 420,
          tempC: -4,
        },
      ],
    });
    const app = createApp();

    const first = await app.fetch(new Request("http://localhost/v1/resorts/alta/observations"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/resorts/alta/observations", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);
  });
});
