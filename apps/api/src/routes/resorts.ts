import { RESORTS_CATALOG, type Resort, ResortSchema } from "@cirque/contracts";
import { Hono } from "hono";
import { EUROPEAN_COUNTRIES } from "../pipeline/forecast";
import type { AppBindings } from "../types";

const SOUTHERN_HEMISPHERE_COUNTRIES = new Set(["CL", "AR", "NZ", "AU"]);

const CONTINENT_FILTERS: Record<string, (resort: Resort) => boolean> = {
  wasatch: (r) => r.region.toLowerCase().includes("wasatch"),
  "north-america": (r) => r.country === "US" || r.country === "CA",
  europe: (r) => EUROPEAN_COUNTRIES.has(r.country),
  japan: (r) => r.country === "JP",
  "southern-hemisphere": (r) => r.latitude < 0 || SOUTHERN_HEMISPHERE_COUNTRIES.has(r.country),
};

export function createResortsRouter(): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/", (c) => {
    const regionFilter = c.req.query("region")?.trim().toLowerCase();
    const continentFilter = c.req.query("continent")?.trim().toLowerCase();
    const featuredParam = c.req.query("featured");

    let results = RESORTS_CATALOG;

    if (regionFilter) {
      results = results.filter((r) => r.region.toLowerCase().includes(regionFilter));
    }

    if (continentFilter) {
      const predicate = CONTINENT_FILTERS[continentFilter];
      results = predicate ? results.filter(predicate) : [];
    }

    if (featuredParam === "true") {
      results = results.filter((r) => r.featured);
    }

    return c.json(results.map((r) => ResortSchema.parse(r)));
  });

  return router;
}
