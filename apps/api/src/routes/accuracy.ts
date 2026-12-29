import { getResortBySlug } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import { z } from "zod";
import {
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  listR2HistoricalArchive,
} from "../storage/cache";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { parseDecimalNumber } from "./query-number";
import { getRequestRuntime } from "./runtime";

const MIN_LEDGER_LIMIT = 1;
const MAX_LEDGER_LIMIT = 100;
const RESORT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ARCHIVE_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ArchiveQuerySchema = z.object({
  kind: z.enum(["forecasts", "verification"]).optional().default("forecasts"),
  date: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .refine((value) => value === undefined || ARCHIVE_DATE_REGEX.test(value), {
      message: "Invalid 'date' query parameter (expected YYYY-MM-DD)",
    }),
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
      return Math.min(200, Math.max(1, Math.floor(numeric)));
    })
    .refine((value) => value === undefined || Number.isFinite(value), {
      message: "Invalid 'limit' query parameter",
    }),
});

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
          return errorResponse(set, 400, { error: message });
        }

        const { resort, limit } = parsed.data;
        if (resort && !getResortBySlug(resort)) {
          return errorResponse(set, 404, { error: "Resort not found", slug: resort, resort });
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
    )
    .get(
      "/archive",
      async ({ query, request, set }) => {
        const parsed = ArchiveQuerySchema.safeParse(query);
        if (!parsed.success) {
          const message = parsed.error.issues[0]?.message ?? "Invalid archive query parameters";
          return errorResponse(set, 400, { error: message });
        }
        const { kind, date, resort, limit } = parsed.data;
        if (resort && !date) {
          return errorResponse(set, 400, {
            error: "'date' is required when filtering archive by 'resort'",
          });
        }
        if (resort && !getResortBySlug(resort)) {
          return errorResponse(set, 404, { error: "Resort not found", slug: resort, resort });
        }
        const { env } = getRequestRuntime();
        const payload = await listR2HistoricalArchive(env, { kind, date, resort, limit });
        return respondWithConditionalJson({
          request,
          set,
          payload,
          cacheControl: "public, max-age=120, stale-while-revalidate=300",
        });
      },
      {
        query: t.Object({
          kind: t.Optional(t.String()),
          date: t.Optional(t.String()),
          resort: t.Optional(t.String()),
          limit: t.Optional(t.Union([t.String(), t.Number()])),
        }),
      },
    );
}
