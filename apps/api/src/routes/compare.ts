import { RESORTS_CATALOG, type Resort, getResortBySlug } from "@cirque/contracts";
import { Hono } from "hono";
import { forecastToCompareItem } from "../pipeline/forecast";
import { getOrFetchForecast } from "../pipeline/service";
import type { AppBindings, RuntimeDeps } from "../types";

export function createCompareRouter(deps?: RuntimeDeps): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/", async (c) => {
    const slugsParam = c.req.query("slugs")?.trim();
    const refresh = c.req.query("refresh") === "true";

    let resorts: Resort[];
    if (slugsParam) {
      const requested = slugsParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const unique = Array.from(new Set(requested));
      resorts = unique.map((slug) => getResortBySlug(slug)).filter((r): r is Resort => Boolean(r));
      if (resorts.length === 0) {
        return c.json({ error: "No matching resorts found for slugs", slugs: unique }, 404);
      }
    } else {
      resorts = RESORTS_CATALOG.filter((r) => r.featured);
    }

    const items = await Promise.all(
      resorts.map(async (resort) => {
        const forecast = await getOrFetchForecast(resort, c.env ?? {}, {
          refresh,
          fetchFn: deps?.fetchFn,
        });
        return forecastToCompareItem(forecast, resort);
      }),
    );

    return c.json(items);
  });

  return router;
}
