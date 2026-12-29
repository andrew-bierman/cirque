import { describe, expect, test } from "bun:test";
import { UNAVAILABLE_SLUGS_HEADER } from "@cirque/contracts";
import { ApiError, clearApiClientCache, fetchCompare, fetchForecast, requestJson } from "../src/lib/api";

const BASE_URL = "https://api.example.test";

describe("requestJson ETag / 304 Not Modified caching and in-flight coalescing", () => {
  test("stores ETag, sends If-None-Match on revalidation, and reuses cached payload + unavailableSlugs on 304", async () => {
    clearApiClientCache();
    const receivedIfNoneMatch: Array<string | null> = [];
    let call = 0;

    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      call += 1;
      const headers = new Headers(init?.headers);
      receivedIfNoneMatch.push(headers.get("If-None-Match"));
      if (call === 1) {
        return new Response(JSON.stringify([{ slug: "alta", snow7d: { p50Cm: 42 } }]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"etag-v1"',
            "Cache-Control": "public, max-age=300",
            [UNAVAILABLE_SLUGS_HEADER]: "vail",
          },
        });
      }
      if (headers.get("If-None-Match") === '"etag-v1"') {
        return new Response(null, {
          status: 304,
          headers: { ETag: '"etag-v1"' },
        });
      }
      return new Response(JSON.stringify([{ slug: "alta", snow7d: { p50Cm: 99 } }]), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: '"etag-v2"' },
      });
    }) as unknown as typeof fetch;

    const first = await fetchCompare({ baseUrl: BASE_URL, fetchImpl });
    expect(first.fromFallback).toBe(false);
    expect(first.data).toEqual([{ slug: "alta", snow7d: { p50Cm: 42 } }] as never);
    expect(first.unavailableSlugs).toEqual(["vail"]);

    const second = await fetchCompare({ baseUrl: BASE_URL, fetchImpl });
    expect(second.fromFallback).toBe(false);
    expect(second.data).toEqual([{ slug: "alta", snow7d: { p50Cm: 42 } }] as never);
    expect(second.unavailableSlugs).toEqual(["vail"]);
    expect(receivedIfNoneMatch).toEqual([null, '"etag-v1"']);
  });

  test("never caches responses marked Cache-Control: no-store and evicts prior entry on no-store", async () => {
    clearApiClientCache();
    const sentEtags: Array<string | null> = [];
    let call = 0;

    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      call += 1;
      const headers = new Headers(init?.headers);
      sentEtags.push(headers.get("If-None-Match"));
      if (call === 1) {
        return new Response(JSON.stringify({ version: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"v1"', "Cache-Control": "public, max-age=60" },
        });
      }
      return new Response(JSON.stringify({ version: call }), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: `"v${call}"`, "Cache-Control": "no-store" },
      });
    }) as unknown as typeof fetch;

    const r1 = await requestJson<{ version: number }>("/v1/resorts/alta/forecast", { baseUrl: BASE_URL, fetchImpl });
    const r2 = await requestJson<{ version: number }>("/v1/resorts/alta/forecast", { baseUrl: BASE_URL, fetchImpl });
    const r3 = await requestJson<{ version: number }>("/v1/resorts/alta/forecast", { baseUrl: BASE_URL, fetchImpl });

    expect(r1.data.version).toBe(1);
    expect(r2.data.version).toBe(2);
    expect(r3.data.version).toBe(3);
    // Call 2 revalidates v1, receives no-store and evicts; call 3 sends no If-None-Match.
    expect(sentEtags).toEqual([null, '"v1"', null]);
  });

  test("coalesces concurrent identical un-signalled GET requests into one network call", async () => {
    clearApiClientCache();
    let calls = 0;

    const fetchImpl = (async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(JSON.stringify({ resortSlug: "alta", fresh: true }), {
        status: 200,
        headers: { "Content-Type": "application/json", ETag: '"alta-1"' },
      });
    }) as unknown as typeof fetch;

    const [a, b, c] = await Promise.all([
      fetchForecast("alta", { baseUrl: BASE_URL, fetchImpl }),
      fetchForecast("alta", { baseUrl: BASE_URL, fetchImpl }),
      fetchForecast("alta", { baseUrl: BASE_URL, fetchImpl }),
    ]);

    expect(calls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  test("rejects cleanly with ApiError(304) if server sends 304 without a cached entry", async () => {
    clearApiClientCache();
    const fetchImpl = (async () => new Response(null, { status: 304 })) as unknown as typeof fetch;

    let caught: unknown;
    try {
      await requestJson("/v1/resorts", { baseUrl: BASE_URL, fetchImpl, isProd: true });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(304);
  });
});
