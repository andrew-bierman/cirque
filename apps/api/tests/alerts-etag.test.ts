import { beforeEach, describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import { clearInMemoryCaches } from "../src/storage/cache";

describe("GET /v1/resorts/:slug/alerts ETag", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("returns ETag and 304 Not Modified for cached/current alerts", async () => {
    const fetchFn = async () =>
      new Response(JSON.stringify({ features: [] }), {
        status: 200,
        headers: { "Content-Type": "application/geo+json" },
      });
    const app = createApp({ fetchFn });

    const first = await app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {});
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const notModified = await app.fetch(
      new Request("http://localhost/v1/resorts/alta/alerts", {
        headers: { "if-none-match": etag! },
      }),
      {},
    );
    expect(notModified.status).toBe(304);
  });

  it("keeps no-store without ETag when NWS fails", async () => {
    const fetchFn = async () => new Response("error", { status: 500 });
    const app = createApp({ fetchFn });

    const res = await app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {});
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("etag")).toBeNull();
  });

  it("never shares an in-flight cache miss between concurrent requests", async () => {
    let upstreamCalls = 0;
    const fetchFn = async () => {
      upstreamCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify({ features: [] }), {
        status: 200,
        headers: { "Content-Type": "application/geo+json" },
      });
    };
    const app = createApp({ fetchFn });

    const [a, b, c] = await Promise.all([
      app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {}),
      app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {}),
      app.fetch(new Request("http://localhost/v1/resorts/alta/alerts"), {}),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(200);
    expect(upstreamCalls).toBe(3);
  });
});
