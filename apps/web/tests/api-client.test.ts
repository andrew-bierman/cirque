import { describe, expect, test } from "bun:test";
import type { CompareResortItem } from "@cirque/contracts";
import {
  ApiError,
  fetchAccuracy,
  fetchAlerts,
  fetchCompare,
  fetchDashboard,
  fetchForecast,
  fetchObservations,
  fetchResorts,
  fetchTrackRecord,
  fetchTravelCorridor,
  requestJson,
  searchLocations,
} from "../src/lib/api";
import { getFixtureCompare } from "../src/lib/fixtures";

const BASE_URL = "https://api.example.test";

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

/** A fetch stub that records each call and answers with `respond`. */
function createFetchStub(respond: (url: string) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function throwingFetch(error: unknown): typeof fetch {
  return (async () => {
    throw error;
  }) as unknown as typeof fetch;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected the promise to reject");
}

describe("requestJson network failures", () => {
  test("in production a thrown fetch becomes an ApiError with status 0 and isNetworkError", async () => {
    let fallbackCalls = 0;
    const err = await captureError(
      requestJson("/v1/dashboard", {
        baseUrl: BASE_URL,
        isProd: true,
        fetchImpl: throwingFetch(new TypeError("Failed to fetch")),
        fallback: () => {
          fallbackCalls += 1;
          return { fixture: true };
        },
      }),
    );

    expect(err).toBeInstanceOf(ApiError);
    const apiError = err as ApiError;
    expect(apiError.name).toBe("ApiError");
    expect(apiError.status).toBe(0);
    expect(apiError.isNetworkError).toBe(true);
    expect(apiError.message).toBe("Failed to fetch");
    expect(apiError.url).toBe(`${BASE_URL}/v1/dashboard`);
    // Production never silently substitutes fixtures for live data.
    expect(fallbackCalls).toBe(0);
  });

  test("a non-Error rejection gets a generic network message", async () => {
    const err = (await captureError(
      requestJson("/v1/dashboard", {
        baseUrl: BASE_URL,
        isProd: true,
        fetchImpl: throwingFetch("socket hang up"),
      }),
    )) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Network request failed");
    expect(err.status).toBe(0);
  });

  test("outside production a network failure uses the fallback when one exists", async () => {
    const result = await requestJson("/v1/dashboard", {
      baseUrl: BASE_URL,
      isProd: false,
      fetchImpl: throwingFetch(new TypeError("Connection refused")),
      fallback: () => ({ fixture: true }),
    });
    expect(result).toEqual({ data: { fixture: true }, fromFallback: true });
  });

  test("outside production a network failure without a fallback still rejects", async () => {
    const err = (await captureError(
      requestJson("/v1/accuracy/live-summary", {
        baseUrl: BASE_URL,
        isProd: false,
        fetchImpl: throwingFetch(new TypeError("Connection refused")),
      }),
    )) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.isNetworkError).toBe(true);
  });

  test("allowFixtureFallback: false disables the fallback outside production", async () => {
    let fallbackCalls = 0;
    const err = await captureError(
      requestJson("/v1/dashboard", {
        baseUrl: BASE_URL,
        isProd: false,
        allowFixtureFallback: false,
        fetchImpl: throwingFetch(new TypeError("Connection refused")),
        fallback: () => {
          fallbackCalls += 1;
          return {};
        },
      }),
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(fallbackCalls).toBe(0);
  });
});

describe("requestJson aborts", () => {
  test("an AbortError is rethrown untouched and never falls back to fixtures", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    let fallbackCalls = 0;

    const err = await captureError(
      requestJson("/v1/dashboard", {
        baseUrl: BASE_URL,
        isProd: false,
        allowFixtureFallback: true,
        fetchImpl: throwingFetch(abortError),
        fallback: () => {
          fallbackCalls += 1;
          return { fixture: true };
        },
      }),
    );

    expect(err).toBe(abortError);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(fallbackCalls).toBe(0);
  });

  test("an AbortError is also rethrown untouched in production", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    const err = await captureError(
      requestJson("/v1/dashboard", {
        baseUrl: BASE_URL,
        isProd: true,
        fetchImpl: throwingFetch(abortError),
      }),
    );
    expect(err).toBe(abortError);
  });

  test("forwards the abort signal and JSON Accept header to fetch", async () => {
    const controller = new AbortController();
    const stub = createFetchStub(() => jsonResponse({ ok: true }));

    const result = await requestJson<{ ok: boolean }>("v1/ping", {
      baseUrl: `${BASE_URL}/`,
      fetchImpl: stub.fetchImpl,
      signal: controller.signal,
    });

    expect(result).toEqual({ data: { ok: true }, fromFallback: false });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.url).toBe(`${BASE_URL}/v1/ping`);
    expect(stub.calls[0]?.init?.signal).toBe(controller.signal);
    expect(stub.calls[0]?.init?.headers).toEqual({ Accept: "application/json" });
  });
});

describe("requestJson HTTP error messages", () => {
  async function errorFor(response: Response): Promise<ApiError> {
    const stub = createFetchStub(() => response);
    const err = await captureError(
      requestJson("/v1/thing", {
        baseUrl: BASE_URL,
        fetchImpl: stub.fetchImpl,
        // HTTP errors must surface even when a fixture fallback is available.
        allowFixtureFallback: true,
        fallback: () => ({ fixture: true }),
      }),
    );
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }

  test("prefers body.message over body.error", async () => {
    const err = await errorFor(
      jsonResponse({ message: "  Resort not found  ", error: "NOT_FOUND" }, { status: 404 }),
    );
    expect(err.message).toBe("Resort not found");
    expect(err.status).toBe(404);
    expect(err.isNetworkError).toBe(false);
    expect(err.url).toBe(`${BASE_URL}/v1/thing`);
  });

  test("uses body.error when message is absent, blank, or not a string", async () => {
    expect(
      (await errorFor(jsonResponse({ error: "Invalid 'lat' parameter" }, { status: 400 }))).message,
    ).toBe("Invalid 'lat' parameter");
    expect(
      (await errorFor(jsonResponse({ message: "   ", error: "Bad elevation" }, { status: 400 })))
        .message,
    ).toBe("Bad elevation");
    expect(
      (await errorFor(jsonResponse({ message: { code: 1 }, error: "Bad tz" }, { status: 400 })))
        .message,
    ).toBe("Bad tz");
  });

  test("falls back to statusText for a non-JSON body or a JSON body with no usable field", async () => {
    expect(
      (
        await errorFor(
          new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }),
        )
      ).message,
    ).toBe("Bad Gateway");
    expect(
      (await errorFor(jsonResponse({ detail: "nope" }, { status: 503, statusText: "Unavailable" })))
        .message,
    ).toBe("Unavailable");
    expect(
      (await errorFor(jsonResponse(null, { status: 500, statusText: "Server Error" }))).message,
    ).toBe("Server Error");
  });

  test("synthesises a message from the status code when there is no statusText", async () => {
    const err = await errorFor(new Response("oops", { status: 500 }));
    expect(err.message).toBe("Request failed with status 500");
    expect(err.status).toBe(500);
  });

  test("only rewrites the TanStack Start HTML-only message for status 406", async () => {
    expect(
      (
        await errorFor(
          jsonResponse({ error: "Only HTML requests are supported here" }, { status: 406 }),
        )
      ).message,
    ).toBe("Cirque weather API is unreachable from this host.");
    expect(
      (
        await errorFor(
          jsonResponse({ error: "Only HTML requests are supported here" }, { status: 400 }),
        )
      ).message,
    ).toBe("Only HTML requests are supported here");
  });
});

describe("fetchCompare response shapes", () => {
  const items = getFixtureCompare().slice(0, 2) as CompareResortItem[];

  async function compareFrom(body: unknown) {
    const stub = createFetchStub(() => jsonResponse(body));
    const result = await fetchCompare({ baseUrl: BASE_URL, fetchImpl: stub.fetchImpl });
    expect(stub.calls.map((c) => c.url)).toEqual([`${BASE_URL}/v1/compare`]);
    return result;
  }

  test("accepts a bare array", async () => {
    expect(await compareFrom(items)).toEqual({ data: items, fromFallback: false });
  });

  test("names the resorts the API could not forecast", async () => {
    const stub = createFetchStub(
      () =>
        new Response(JSON.stringify(items), {
          headers: { "Content-Type": "application/json", "X-Cirque-Unavailable-Slugs": "alta,vail" },
        }),
    );
    const result = await fetchCompare({ baseUrl: BASE_URL, fetchImpl: stub.fetchImpl });
    expect(result.unavailableSlugs).toEqual(["alta", "vail"]);
  });

  test("unwraps { resorts }", async () => {
    expect(await compareFrom({ resorts: items })).toEqual({ data: items, fromFallback: false });
  });

  test("unwraps { items }", async () => {
    expect(await compareFrom({ items })).toEqual({ data: items, fromFallback: false });
  });

  test("prefers resorts over items when both are present", async () => {
    const result = await compareFrom({ resorts: [items[0]], items: [items[1]] });
    expect(result.data).toEqual([items[0] as CompareResortItem]);
  });

  test("an empty envelope yields an empty list, not fixtures", async () => {
    expect(await compareFrom({})).toEqual({ data: [], fromFallback: false });
  });
});

describe("endpoint URLs", () => {
  test("fetchDashboard requests every tracked resort with limit=100", async () => {
    const stub = createFetchStub(() => jsonResponse({ leaders: [] }));
    await fetchDashboard({ baseUrl: BASE_URL, fetchImpl: stub.fetchImpl });
    expect(stub.calls.map((c) => c.url)).toEqual([`${BASE_URL}/v1/dashboard?limit=100`]);
  });

  test("slug-based endpoints URL-encode the slug as a single path segment", async () => {
    const stub = createFetchStub(() => jsonResponse({}));
    const options = { baseUrl: BASE_URL, fetchImpl: stub.fetchImpl };
    const slug = "mt hood/../admin?x=1#frag";
    const encoded = "mt%20hood%2F..%2Fadmin%3Fx%3D1%23frag";

    await fetchForecast(slug, options);
    await fetchObservations(slug, options);
    await fetchAlerts(slug, options);
    await fetchTravelCorridor(slug, options);

    expect(stub.calls.map((c) => c.url)).toEqual([
      `${BASE_URL}/v1/resorts/${encoded}/forecast`,
      `${BASE_URL}/v1/resorts/${encoded}/observations`,
      `${BASE_URL}/v1/resorts/${encoded}/alerts`,
      `${BASE_URL}/v1/travel/corridors/${encoded}`,
    ]);
  });

  test("fetchAccuracy omits the query without a region and encodes one when given", async () => {
    const stub = createFetchStub(() => jsonResponse({}));
    const options = { baseUrl: BASE_URL, fetchImpl: stub.fetchImpl };

    await fetchAccuracy(undefined, options);
    await fetchAccuracy("", options);
    await fetchAccuracy("Sierra Nevada & Tahoe", options);

    expect(stub.calls.map((c) => c.url)).toEqual([
      `${BASE_URL}/v1/accuracy`,
      `${BASE_URL}/v1/accuracy`,
      `${BASE_URL}/v1/accuracy?region=Sierra%20Nevada%20%26%20Tahoe`,
    ]);
  });

  test("searchLocations trims and encodes the query, and skips the network for a blank one", async () => {
    const stub = createFetchStub(() => jsonResponse({ results: [] }));
    const options = { baseUrl: BASE_URL, fetchImpl: stub.fetchImpl };

    expect(await searchLocations("   ", options)).toEqual([]);
    expect(stub.calls).toHaveLength(0);

    expect(await searchLocations("  Val d'Isère & co ", options)).toEqual([]);
    expect(stub.calls.map((c) => c.url)).toEqual([
      `${BASE_URL}/v1/resorts/search?q=Val%20d'Is%C3%A8re%20%26%20co`,
    ]);
  });

  test("fetchResorts accepts both a bare array and a { resorts } envelope", async () => {
    const resort = { slug: "alta", name: "Alta" };
    const bare = createFetchStub(() => jsonResponse([resort]));
    const wrapped = createFetchStub(() => jsonResponse({ resorts: [resort] }));

    const fromBare = await fetchResorts({ baseUrl: BASE_URL, fetchImpl: bare.fetchImpl });
    const fromWrapped = await fetchResorts({ baseUrl: BASE_URL, fetchImpl: wrapped.fetchImpl });

    expect(fromBare.data as unknown).toEqual([resort]);
    expect(fromWrapped.data as unknown).toEqual([resort]);
    expect(bare.calls[0]?.url).toBe(`${BASE_URL}/v1/resorts`);
  });
});

test("a track record is never filled in with sample data", async () => {
  const request = fetchTrackRecord("alta", {
    baseUrl: BASE_URL,
    allowFixtureFallback: true,
    fetchImpl: (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch,
  });
  await expect(request).rejects.toThrow("offline");
});
