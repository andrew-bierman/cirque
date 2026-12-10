import { Hono } from "hono";
import { getLatestScorecard } from "../storage/cache";
import type { AppBindings } from "../types";

export function createAccuracyRouter(): Hono<AppBindings> {
  const router = new Hono<AppBindings>();

  router.get("/", async (c) => {
    const scorecard = await getLatestScorecard(c.env ?? {});
    return c.json(scorecard);
  });

  return router;
}
