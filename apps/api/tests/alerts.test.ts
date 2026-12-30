import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { type AlertsResponse, AlertsResponseSchema } from "@cirque/contracts";
import { createApp } from "../src/app";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { clearInMemoryCaches, putCachedAlerts } from "../src/storage/cache";
import type { Env } from "../src/types";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const HOUR_MS = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR_MS).toISOString();

const OUTAGES: Array<[string, FetcherLike]> = [
  ["HTTP 500", async () => new Response("down", { status: 500 })],
  [
    "a timeout",
    async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    },
  ],
  ["bad JSON", async () => new Response('{"features":[')],
  ["a body without a feature list", async () => Response.json({ title: "maintenance" })],
];

function createEnv(): Env {
  const store = new Map<string, string>();
  return {
    FORECAST_BUCKET: {
      get: async (key: string) => {
        const raw = store.get(key);
        return raw === undefined ? null : { json: async () => JSON.parse(raw) };
      },
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    } as unknown as R2Bucket,
  };
}

/** What an earlier version of the API stored: no `status`. */
function savedAnswer(...expiresInHours: number[]): AlertsResponse {
  return {
    resortSlug: "alta",
    resortName: "Alta Ski Area",
    updatedAt: at(0),
    alerts: expiresInHours.map((hours) => ({
      id: `expires-in-${hours}h`,
      event: "Winter Storm Warning",
      severity: "severe" as const,
      headline: "Winter Storm Warning",
      description: "",
      startsAt: at(-1),
      expiresAt: at(hours),
      source: "NWS Salt Lake City UT",
    })),
  };
}

async function read(fetchFn: FetcherLike, env: Env, path = "/v1/resorts/alta/alerts") {
  const res = await createApp({ fetchFn }).request(path, undefined, env);
  expect(res.status).toBe(200);
  const { status, alerts, updatedAt } = AlertsResponseSchema.parse(await res.json());
  return {
    status,
    ids: alerts.map((alert) => alert.id),
    updatedAt,
    cacheControl: res.headers.get("Cache-Control"),
  };
}

describe("GET /v1/resorts/:slug/alerts says what it knows", () => {
  beforeEach(() => {
    clearInMemoryCaches();
    setSystemTime(NOW);
  });
  afterEach(() => {
    clearInMemoryCaches();
    setSystemTime();
  });

  describe.each(OUTAGES)("when NWS answers with %s", (_, fetchFn) => {
    it("is unavailable, not all-clear, with nothing saved", async () => {
      expect(await read(fetchFn, createEnv())).toMatchObject({
        status: "unavailable",
        ids: [],
        cacheControl: "no-store",
      });
    });

    it("keeps an unexpired saved alert, drops an expired one, and says when NWS was last reached", async () => {
      const env = createEnv();
      await putCachedAlerts(env, "alta", savedAnswer(2, 8));
      setSystemTime(NOW + 3 * HOUR_MS);
      expect(await read(fetchFn, env)).toEqual({
        status: "unavailable",
        ids: ["expires-in-8h"],
        updatedAt: at(0),
        cacheControl: "no-store",
      });
    });

    it("forgets a saved answer after 12 hours", async () => {
      const env = createEnv();
      await putCachedAlerts(env, "alta", savedAnswer(48));
      setSystemTime(NOW + 12 * HOUR_MS);
      expect((await read(fetchFn, env)).ids).toEqual(["expires-in-48h"]);
      setSystemTime(NOW + 12 * HOUR_MS + 1);
      expect(await read(fetchFn, env)).toMatchObject({
        status: "unavailable",
        ids: [],
        updatedAt: at(0),
      });
    });
  });

  it("calls a real empty answer current", async () => {
    const answer = await read(async () => Response.json({ features: [] }), createEnv());
    expect(answer).toMatchObject({ status: "current", ids: [], updatedAt: at(0) });
  });

  it("never shows an alert that expired inside the cache lifetime", async () => {
    const env = createEnv();
    await putCachedAlerts(env, "alta", savedAnswer(0.1, 8));
    setSystemTime(NOW + 0.2 * HOUR_MS);
    const answer = await read(async () => new Response("unused", { status: 500 }), env);
    expect(answer).toMatchObject({ status: "current", ids: ["expires-in-8h"] });
  });

  it("says Niseko is not covered without asking NWS", async () => {
    let calls = 0;
    const answer = await read(
      async () => {
        calls += 1;
        return Response.json({ features: [] });
      },
      createEnv(),
      "/v1/resorts/niseko/alerts",
    );
    expect(answer).toMatchObject({ status: "not_covered", ids: [] });
    expect(calls).toBe(0);
  });

  it("reuses unexpired cached current alerts and produces stable ETag across 304 checks", async () => {
    const env = createEnv();
    const cached: AlertsResponse = {
      ...savedAnswer(8),
      status: "current",
    };
    await putCachedAlerts(env, "alta", cached);
    const app = createApp({ fetchFn: async () => new Response("unused", { status: 500 }) });

    const first = await app.request("/v1/resorts/alta/alerts", undefined, env);
    expect(first.status).toBe(200);
    const etag = first.headers.get("ETag");
    expect(etag).toBeTruthy();

    const second = await app.request(
      "/v1/resorts/alta/alerts",
      { headers: { "If-None-Match": etag! } },
      env,
    );
    expect(second.status).toBe(304);
    expect(second.headers.get("ETag")).toBe(etag);
  });
});
