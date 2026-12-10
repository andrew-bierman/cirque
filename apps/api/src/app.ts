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
