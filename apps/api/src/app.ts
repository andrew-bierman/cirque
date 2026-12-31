import { type ForecastUnavailableResponse, UNAVAILABLE_SLUGS_HEADER } from "@cirque/contracts";
import { ForecastUnavailableError } from "@cirque/weather-core";
import { cors } from "@elysiajs/cors";
import { openapi } from "@elysiajs/openapi";
import { serverTiming } from "@elysiajs/server-timing";
import { Elysia, status } from "elysia";
import { createAccuracyRouter } from "./routes/accuracy";
import { createAlertsRouter } from "./routes/alerts";
import { createCompareRouter } from "./routes/compare";
import { createDashboardRouter } from "./routes/dashboard";
import { createForecastRouter } from "./routes/forecast";
import { createHealthRouter } from "./routes/health";
import { createObservationsRouter } from "./routes/observations";
import { createPointForecastRouter } from "./routes/point-forecast";
import { createResortsRouter } from "./routes/resorts";
import { type ExecutionContextLike, runWithRequestRuntime } from "./routes/runtime";
import { createSearchRouter } from "./routes/search";
import { createStormRouter } from "./routes/storm";
import { createTrackRecordRouter } from "./routes/track-record";
import { createTravelRouter } from "./routes/travel";
import { FORECAST_FAILURE_TTL_MS } from "./storage/cache";
import type { Env, RuntimeDeps } from "./types";
import { API_PACKAGE_VERSION } from "./version";

const RATE_WINDOW_MS = 60_000;
const DYNAMIC_LIMIT = 60;
const GENERAL_LIMIT = 180;
const MAX_RATE_BUCKETS = 4096;

const ROOT_INDEX_PAYLOAD = {
  service: "cirque-api",
  docs: "/v1/health",
  endpoints: [
    "/v1/health",
    "/v1/travel/corridors",
    "/v1/travel/corridors/:id",
    "/v1/resorts",
    "/v1/resorts/search",
    "/v1/resorts/:slug/forecast",
    "/v1/resorts/:slug/storm",
    "/v1/resorts/:slug/observations",
    "/v1/resorts/:slug/alerts",
    "/v1/resorts/:slug/track-record",
    "/v1/forecast/point",
    "/v1/compare",
    "/v1/dashboard",
    "/v1/accuracy",
    "/v1/accuracy/live-summary",
    "/v1/accuracy/ledger",
  ],
} as const;

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) {
    const trimmed = cfIp.trim();
    if (trimmed) return trimmed;
  }
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const commaIdx = forwarded.indexOf(",");
    const first = (commaIdx === -1 ? forwarded : forwarded.slice(0, commaIdx)).trim();
    if (first) return first;
  }
  return "anonymous";
}

export interface RateEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkRateLimit(
  rateBuckets: Map<string, RateEntry>,
  key: string,
  limit: number,
  now: number,
  maxBuckets: number = MAX_RATE_BUCKETS,
): RateLimitResult {
  const existing = rateBuckets.get(key);
  if (existing && existing.resetAt > now) {
    existing.count += 1;
    if (existing.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    return { allowed: true, remaining: limit - existing.count, retryAfterSeconds: 0 };
  }

  if (existing) {
    rateBuckets.delete(key);
  }

  const cap = Number.isFinite(maxBuckets) ? Math.max(1, Math.floor(maxBuckets)) : MAX_RATE_BUCKETS;
  if (rateBuckets.size >= cap) {
    // Buckets share a fixed window and are inserted in time order, so expired entries sit at the front.
    for (const [k, entry] of rateBuckets) {
      if (entry.resetAt <= now) {
        rateBuckets.delete(k);
      } else {
        break;
      }
    }
    while (rateBuckets.size >= cap) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey === undefined) break;
      rateBuckets.delete(oldestKey);
    }
  }

  rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
  return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
}

export function createElysiaApp(deps?: RuntimeDeps) {
  const rateBuckets = new Map<string, RateEntry>();

  return (
    new Elysia({ aot: false })
      .use(
        cors({
          aot: false,
          origin: "*",
          methods: ["GET", "HEAD", "OPTIONS"],
          allowedHeaders: ["Content-Type", "Authorization", "If-None-Match"],
          exposeHeaders: [
            "ETag",
            "Cache-Control",
            "Server-Timing",
            "Retry-After",
            UNAVAILABLE_SLUGS_HEADER,
          ],
        }),
      )
      .use(serverTiming({ enabled: true }))
      .use(
        openapi({
          documentation: {
            info: {
              title: "Cirque API",
              version: API_PACKAGE_VERSION,
              description:
                "Ensemble mountain snow forecasting, station observations, and canyon travel intelligence API.",
              license: {
                name: "GPL-3.0-or-later",
                url: "https://www.gnu.org/licenses/gpl-3.0.html",
              },
            },
          },
        }),
      )
      .onBeforeHandle({ as: "global" }, ({ path, request, set }) => {
        if (!path.startsWith("/v1/")) return;

        const clientIp = extractClientIp(request);

        const isDynamic =
          path.startsWith("/v1/forecast/point") || path.startsWith("/v1/resorts/search");
        const limit = isDynamic ? DYNAMIC_LIMIT : GENERAL_LIMIT;
        const bucketKey = `${clientIp}:${isDynamic ? "dyn" : "gen"}`;
        const result = checkRateLimit(rateBuckets, bucketKey, limit, Date.now());

        set.headers["X-RateLimit-Limit"] = String(limit);
        set.headers["X-RateLimit-Remaining"] = String(result.remaining);
        if (!result.allowed) {
          set.headers["Cache-Control"] = "no-store";
          set.headers["Retry-After"] = String(result.retryAfterSeconds);
          return status(429, {
            error: `Rate limit exceeded. Try again in ${result.retryAfterSeconds} seconds.`,
          });
        }
      })
      .onError(({ code, error, path, set }) => {
        set.headers["Cache-Control"] = "no-store";
        if (error instanceof ForecastUnavailableError) {
          const retryAfterSeconds = FORECAST_FAILURE_TTL_MS / 1000;
          set.headers["Retry-After"] = String(retryAfterSeconds);
          return status(503, {
            error: "forecast_unavailable",
            message: "Weather models could not be reached, and there is no recent forecast to show.",
            retryAfterSeconds,
          } satisfies ForecastUnavailableResponse);
        }
        if (code === "NOT_FOUND") {
          return status(404, { error: "Not found", path });
        }
        if (code === "VALIDATION" || code === "PARSE") {
          const message =
            code === "PARSE" ? "Malformed request payload" : "Invalid request parameters";
          return status(400, { error: message, path });
        }
        // Workers Logs can print only the stack of an Error, so the message goes in by itself.
        const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        console.error(`Unhandled API error on ${path}: ${reason}`, error);
        return status(500, { error: "Internal server error" });
      })
      .get("/", () => ROOT_INDEX_PAYLOAD)
      .use(createHealthRouter())
      .use(createTravelRouter(deps))
      // Mount /v1/resorts/search before /:slug routes so "search" is never matched as a slug
      .use(createSearchRouter(deps))
      .use(createResortsRouter())
      .use(createForecastRouter(deps))
      .use(createStormRouter(deps))
      .use(createObservationsRouter(deps))
      .use(createAlertsRouter(deps))
      .use(createTrackRecordRouter(deps))
      .use(createPointForecastRouter(deps))
      .use(createCompareRouter(deps))
      .use(createDashboardRouter(deps))
      .use(createAccuracyRouter())
  );
}

export type CirqueApiApp = ReturnType<typeof createElysiaApp>;

export interface CirqueWorkerApp {
  fetch(request: Request, env?: Env, executionCtx?: ExecutionContextLike): Promise<Response>;
  request(input: string | Request, init?: RequestInit, env?: Env): Promise<Response>;
}

function withServerTiming(response: Response, startMs: number): Response {
  if (response.headers.has("Server-Timing")) {
    return response;
  }
  const durationMs = Math.max(0, performance.now() - startMs).toFixed(2);
  const headers = new Headers(response.headers);
  headers.set("Server-Timing", `total;dur=${durationMs}`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function createApp(deps?: RuntimeDeps): CirqueWorkerApp {
  const elysia = createElysiaApp(deps);

  async function fetch(
    request: Request,
    env: Env = {},
    executionCtx?: ExecutionContextLike,
  ): Promise<Response> {
    const startMs = performance.now();
    if (request.method === "HEAD") {
      const getRequest = new Request(request.url, {
        method: "GET",
        headers: request.headers,
      });
      const response = await runWithRequestRuntime({ env, executionCtx }, () =>
        elysia.handle(getRequest),
      );
      const headers = new Headers(response.headers);
      if (!headers.has("Content-Length") && response.status !== 204 && response.status !== 304) {
        const body = await response.arrayBuffer();
        headers.set("Content-Length", String(body.byteLength));
      } else {
        await response.body?.cancel();
      }
      if (!headers.has("Server-Timing")) {
        const durationMs = Math.max(0, performance.now() - startMs).toFixed(2);
        headers.set("Server-Timing", `total;dur=${durationMs}`);
      }
      return new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    const response = await runWithRequestRuntime({ env, executionCtx }, () =>
      elysia.handle(request),
    );
    return withServerTiming(response, startMs);
  }

  async function request(
    input: string | Request,
    init?: RequestInit,
    env: Env = {},
  ): Promise<Response> {
    const req =
      input instanceof Request
        ? init
          ? new Request(input, init)
          : input
        : new Request(
            input.startsWith("http://") || input.startsWith("https://")
              ? input
              : `http://localhost${input.startsWith("/") ? input : `/${input}`}`,
            init,
          );
    return fetch(req, env);
  }

  return { fetch, request };
}
