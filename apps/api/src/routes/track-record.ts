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
} from "@cirque/weather-core";
import { and, eq, gte } from "drizzle-orm";
import { Elysia, status, t } from "elysia";
import { createDb } from "../db/client";
import { forecastLedger, verificationScores } from "../db/schema";
import type { Env, RuntimeDeps } from "../types";
import { respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";

export const TRACK_RECORD_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=600";
const DAY_MS = 24 * 3600_000;
const COALESCE_BUCKET_MS = 60_000;

const inFlightTrackRecords = new WeakMap<D1Database, Map<string, Promise<TrackRecordResponse>>>();

async function readTrackRecord(
  env: Env,
  resort: Resort,
  now: number,
): Promise<TrackRecordResponse> {
  if (!env.DB) throw new Error("No database is bound");
  const dbBinding = env.DB;
  let dbInFlight = inFlightTrackRecords.get(dbBinding);
  if (!dbInFlight) {
    dbInFlight = new Map();
    inFlightTrackRecords.set(dbBinding, dbInFlight);
  }
  const coalesceKey = `${resort.slug}:${Math.floor(now / COALESCE_BUCKET_MS)}`;
  const existing = dbInFlight.get(coalesceKey);
  if (existing) {
    return existing;
  }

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
    return buildTrackRecord(resort, rows);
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
        return status(404, { error: "Resort not found", slug: params.slug });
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
        set.headers["Cache-Control"] = "no-store";
        return status(503, {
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
          "Up to 14 recent 24-hour mid-mountain forecasts beside the snow that fell, one per local day. `truth: \"station\"` is a measured change in snow depth; `model_analysis` is Open-Meteo's own estimate, not a measurement. `score` is null until 5 days are checked, or when none was a snow day.",
      },
    },
  );
}
