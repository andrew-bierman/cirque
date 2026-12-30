import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import { listR2HistoricalArchive } from "../src/storage/cache";
import type { Env } from "../src/types";

describe("GET /v1/accuracy/archive", () => {
  it("lists R2 historical archive keys with bounded prefix and ETag 304", async () => {
    const mockBucket = {
      list: async (opts?: { prefix?: string; limit?: number }) => ({
        objects: [
          {
            key: `${opts?.prefix ?? "archive/forecasts/"}2026-12-29T05-00-00-000Z.json`,
            size: 1024,
            uploaded: new Date("2026-12-29T05:00:05.000Z"),
          },
        ],
        truncated: false,
      }),
    } as unknown as R2Bucket;

    const env: Env = { FORECAST_BUCKET: mockBucket };
    const result = await listR2HistoricalArchive(env, {
      kind: "forecasts",
      date: "2026-12-29",
      resort: "alta",
      limit: 25,
    });
    expect(result.prefix).toBe("archive/forecasts/2026-12-29/alta/");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.size).toBe(1024);

    const app = createApp();
    const first = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-29"),
      env,
    );
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=verification&date=2026-12-29", {
        headers: { "if-none-match": etag! },
      }),
      env,
    );
    expect(notModified.status).toBe(304);
  });

  it("rejects invalid date or resort-without-date queries with 400", async () => {
    const app = createApp();
    const badDate = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?date=2026/12/29"),
      {},
    );
    expect(badDate.status).toBe(400);

    const missingDate = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?resort=alta"),
      {},
    );
    expect(missingDate.status).toBe(400);

    const badKind = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?kind=unknown"),
      {},
    );
    expect(badKind.status).toBe(400);

    const badLimit = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?limit=0x10"),
      {},
    );
    expect(badLimit.status).toBe(400);

    const badResort = await app.fetch(
      new Request("http://localhost/v1/accuracy/archive?date=2026-12-29&resort=bad!slug"),
      {},
    );
    expect(badResort.status).toBe(400);
  });
});
