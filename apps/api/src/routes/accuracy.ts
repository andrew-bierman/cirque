import { Elysia } from "elysia";
import { getLatestScorecard } from "../storage/cache";
import { getRequestRuntime } from "./runtime";

export function createAccuracyRouter() {
  return new Elysia({ prefix: "/v1/accuracy", aot: false }).get("/", async () => {
    const { env } = getRequestRuntime();
    return getLatestScorecard(env);
  });
}
