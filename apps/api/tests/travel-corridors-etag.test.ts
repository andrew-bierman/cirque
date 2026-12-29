import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";

describe("GET /v1/travel/corridors ETag", () => {
  it("returns ETag, Cache-Control, and 304 Not Modified when If-None-Match matches", async () => {
    const app = createApp();
    const first = await app.fetch(new Request("http://localhost/v1/travel/corridors"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(first.headers.get("cache-control")).toContain("max-age=3600");

    const notModified = await app.fetch(
      new Request("http://localhost/v1/travel/corridors", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);
  });
});
