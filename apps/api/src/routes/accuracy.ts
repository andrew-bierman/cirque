import { Elysia, t } from "elysia";
import { getLatestScorecard, getVerificationLedger } from "../storage/cache";
import { getRequestRuntime } from "./runtime";

const MIN_LEDGER_LIMIT = 1;
const MAX_LEDGER_LIMIT = 100;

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
        const clampedLimit =
          rawLimit !== undefined && Number.isFinite(rawLimit)
            ? Math.min(MAX_LEDGER_LIMIT, Math.max(MIN_LEDGER_LIMIT, Math.floor(rawLimit)))
            : undefined;
        return getVerificationLedger(env, {
          resort: query.resort,
          limit: clampedLimit,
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
