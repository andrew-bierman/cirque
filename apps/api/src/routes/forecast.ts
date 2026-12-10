import { getResortBySlug } from "@cirque/contracts";
import { Hono } from "hono";
import { getOrFetchForecast } from "../pipeline/service";
import type { AppBindings, RuntimeDeps } from "../types";

export function createForecastRouter(deps?: RuntimeDeps): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/:slug/forecast", async (c) => {
    const slug = c.req.param("slug");
    const resort = getResortBySlug(slug);
    if (!resort) {
      return c.json({ error: "Resort not found", slug }, 404);
    }

    const refresh = c.req.query("refresh") === "true";
    let waitUntil: ((p: Promise<unknown>) => void) | undefined;
    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        waitUntil = (p) => ctx.waitUntil(p);
      }
    } catch {
      // Hono throws when executionCtx is absent (e.g. direct app.request in tests)
    }

    const forecast = await getOrFetchForecast(resort, c.env ?? {}, {
      refresh,
      fetchFn: deps?.fetchFn,
      waitUntil,
    });

    return c.json(forecast);
  });

  return router;
}
