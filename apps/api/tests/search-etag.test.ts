import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";

describe("GET /v1/resorts/search ETag", () => {
  it("returns ETag and 304 Not Modified for curated and geocoded search responses", async () => {
    const fetchFn = async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              name: "Zermatt",
              admin1: "Valais",
              country_code: "CH",
              latitude: 46.0207,
              longitude: 7.7491,
              elevation: 1620,
              timezone: "Europe/Zurich",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const app = createApp({ fetchFn });

    const first = await app.fetch(new Request("http://localhost/v1/resorts/search?q=zermatt"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/resorts/search?q=zermatt", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);
  });

  it("keeps no-store without ETag when geocoding fails", async () => {
    const fetchFn = async () => new Response("error", { status: 503 });
    const app = createApp({ fetchFn });

    const res = await app.fetch(new Request("http://localhost/v1/resorts/search?q=alta"), {});
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("etag")).toBeNull();
  });
});
