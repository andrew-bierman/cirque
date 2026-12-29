import { getResortBySlug } from "@cirque/contracts";
import { Elysia, status, t } from "elysia";
import { z } from "zod";
import {
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
} from "../storage/cache";
import { respondWithConditionalJson } from "./http-cache";
import { parseDecimalNumber } from "./query-number";
import { getRequestRuntime } from "./runtime";

const MIN_LEDGER_LIMIT = 1;
const MAX_LEDGER_LIMIT = 100;
const RESORT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const LedgerQuerySchema = z.object({
  resort: z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      return trimmed ? trimmed.toLowerCase() : undefined;
    })
    .refine((value) => value === undefined || RESORT_SLUG_REGEX.test(value), {
      message: "Invalid 'resort' query parameter",
    }),
  limit: z
    .union([z.string(), z.number()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      const trimmed = String(value).trim();
      if (!trimmed) return undefined;
      const numeric = parseDecimalNumber(trimmed);
      if (!Number.isFinite(numeric)) return Number.NaN;
      return Math.min(MAX_LEDGER_LIMIT, Math.max(MIN_LEDGER_LIMIT, Math.floor(numeric)));
    })
    .refine((value) => value === undefined || Number.isFinite(value), {
      message: "Invalid 'limit' query parameter",
    }),
});

export function createAccuracyRouter() {
  return new Elysia({ prefix: "/v1/accuracy", aot: false })
    .get("/", async ({ request, set }) => {
      const { env } = getRequestRuntime();
      const payload = await getLatestScorecard(env);
      return respondWithConditionalJson({ request, set, payload });
    })
    .get("/live-summary", async ({ request, set }) => {
      const { env } = getRequestRuntime();
      const payload = await getLiveVerificationSummary(env);
      return respondWithConditionalJson({ request, set, payload });
    })
    .get(
      "/ledger",
      async ({ query, request, set }) => {
        const parsed = LedgerQuerySchema.safeParse(query);
        if (!parsed.success) {
          const message = parsed.error.issues[0]?.message ?? "Invalid ledger query parameters";
          return status(400, { error: message });
        }

        const { resort, limit } = parsed.data;
        if (resort && !getResortBySlug(resort)) {
          return status(404, { error: "Resort not found", resort });
        }

        const { env } = getRequestRuntime();
        const payload = await getVerificationLedger(env, {
          resort,
          limit,
        });
        return respondWithConditionalJson({
          request,
          set,
          payload,
          cacheControl: "public, max-age=120, stale-while-revalidate=300",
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
