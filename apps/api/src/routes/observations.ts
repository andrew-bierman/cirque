import { getResortBySlug } from "@cirque/contracts";
import { Hono } from "hono";
import { getOrFetchObservations } from "../pipeline/service";
import type { AppBindings, RuntimeDeps } from "../types";

export function createObservationsRouter(deps?: RuntimeDeps): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/:slug/observations", async (c) => {
    const slug = c.req.param("slug");
    const resort = getResortBySlug(slug);
    if (!resort) {
      return c.json({ error: "Resort not found", slug }, 404);
    }

    const refresh = c.req.query("refresh") === "true";
    const observations = await getOrFetchObservations(resort, c.env ?? {}, {
      refresh,
      fetchFn: deps?.fetchFn,
    });

    return c.json(observations);
  });

  return router;
}
