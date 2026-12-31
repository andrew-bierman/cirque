import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearInMemoryCaches } from "../src/storage/cache";

describe("in-flight work is scoped to one request", () => {
  // In workerd a cancelled request leaves its promises unsettled for good. A request that had
  // joined one failed with a 500, and so did every later request on that isolate.
  it("answers a request while an identical earlier one is stuck forever", async () => {
    clearInMemoryCaches();
    let calls = 0;
    const fetchFn: FetcherLike = () => {
      calls += 1;
      if (calls === 1) return new Promise<Response>(() => {});
      return Promise.resolve(Response.json({ features: [] }));
    };
    const app = createApp({ fetchFn });

    void app.request("/v1/resorts/alta/alerts");
    while (calls === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    const second = await app.request("/v1/resorts/alta/alerts");

    expect(second.status).toBe(200);
    expect(calls).toBe(2);
  });
});
