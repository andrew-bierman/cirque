import { Elysia, t } from "elysia";
import { getLatestScorecard, getVerificationLedger } from "../storage/cache";
import { getRequestRuntime } from "./runtime";

export function createAccuracyRouter() {
  return new Elysia({ prefix: "/v1/accuracy", aot: false })
    .get("/", async () => {
      const { env } = getRequestRuntime();
      return getLatestScorecard(env);
    })
    .get(
      "/ledger",
      async ({ query }) => {
        const { env } = getRequestRuntime();
        const rawLimit =
          query.limit !== undefined && String(query.limit).trim() !== ""
            ? Number(query.limit)
            : undefined;
        return getVerificationLedger(env, {
          resort: query.resort,
          limit: rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : undefined,
        });
      },
      {
        query: t.Object({
          resort: t.Optional(t.String()),
          limit: t.Optional(t.Union([t.String(), t.Number()])),
        }),
      },
    );
}
