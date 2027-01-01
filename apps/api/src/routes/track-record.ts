import {
  type Resort,
  type TrackRecordResponse,
  type TrackRecordUnavailableResponse,
  getResortBySlug,
} from "@cirque/contracts";
import {
  TRACK_RECORD_MAX_DAYS,
  TRACK_RECORD_START,
  buildTrackRecord,
  perRequest,
} from "@cirque/weather-core";
import { and, eq, gte } from "drizzle-orm";
import { Elysia, t } from "elysia";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import { getLedgerCacheGeneration, parseNumericRecord } from "../storage/ledger";
import type { Env, RuntimeDeps } from "../types";
import { errorResponse, markImmutableJsonPayload, respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";

export const TRACK_RECORD_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=600";
const DAY_MS = 24 * 3600_000;
const COALESCE_BUCKET_MS = 60_000;
const TRACK_RECORD_CACHE_TTL_MS = 120_000;
const MAX_TRACK_RECORD_CACHE_ENTRIES = 256;

interface TrackRecordCacheEntry {
  value: TrackRecordResponse;
  expiresAt: number;
  generation: number;
}

let trackRecordCache = new WeakMap<D1Database, Map<string, TrackRecordCacheEntry>>();
let inFlightTrackRecords = perRequest(() => new WeakMap<D1Database, Map<string, Promise<TrackRecordResponse>>>());

/** Clears isolate-local track-record caches and coalesced flights (intended for tests/E2E resets). */
export function clearTrackRecordCache(): void {
  trackRecordCache = new WeakMap();
  inFlightTrackRecords = perRequest(() => new WeakMap());
}

function setBoundedTrackRecordEntry(
  cache: Map<string, TrackRecordCacheEntry>,
  key: string,
  entry: TrackRecordCacheEntry,
  now: number,
  currentGen: number,
): void {
  cache.delete(key);
  if (cache.size >= MAX_TRACK_RECORD_CACHE_ENTRIES) {
    for (const [existingKey, existing] of cache) {
      if (existing.expiresAt <= now || existing.generation !== currentGen) {
        cache.delete(existingKey);
      }
    }
    while (cache.size >= MAX_TRACK_RECORD_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, entry);
}

async function readTrackRecord(
  env: Env,
  resort: Resort,
  now: number,
): Promise<TrackRecordResponse> {
  if (!env.DB) throw new Error("No database is bound");
  const dbBinding = env.DB;
  const coalesceKey = `${resort.slug}:${Math.floor(now / COALESCE_BUCKET_MS)}`;
  const currentGen = getLedgerCacheGeneration(dbBinding);
  const wallNow = Date.now();
  let dbCache = trackRecordCache.get(dbBinding);
  const cached = dbCache?.get(coalesceKey);
  if (cached) {
    if (cached.expiresAt > wallNow && cached.generation === currentGen) {
      dbCache?.delete(coalesceKey);
      dbCache?.set(coalesceKey, cached);
      return cached.value;
    }
    dbCache?.delete(coalesceKey);
  }

  let dbInFlight = inFlightTrackRecords().get(dbBinding);
  if (!dbInFlight) {
    dbInFlight = new Map();
    inFlightTrackRecords().set(dbBinding, dbInFlight);
  }
  const existing = dbInFlight.get(coalesceKey);
  if (existing) {
    return existing;
  }

  const startGen = currentGen;
  // A window takes a day to close, and the first and last local days may be partial
  const earliest = new Date(now - (TRACK_RECORD_MAX_DAYS + 3) * DAY_MS).toISOString();
  const loadPromise = (async () => {
    const rows = await createDb(dbBinding)
      .select({
        issuedAt: forecastLedger.issuedAt,
        p10Cm: forecastLedger.cirqueP10Cm,
        p50Cm: forecastLedger.cirqueP50Cm,
        p90Cm: forecastLedger.cirqueP90Cm,
        observedCm: verificationScores.observedSnowCm,
        observedSweMm: verificationScores.observedSweMm,
        targetWindowStart: forecastLedger.targetWindowStart,
        targetWindowEnd: forecastLedger.targetWindowEnd,
        modelTotalsJson: forecastLedger.modelTotalsJson,
      })
      .from(forecastLedger)
      .leftJoin(verificationScores, eq(verificationScores.ledgerId, forecastLedger.id))
      .where(
        and(
          eq(forecastLedger.resortSlug, resort.slug),
          eq(forecastLedger.horizonHours, 24),
          eq(forecastLedger.bandKey, "mid"),
          gte(
            forecastLedger.targetWindowEnd,
            earliest > TRACK_RECORD_START ? earliest : TRACK_RECORD_START,
          ),
        ),
      );
    const trackRecord = buildTrackRecord(
      resort,
      rows.map(({ modelTotalsJson, ...row }) => {
        const totals = Object.values(parseNumericRecord(modelTotalsJson));
        return { ...row, maxModelCm: totals.length > 0 ? Math.max(...totals) : null };
      }),
    );
    // Never sticky-cache an empty track record so newly scored/seeded days appear immediately.
    const checkedCount = trackRecord.days.length + (trackRecord.ungradedDays?.length ?? 0);
    if (checkedCount > 0 && getLedgerCacheGeneration(dbBinding) === startGen) {
      markImmutableJsonPayload(trackRecord);
      if (!dbCache) {
        dbCache = new Map();
        trackRecordCache.set(dbBinding, dbCache);
      }
      const completedAt = Date.now();
      setBoundedTrackRecordEntry(
        dbCache,
        coalesceKey,
        {
          value: trackRecord,
          expiresAt: completedAt + TRACK_RECORD_CACHE_TTL_MS,
          generation: startGen,
        },
        completedAt,
        startGen,
      );
    }
    return trackRecord;
  })().finally(() => {
    if (dbInFlight?.get(coalesceKey) === loadPromise) {
      dbInFlight.delete(coalesceKey);
    }
  });

  dbInFlight.set(coalesceKey, loadPromise);
  return loadPromise;
}

/** Creates the track record router (`GET /v1/resorts/:slug/track-record`). */
export function createTrackRecordRouter(deps?: RuntimeDeps) {
  return new Elysia({ prefix: "/v1/resorts", aot: false }).get(
    "/:slug/track-record",
    async ({ params, request, set }) => {
      const resort = getResortBySlug(params.slug);
      if (!resort) {
        return errorResponse(set, 404, { error: "Resort not found", slug: params.slug });
      }
      try {
        const trackRecord = await readTrackRecord(
          getRequestRuntime().env,
          resort,
          deps?.now?.() ?? Date.now(),
        );
        return respondWithConditionalJson({
          request,
          set,
          payload: trackRecord,
          cacheControl: TRACK_RECORD_CACHE_CONTROL,
        });
      } catch (error) {
        console.warn("[track-record] could not be read", {
          resortSlug: resort.slug,
          error: error instanceof Error ? error.message : String(error),
        });
        return errorResponse(set, 503, {
          error: "track_record_unavailable",
          message: "The record of past forecasts could not be read.",
        } satisfies TrackRecordUnavailableResponse);
      }
    },
    {
      params: t.Object({ slug: t.String() }),
      detail: {
        summary: "Forecast track record",
        description:
          "Up to 14 recent 24-hour mid-mountain forecasts, one per local day. `days` are graded against new snow measured at a SNOTEL station (`observedSource` says whether from depth or water gain). `ungradedDays` have no trustworthy observation (the station registered no new snow, or there is no station) and are neither hits nor misses. No resort snow reports are used. `score` is null until 5 days are graded, or when none was a snow day.",
      },
    },
  );
}
