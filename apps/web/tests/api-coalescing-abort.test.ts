import { describe, expect, test } from "bun:test";
import { ApiError, requestJson } from "../src/lib/api";

const BASE_URL = "https://api.example.test";

interface DeferredResponse {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
  reject: (reason?: unknown) => void;
  signal: AbortSignal | undefined;
}

function createDeferredFetch() {
  const requests: DeferredResponse[] = [];
  const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) => {
    let resolve!: (response: Response) => void;
    let reject!: (reason?: unknown) => void;
    const signal = init?.signal ?? undefined;
    const promise = new Promise<Response>((res, rej) => {
      resolve = res;
      reject = rej;
      signal?.addEventListener(
        "abort",
        () => {
          rej(new DOMException("The operation was aborted.", "AbortError"));
        },
        { once: true },
      );
    });
    requests.push({ promise, resolve, reject, signal });
    return promise;
  }) as unknown as typeof fetch;

  return { requests, fetchImpl };
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

describe("requestJson cancellation-safe in-flight coalescing", () => {
  test("coalesces concurrent identical GETs with independent AbortSignals into one upstream fetch", async () => {
    const deferred = createDeferredFetch();
    const ac1 = new AbortController();
    const ac2 = new AbortController();

    const p1 = requestJson<{ ok: number }>("/v1/resorts/alta/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac1.signal,
      coalesce: true,
    });
    const p2 = requestJson<{ ok: number }>("/v1/resorts/alta/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac2.signal,
      coalesce: true,
    });

    expect(deferred.requests).toHaveLength(1);
    deferred.requests[0]!.resolve(
      jsonResponse(
        { ok: 42 },
        { headers: { "Content-Type": "application/json", "X-Cirque-Unavailable-Slugs": "alta,vail" } },
      ),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ data: { ok: 42 }, fromFallback: false, unavailableSlugs: ["alta", "vail"] });
    expect(r2).toEqual({ data: { ok: 42 }, fromFallback: false, unavailableSlugs: ["alta", "vail"] });
    // Each caller receives an independent unavailableSlugs array copy.
    expect(r1.unavailableSlugs).not.toBe(r2.unavailableSlugs);
  });

  test("aborting one caller isolates AbortError and keeps upstream alive for remaining callers", async () => {
    const deferred = createDeferredFetch();
    const ac1 = new AbortController();
    const ac2 = new AbortController();

    const p1 = requestJson<{ snow: number }>("/v1/resorts/alta/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac1.signal,
      coalesce: true,
      allowFixtureFallback: true,
      fallback: () => ({ snow: -1 }),
    });
    const p2 = requestJson<{ snow: number }>("/v1/resorts/alta/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac2.signal,
      coalesce: true,
    });

    expect(deferred.requests).toHaveLength(1);
    ac1.abort();

    const err1 = await captureError(p1);
    expect(err1).toBeInstanceOf(DOMException);
    expect((err1 as DOMException).name).toBe("AbortError");
    // Upstream stays un-aborted because caller 2 is still awaiting it.
    expect(deferred.requests[0]!.signal?.aborted).toBe(false);

    deferred.requests[0]!.resolve(jsonResponse({ snow: 18 }));
    expect(await p2).toEqual({ data: { snow: 18 }, fromFallback: false });
  });

  test("aborting all callers cancels the shared upstream fetch and evicts the entry", async () => {
    const deferred = createDeferredFetch();
    const ac1 = new AbortController();
    const ac2 = new AbortController();

    const p1 = requestJson<{ seq: number }>("/v1/dashboard", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac1.signal,
      coalesce: true,
    });
    const p2 = requestJson<{ seq: number }>("/v1/dashboard", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: ac2.signal,
      coalesce: true,
    });

    ac1.abort();
    expect(deferred.requests[0]!.signal?.aborted).toBe(false);

    ac2.abort();
    expect(deferred.requests[0]!.signal?.aborted).toBe(true);

    const [e1, e2] = await Promise.all([captureError(p1), captureError(p2)]);
    expect((e1 as DOMException).name).toBe("AbortError");
    expect((e2 as DOMException).name).toBe("AbortError");

    // A subsequent request starts a fresh upstream fetch cleanly.
    const p3 = requestJson<{ seq: number }>("/v1/dashboard", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      coalesce: true,
    });
    expect(deferred.requests).toHaveLength(2);
    deferred.requests[1]!.resolve(jsonResponse({ seq: 2 }));
    expect(await p3).toEqual({ data: { seq: 2 }, fromFallback: false });
  });

  test("pre-aborted signal rejects immediately without starting or cancelling an in-flight request", async () => {
    const deferred = createDeferredFetch();
    const activeAc = new AbortController();
    const preAborted = new AbortController();
    preAborted.abort();

    const p1 = requestJson<{ live: boolean }>("/v1/compare", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: activeAc.signal,
      coalesce: true,
    });
    const pPreAborted = requestJson<{ live: boolean }>("/v1/compare", {
      baseUrl: BASE_URL,
      fetchImpl: deferred.fetchImpl,
      signal: preAborted.signal,
      coalesce: true,
    });

    const err = await captureError(pPreAborted);
    expect((err as DOMException).name).toBe("AbortError");
    expect(deferred.requests).toHaveLength(1);
    expect(deferred.requests[0]!.signal?.aborted).toBe(false);

    deferred.requests[0]!.resolve(jsonResponse({ live: true }));
    expect(await p1).toEqual({ data: { live: true }, fromFallback: false });
  });

  test("applies per-caller fixture fallback policies independently on shared network errors", async () => {
    const deferred = createDeferredFetch();

    const withFallback = requestJson<{ source: string }>("/v1/resorts", {
      baseUrl: BASE_URL,
      isProd: false,
      allowFixtureFallback: true,
      fetchImpl: deferred.fetchImpl,
      coalesce: true,
      fallback: () => ({ source: "fixture" }),
    });
    const withoutFallback = requestJson<{ source: string }>("/v1/resorts", {
      baseUrl: BASE_URL,
      isProd: false,
      allowFixtureFallback: false,
      fetchImpl: deferred.fetchImpl,
      coalesce: true,
      fallback: () => ({ source: "fixture" }),
    });

    expect(deferred.requests).toHaveLength(1);
    deferred.requests[0]!.reject(new TypeError("offline"));

    expect(await withFallback).toEqual({ data: { source: "fixture" }, fromFallback: true });
    const err = await captureError(withoutFallback);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).isNetworkError).toBe(true);
  });

  test("HTTP errors reject every coalesced caller without falling back to fixtures", async () => {
    const deferred = createDeferredFetch();

    const p1 = requestJson("/v1/resorts/missing/forecast", {
      baseUrl: BASE_URL,
      isProd: false,
      allowFixtureFallback: true,
      fetchImpl: deferred.fetchImpl,
      coalesce: true,
      fallback: () => ({ fallback: true }),
    });
    const p2 = requestJson("/v1/resorts/missing/forecast", {
      baseUrl: BASE_URL,
      isProd: true,
      fetchImpl: deferred.fetchImpl,
      coalesce: true,
    });

    expect(deferred.requests).toHaveLength(1);
    deferred.requests[0]!.resolve(jsonResponse({ message: "Resort not found" }, { status: 404 }));

    const [e1, e2] = await Promise.all([captureError(p1), captureError(p2)]);
    expect(e1).toBeInstanceOf(ApiError);
    expect((e1 as ApiError).status).toBe(404);
    expect(e2).toBeInstanceOf(ApiError);
    expect((e2 as ApiError).status).toBe(404);
  });

  test("coalesced 304 revalidation with partial abort serves cached payload to surviving caller", async () => {
    const firstDeferred = createDeferredFetch();
    const initial = requestJson<{ snowCm: number }>("/v1/resorts/snowbird/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: firstDeferred.fetchImpl,
      coalesce: true,
    });
    firstDeferred.requests[0]!.resolve(
      jsonResponse(
        { snowCm: 55 },
        { headers: { "Content-Type": "application/json", ETag: '"sb-v1"' } },
      ),
    );
    expect(await initial).toEqual({ data: { snowCm: 55 }, fromFallback: false });

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = requestJson<{ snowCm: number }>("/v1/resorts/snowbird/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: firstDeferred.fetchImpl,
      signal: ac1.signal,
      coalesce: true,
    });
    const p2 = requestJson<{ snowCm: number }>("/v1/resorts/snowbird/forecast", {
      baseUrl: BASE_URL,
      fetchImpl: firstDeferred.fetchImpl,
      signal: ac2.signal,
      coalesce: true,
    });

    expect(firstDeferred.requests).toHaveLength(2);
    ac1.abort();
    const err1 = await captureError(p1);
    expect((err1 as DOMException).name).toBe("AbortError");
    expect(firstDeferred.requests[1]!.signal?.aborted).toBe(false);

    firstDeferred.requests[1]!.resolve(new Response(null, { status: 304, headers: { ETag: '"sb-v1"' } }));
    expect(await p2).toEqual({ data: { snowCm: 55 }, fromFallback: false });
  });

  test("auto-enables coalescing when window is present and respects coalesce: false override", async () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {};
    try {
      const autoDeferred = createDeferredFetch();
      const a1 = requestJson("/v1/accuracy", {
        baseUrl: BASE_URL,
        fetchImpl: autoDeferred.fetchImpl,
      });
      const a2 = requestJson("/v1/accuracy", {
        baseUrl: BASE_URL,
        fetchImpl: autoDeferred.fetchImpl,
      });
      expect(autoDeferred.requests).toHaveLength(1);
      autoDeferred.requests[0]!.resolve(jsonResponse({ ok: true }));
      await Promise.all([a1, a2]);

      const optOutDeferred = createDeferredFetch();
      const b1 = requestJson("/v1/accuracy", {
        baseUrl: BASE_URL,
        fetchImpl: optOutDeferred.fetchImpl,
        coalesce: false,
      });
      const b2 = requestJson("/v1/accuracy", {
        baseUrl: BASE_URL,
        fetchImpl: optOutDeferred.fetchImpl,
        coalesce: false,
      });
      expect(optOutDeferred.requests).toHaveLength(2);
      optOutDeferred.requests[0]!.resolve(jsonResponse({ ok: 1 }));
      optOutDeferred.requests[1]!.resolve(jsonResponse({ ok: 2 }));
      expect((await b1).data).toEqual({ ok: 1 });
      expect((await b2).data).toEqual({ ok: 2 });
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
