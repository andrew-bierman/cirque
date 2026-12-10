import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAccuracyRouter } from "./routes/accuracy";
import { createCompareRouter } from "./routes/compare";
import { createForecastRouter } from "./routes/forecast";
import { createHealthRouter } from "./routes/health";
import { createObservationsRouter } from "./routes/observations";
import { createResortsRouter } from "./routes/resorts";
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
        "/v1/resorts/:slug/forecast",
        "/v1/resorts/:slug/observations",
        "/v1/compare",
        "/v1/accuracy",
      ],
    }),
  );

  app.route("/v1/health", createHealthRouter());
  app.route("/v1/resorts", createResortsRouter());
  app.route("/v1/resorts", createForecastRouter(deps));
  app.route("/v1/resorts", createObservationsRouter(deps));
  app.route("/v1/compare", createCompareRouter(deps));
  app.route("/v1/accuracy", createAccuracyRouter());

  app.notFound((c) => c.json({ error: "Not found", path: c.req.path }, 404));

  app.onError((err, c) => {
    console.error("Unhandled API error:", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
