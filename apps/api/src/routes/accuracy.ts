import { getResortBySlug } from "@cirque/contracts";
import { Elysia, t } from "elysia";
import {
  type R2ArchiveIndexResponse,
  getLatestScorecard,
  getLiveVerificationSummary,
  getVerificationLedger,
  listR2HistoricalArchive,
} from "../storage/cache";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { parseDecimalNumber } from "./query-number";
import { getRequestRuntime } from "./runtime";

const MIN_LEDGER_LIMIT = 1;
const MAX_LEDGER_LIMIT = 500;
const MIN_ARCHIVE_LIMIT = 1;
const MAX_ARCHIVE_LIMIT = 200;
const ARCHIVE_CACHE_TTL_MS = 60_000;
const MAX_ARCHIVE_CACHE_ENTRIES = 64;
const RESORT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ARCHIVE_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

interface ArchiveCacheEntry {
  payload: R2ArchiveIndexResponse;
  expiresAt: number;
}

let archiveCacheByBucket = new WeakMap<object, Map<string, ArchiveCacheEntry>>();

export function clearArchiveRouteCache(): void {
  archiveCacheByBucket = new WeakMap();
}

function getBucketArchiveCache(bucket: object): Map<string, ArchiveCacheEntry> {
  let cache = archiveCacheByBucket.get(bucket);
  if (!cache) {
    cache = new Map();
    archiveCacheByBucket.set(bucket, cache);
  }
  return cache;
}

function setBoundedArchiveEntry(
  cache: Map<string, ArchiveCacheEntry>,
  key: string,
  entry: ArchiveCacheEntry,
  nowMs: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_ARCHIVE_CACHE_ENTRIES) {
    for (const [k, existing] of cache) {
      if (existing.expiresAt <= nowMs) {
        cache.delete(k);
      }
    }
    while (cache.size >= MAX_ARCHIVE_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

type ParseResult<T> = { ok: true; data: T } | { ok: false; error: string };

function parseOptionalResort(value: unknown): ParseResult<string | undefined> {
  if (value === undefined) return { ok: true, data: undefined };
  if (typeof value !== "string") {
    return { ok: false, error: "Invalid 'resort' query parameter" };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, data: undefined };
  const normalized = trimmed.toLowerCase();
  if (!RESORT_SLUG_REGEX.test(normalized)) {
    return { ok: false, error: "Invalid 'resort' query parameter" };
  }
  return { ok: true, data: normalized };
}

function parseOptionalLimit(
  value: unknown,
  min: number,
  max: number,
): ParseResult<number | undefined> {
  if (value === undefined) return { ok: true, data: undefined };
  if (typeof value !== "string" && typeof value !== "number") {
    return { ok: false, error: "Invalid 'limit' query parameter" };
  }
  const trimmed = typeof value === "string" ? value.trim() : String(value).trim();
  if (!trimmed) return { ok: true, data: undefined };
  const numeric = parseDecimalNumber(trimmed);
  if (!Number.isFinite(numeric)) {
    return { ok: false, error: "Invalid 'limit' query parameter" };
  }
  return { ok: true, data: Math.min(max, Math.max(min, Math.floor(numeric))) };
}

function parseLedgerQuery(query: {
  resort?: unknown;
  limit?: unknown;
}): ParseResult<{ resort?: string; limit?: number }> {
  const resort = parseOptionalResort(query.resort);
  if (!resort.ok) return resort;
  const limit = parseOptionalLimit(query.limit, MIN_LEDGER_LIMIT, MAX_LEDGER_LIMIT);
  if (!limit.ok) return limit;
  return { ok: true, data: { resort: resort.data, limit: limit.data } };
}

function parseArchiveQuery(query: {
  kind?: unknown;
  date?: unknown;
  resort?: unknown;
  limit?: unknown;
}): ParseResult<{
  kind: "forecasts" | "verification";
  date?: string;
  resort?: string;
  limit?: number;
}> {
  let kind: "forecasts" | "verification" = "forecasts";
  if (query.kind !== undefined) {
    if (query.kind !== "forecasts" && query.kind !== "verification") {
      return {
        ok: false,
        error: "Invalid 'kind' query parameter (expected 'forecasts' or 'verification')",
      };
    }
    kind = query.kind;
  }

  let date: string | undefined;
  if (query.date !== undefined) {
    if (typeof query.date !== "string") {
      return {
        ok: false,
        error: "Invalid 'date' query parameter (expected YYYY-MM-DD)",
      };
    }
    const trimmedDate = query.date.trim();
    if (trimmedDate) {
      if (!ARCHIVE_DATE_REGEX.test(trimmedDate)) {
        return {
          ok: false,
          error: "Invalid 'date' query parameter (expected YYYY-MM-DD)",
        };
      }
      date = trimmedDate;
    }
  }

  const resort = parseOptionalResort(query.resort);
  if (!resort.ok) return resort;
  const limit = parseOptionalLimit(query.limit, MIN_ARCHIVE_LIMIT, MAX_ARCHIVE_LIMIT);
  if (!limit.ok) return limit;

  return {
    ok: true,
    data: { kind, date, resort: resort.data, limit: limit.data },
  };
}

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
        const parsed = parseLedgerQuery(query);
        if (!parsed.ok) {
          return errorResponse(set, 400, { error: parsed.error });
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
        const parsed = parseArchiveQuery(query);
        if (!parsed.ok) {
          return errorResponse(set, 400, { error: parsed.error });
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
        const bucket = env.FORECAST_BUCKET as object | undefined;
        let payload: R2ArchiveIndexResponse;
        if (bucket) {
          const cache = getBucketArchiveCache(bucket);
          const cacheKey = `${kind}|${date ?? ""}|${resort ?? ""}|${limit ?? ""}`;
          const nowMs = Date.now();
          const cached = cache.get(cacheKey);
          if (cached && cached.expiresAt > nowMs) {
            cache.delete(cacheKey);
            cache.set(cacheKey, cached);
            payload = cached.payload;
          } else {
            if (cached) cache.delete(cacheKey);
            payload = await listR2HistoricalArchive(env, { kind, date, resort, limit });
            markImmutableJsonPayload(payload);
            const storedAt = Date.now();
            setBoundedArchiveEntry(
              cache,
              cacheKey,
              { payload, expiresAt: storedAt + ARCHIVE_CACHE_TTL_MS },
              storedAt,
            );
          }
        } else {
          payload = await listR2HistoricalArchive(env, { kind, date, resort, limit });
        }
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
