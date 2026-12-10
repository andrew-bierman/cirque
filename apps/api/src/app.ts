import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAccuracyRouter } from "./routes/accuracy";
import { createAlertsRouter } from "./routes/alerts";
import { createCompareRouter } from "./routes/compare";
import { createForecastRouter } from "./routes/forecast";
import { createHealthRouter } from "./routes/health";
import { createObservationsRouter } from "./routes/observations";
import { createPointForecastRouter } from "./routes/point-forecast";
import { createResortsRouter } from "./routes/resorts";
import { createSearchRouter } from "./routes/search";
import type { AppBindings, RuntimeDeps } from "./types";

const RATE_WINDOW_MS = 60_000;
const DYNAMIC_LIMIT = 60;
const GENERAL_LIMIT = 180;

interface RateEntry {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateEntry>();

function checkRateLimit(key: string, limit: number, now: number): { allowed: boolean; remaining: number } {
  if (rateBuckets.size > 4096) {
    for (const [k, entry] of rateBuckets) {
      if (entry.resetAt <= now) rateBuckets.delete(k);
    }
  }

  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true, remaining: limit - 1 };
  }

  existing.count += 1;
  if (existing.count > limit) {
    return { allowed: false, remaining: 0 };
  }
  return { allowed: true, remaining: limit - existing.count };
}

export function createApp(deps?: RuntimeDeps): Hono<AppBindings> {
  const app = new Hono<AppBindings>();

  app.use(
    "/v1/*",
    cors({
      origin: "*",
      allowMethods: ["GET", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    }),
  );

  app.use("/v1/*", async (c, next) => {
    const clientIp = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (!clientIp) {
      return next();
    }

    const path = c.req.path;
    const isDynamic = path.startsWith("/v1/forecast/point") || path.startsWith("/v1/resorts/search");
    const limit = isDynamic ? DYNAMIC_LIMIT : GENERAL_LIMIT;
    const bucketKey = `${clientIp}:${isDynamic ? "dyn" : "gen"}`;
    const result = checkRateLimit(bucketKey, limit, Date.now());

    c.header("X-RateLimit-Limit", String(limit));
    c.header("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
      c.header("Retry-After", "60");
      return c.json({ error: "Rate limit exceeded. Try again in 60 seconds." }, 429);
    }

    return next();
  });

  app.get("/", (c) =>
    c.json({
      service: "cirque-api",
      docs: "/v1/health",
      endpoints: [
        "/v1/health",
        "/v1/resorts",
        "/v1/resorts/search",
        "/v1/resorts/:slug/forecast",
        "/v1/resorts/:slug/observations",
        "/v1/resorts/:slug/alerts",
        "/v1/forecast/point",
        "/v1/compare",
        "/v1/accuracy",
      ],
    }),
  );

  app.route("/v1/health", createHealthRouter());
  // Mount /v1/resorts/search before /:slug routes so "search" is never matched as a slug
  app.route("/v1/resorts", createSearchRouter(deps));
  app.route("/v1/resorts", createResortsRouter());
  app.route("/v1/resorts", createForecastRouter(deps));
  app.route("/v1/resorts", createObservationsRouter(deps));
  app.route("/v1/resorts", createAlertsRouter(deps));
  app.route("/v1/forecast", createPointForecastRouter(deps));
  app.route("/v1/compare", createCompareRouter(deps));
  app.route("/v1/accuracy", createAccuracyRouter());

  app.notFound((c) => c.json({ error: "Not found", path: c.req.path }, 404));

  app.onError((err, c) => {
    console.error("Unhandled API error:", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
