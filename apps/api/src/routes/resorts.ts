import { RESORTS_CATALOG, ResortSchema } from "@cirque/contracts";
import { Hono } from "hono";
import type { AppBindings } from "../types";

export function createResortsRouter(): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/", (c) => {
    const regionFilter = c.req.query("region")?.trim().toLowerCase();
    const featuredParam = c.req.query("featured");

    let results = RESORTS_CATALOG;

    if (regionFilter) {
      results = results.filter((r) => r.region.toLowerCase().includes(regionFilter));
    }

    if (featuredParam === "true") {
      results = results.filter((r) => r.featured);
    }

    return c.json(results.map((r) => ResortSchema.parse(r)));
  });

  return router;
}
