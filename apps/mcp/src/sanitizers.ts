import { z } from "zod";
import {
  DEFAULT_POWDER_ALERT_SCORE,
  DEFAULT_POWDER_ALERT_SNOW_CM,
  MAX_POWDER_ALERT_ID_LENGTH,
  MAX_POWDER_ALERT_RULES,
  MAX_POWDER_ALERT_SNOW_CM,
} from "./powder-alerts";

export type JsonObject = Record<string, unknown>;

/** Zero-allocation structural guard for JSON objects (excludes null and arrays). */
export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const identifier = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const trimmedIdentifier = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** Live production models (mirrors the API's `ML_MODEL_VERSION`) with their unseen-holdout benchmarks. */
export const CIRQUE_MODELS = {
  conus: {
    id: "cirque-3.0-conus",
    model: "Cirque-3.0-Edge-CONUS",
    benchmark: "Unseen winter 2025-26 vs operational NOAA NBM 2.5 km (11,654 storms, 506 SNOTEL stations)",
    crpsCm: 2.7,
    maeCm: 4.29,
    coverage80pct: 0.804,
  },
  global: {
    id: "cirque-3.0-global",
    model: "Cirque-3.0-Edge-Global",
    benchmark: "CirqueBench-Global-v5 (15,074 holdout storms, 286 stations)",
    crpsCm: 3.15,
    maeCm: 4.75,
    coverage80pct: 0.816,
  },
} as const;

/** Plain-language messages. Raw internal reason codes are never shown to the model or the user. */
const MESSAGES: Record<string, string> = {
  not_found: "Cirque has no record for that identifier.",
  rate_limited: "The Cirque API is temporarily rate-limiting requests. Try again shortly.",
  upstream_unavailable: "The Cirque API did not answer in time. Try again shortly.",
  forecast_unavailable:
    "Weather models could not be reached and there is no recent forecast. Do not estimate conditions. Try again in a few minutes.",
  track_record_unavailable:
    "The record of past forecasts could not be read. This says nothing about how accurate they were. Try again in a few minutes.",
  invalid_response: "The Cirque API returned data in an unexpected shape, so nothing is reported.",
  response_too_large: "The Cirque API response was too large to return safely.",
  invalid_slug: "That resort identifier is not valid. Use a lowercase slug such as alta.",
  invalid_corridor: "That corridor identifier is not valid. Use an ID such as little-cottonwood-canyon.",
};

const UNQUALIFIED_SOURCE =
  "No qualified public source is currently available for this signal, so its status is unknown, not clear or open.";

const TRAVEL_REASON_MESSAGES: Record<string, string> = {
  no_active_closure_reported:
    "The live agency feed currently reports no active closure for this corridor; status remains unknown, not confirmed open. Follow posted signs and officers.",
  no_active_alerts_reported:
    "Available agency or weather feeds currently report no active alerts for this corridor; status remains unknown, not confirmed clear. Follow posted signs and officers.",
  no_active_traction_order_reported:
    "The live agency feed currently reports no active traction order for this corridor; status remains unknown, not confirmed unrestricted. Follow posted signs and officers.",
  checkpoint_data_cannot_establish_corridor_clearance:
    "Sampled chain-control checkpoints do not currently show an active chain requirement, but checkpoint data cannot establish that the entire corridor is clear; status remains unknown, not clear or open.",
  not_covered_by_chain_control_feed:
    "This signal is not covered by the available chain-control feed, so its status is unknown, not clear or open.",
  stale_or_unverifiable_snapshot:
    "The latest agency snapshot is stale or cannot be verified as current, so its status is unknown, not clear or open.",
  no_qualified_snapshot_or_match:
    "No current agency snapshot or matching corridor record is available for this signal, so its status is unknown, not clear or open.",
  no_qualified_keyless_feed: UNQUALIFIED_SOURCE,
  no_qualified_timestamped_bulletin:
    "No timestamped agency traction bulletin is currently available for this signal, so its status is unknown, not clear or open.",
  feed_unavailable:
    "The upstream agency feed is temporarily unavailable for this signal, so its status is unknown, not clear or open.",
  source_timestamp_not_published:
    "The agency bulletin does not publish an update timestamp, so freshness cannot be verified and status remains unknown, not clear or open.",
  no_unambiguous_match:
    "The agency bulletin did not contain an unambiguous match for this corridor, so its status is unknown, not clear or open.",
};

export const explain = (reason: string | undefined) =>
  reason === undefined
    ? undefined
    : Object.hasOwn(MESSAGES, reason)
      ? MESSAGES[reason]
      : MESSAGES.invalid_response;

export const explainTravelReason = (reason: string) =>
  Object.hasOwn(TRAVEL_REASON_MESSAGES, reason)
    ? TRAVEL_REASON_MESSAGES[reason]
    : UNQUALIFIED_SOURCE;

/** Only a `current` alerts answer with an empty list means there are no alerts. */
export const ALERT_NOTES: Record<string, string | undefined> = {
  current: undefined,
  unavailable:
    "The National Weather Service could not be checked. This is not an all-clear. Any alerts listed were known when it was last reached (updatedAt) and have not expired.",
  not_covered:
    "No alert service covers this resort. This is not an all-clear. Check the local weather or avalanche service.",
};

export const UNKNOWN_ALERT_STATUS_NOTE =
  "It is not known whether this alerts answer is current. This is not an all-clear.";

const STALE_FORECAST_NOTE =
  "Weather models could not be reached. This is the last real forecast, made at provenance.generatedAt. Say how old it is.";

const STALE_RESORTS_NOTE =
  "Weather models could not be reached for every resort. Resorts marked stale show their last real forecast, made at their generatedAt. Say how old it is.";

export function noted(note: string | undefined): JsonObject {
  return note ? { note } : {};
}

export function forecastNote(data: JsonObject): string | undefined {
  return isPlainObject(data.provenance) && data.provenance.cacheStatus === "stale"
    ? STALE_FORECAST_NOTE
    : undefined;
}

export function isStale(item: unknown): boolean {
  return isPlainObject(item) && item.stale === true;
}

export function rankingNote(items: unknown): string | undefined {
  return Array.isArray(items) && items.some(isStale) ? STALE_RESORTS_NOTE : undefined;
}

/** Replaces the placeholder numbers the API sends for unreported values with null. */
export function withMissingReadingsNull(data: JsonObject): JsonObject {
  if (!Array.isArray(data.stations)) return data;
  return {
    ...data,
    stations: data.stations.map((station) => {
      if (!isPlainObject(station) || !Array.isArray(station.missing)) return station;
      const updated: JsonObject = { ...station };
      for (const field of station.missing) {
        if (typeof field === "string") {
          updated[field] = null;
        }
      }
      return updated;
    }),
  };
}

const TRAVEL_SECTIONS = ["road", "traction", "closure", "alerts"] as const;
const BAND_KEYS = ["base", "mid", "summit"] as const;
const SNOW_RANGE_KEYS = ["p10Cm", "p50Cm", "p90Cm"] as const;

/**
 * Replaces the API's machine reason codes (for example `no_qualified_keyless_feed`
 * or `no_active_closure_reported`) inside each travel section with an accurate
 * plain-language sentence. Evidence is otherwise untouched.
 */
export function sanitizeTravelData(data: JsonObject): JsonObject {
  const clean: JsonObject = { ...data };
  for (const key of TRAVEL_SECTIONS) {
    const section = clean[key];
    if (isPlainObject(section) && "reason" in section) {
      const { reason, ...rest } = section;
      clean[key] = typeof reason === "string" ? { ...rest, reason: explainTravelReason(reason) } : rest;
    }
  }
  return clean;
}

function pickSnowRange(value: unknown): JsonObject | undefined {
  if (!isPlainObject(value)) return undefined;
  const range: JsonObject = {};
  let hasKeys = false;
  for (const key of SNOW_RANGE_KEYS) {
    const v = value[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      range[key] = v;
      hasKeys = true;
    }
  }
  return hasKeys ? range : undefined;
}

/**
 * Projects compact per-band summary objects for widget `_meta.bands`,
 * stripping bulky `hourly` and `daily` arrays so `_meta` stays bounded.
 */
export function summarizeBands(bands: unknown): JsonObject | undefined {
  if (!isPlainObject(bands)) return undefined;
  const summary: JsonObject = {};
  let hasBands = false;
  for (const bandKey of BAND_KEYS) {
    const raw = bands[bandKey];
    if (!isPlainObject(raw)) continue;
    const compact: JsonObject = {};
    let hasFields = false;
    if (typeof raw.band === "string") {
      compact.band = raw.band;
      hasFields = true;
    }
    if (typeof raw.elevationM === "number" && Number.isFinite(raw.elevationM)) {
      compact.elevationM = raw.elevationM;
      hasFields = true;
    }
    if (typeof raw.elevationFt === "number" && Number.isFinite(raw.elevationFt)) {
      compact.elevationFt = raw.elevationFt;
      hasFields = true;
    }
    if (typeof raw.snowOvernightCm === "number" && Number.isFinite(raw.snowOvernightCm)) {
      compact.snowOvernightCm = raw.snowOvernightCm;
      hasFields = true;
    }
    const snow24h = pickSnowRange(raw.snow24h);
    if (snow24h) {
      compact.snow24h = snow24h;
      hasFields = true;
    }
    const snow48h = pickSnowRange(raw.snow48h);
    if (snow48h) {
      compact.snow48h = snow48h;
      hasFields = true;
    }
    const snow7d = pickSnowRange(raw.snow7d);
    if (snow7d) {
      compact.snow7d = snow7d;
      hasFields = true;
    }
    if (typeof raw.currentTempC === "number" && Number.isFinite(raw.currentTempC)) {
      compact.currentTempC = raw.currentTempC;
      hasFields = true;
    }
    if (typeof raw.temperatureC === "number" && Number.isFinite(raw.temperatureC)) {
      compact.temperatureC = raw.temperatureC;
      hasFields = true;
    }
    if (typeof raw.currentWindKph === "number" && Number.isFinite(raw.currentWindKph)) {
      compact.currentWindKph = raw.currentWindKph;
      hasFields = true;
    }
    if (typeof raw.avgSlr24h === "number" && Number.isFinite(raw.avgSlr24h)) {
      compact.avgSlr24h = raw.avgSlr24h;
      hasFields = true;
    }
    if (typeof raw.snowQuality === "string") {
      compact.snowQuality = raw.snowQuality;
      hasFields = true;
    }
    if (typeof raw.powderScore === "number" && Number.isFinite(raw.powderScore)) {
      compact.powderScore = raw.powderScore;
      hasFields = true;
    }
    if (
      isPlainObject(raw.powderScoreBreakdown) &&
      typeof raw.powderScoreBreakdown.summary === "string"
    ) {
      compact.powderScoreReason = raw.powderScoreBreakdown.summary;
      hasFields = true;
    }
    if (hasFields) {
      summary[bandKey] = compact;
      hasBands = true;
    }
  }
  return hasBands ? summary : undefined;
}

export function projectForecastData(
  data: JsonObject,
  includeBands: boolean,
  includeModels = false,
): { data: JsonObject; resortSlug: string; bands?: JsonObject } | null {
  const resortSlug = typeof data.resortSlug === "string" ? data.resortSlug.trim() : "";
  if (!resortSlug || !isPlainObject(data.briefing) || !isPlainObject(data.provenance)) {
    return null;
  }
  const { resortName, region, timezone, briefing, provenance, bands, models } = data;
  const compactBands = summarizeBands(bands);
  const projected: JsonObject = {
    resortSlug,
    ...(resortName !== undefined ? { resortName } : {}),
    ...(region !== undefined ? { region } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    briefing,
    provenance,
    ...(includeModels && Array.isArray(models) ? { models } : {}),
    ...(includeBands && compactBands ? { bands: compactBands } : {}),
  };
  return { data: projected, resortSlug, ...(compactBands ? { bands: compactBands } : {}) };
}

export function isValidObservationsData(data: JsonObject): boolean {
  return Array.isArray(data.stations) && typeof data.updatedAt === "string";
}

export function isValidDashboardData(data: JsonObject): boolean {
  return Array.isArray(data.leaders) && typeof data.generatedAt === "string";
}

export function isValidScorecardData(data: JsonObject): boolean {
  return (
    typeof data.benchmarkName === "string" &&
    Array.isArray(data.models) &&
    typeof data.updatedAt === "string"
  );
}

export function isValidLiveSummaryData(data: JsonObject): boolean {
  const hasCanonicalShape =
    Array.isArray(data.models) &&
    typeof data.sampleCount === "number" &&
    Number.isFinite(data.sampleCount);
  const hasCountShape = typeof data.verified === "number" && Number.isFinite(data.verified);
  return hasCanonicalShape || hasCountShape;
}

const UNAVAILABLE_REASONS = ["forecast_unavailable", "track_record_unavailable"] as const;

/** The reason in a 503 body, when it is one the API is known to send. */
export function readUnavailableReason(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body);
    if (!isPlainObject(parsed) || typeof parsed.error !== "string") return undefined;
    return UNAVAILABLE_REASONS.find((reason) => reason === parsed.error);
  } catch {
    return undefined;
  }
}

function hasTravelStatus(value: unknown): boolean {
  return isPlainObject(value) && typeof value.status === "string";
}

export function isValidTravelCorridorData(data: JsonObject): boolean {
  return (
    isPlainObject(data.corridor) &&
    typeof data.checkedAt === "string" &&
    hasTravelStatus(data.road) &&
    hasTravelStatus(data.traction) &&
    hasTravelStatus(data.closure) &&
    (data.alerts === undefined || hasTravelStatus(data.alerts))
  );
}

export function unknownTravelCorridor(
  corridorId: string,
  reason: string,
  source: JsonObject,
): JsonObject {
  return {
    status: "unknown",
    reason,
    message: explain(reason),
    corridor: { id: corridorId },
    road: { status: "unknown" },
    traction: { status: "unknown" },
    closure: { status: "unknown" },
    alerts: { status: "unknown" },
    source,
  };
}

export function formatSlugsQuery(slugs: string | string[]): string {
  const raw = Array.isArray(slugs) ? slugs : slugs.split(",");
  const seen = new Set<string>();
  const unique: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const trimmed = raw[i]!.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique.join(",");
}

export function slugsInputSchema(maxItems: number) {
  // Match the API's 1000-character cap on the combined `slugs` query string.
  const maxCsvLength = Math.min(maxItems * 102, 1000);
  return z.union([
    z
      .string()
      .trim()
      .min(1)
      .max(maxCsvLength, { message: "slugs must be at most 1000 characters combined" })
      .refine(
        (value) => {
          const parts = value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          return (
            parts.length > 0 &&
            parts.length <= maxItems &&
            parts.every((part) => identifier.safeParse(part).success)
          );
        },
        { message: `slugs must be a comma-separated list of 1-${maxItems} valid resort identifiers` },
      ),
    z
      .array(trimmedIdentifier)
      .min(1)
      .max(maxItems)
      .refine((value) => formatSlugsQuery(value).length <= 1000, {
        message: "slugs must be at most 1000 characters combined",
      }),
  ]);
}

/**
 * Splits a slug list into the `slugs` query strings the API accepts: at most 15 slugs and at
 * most 1000 characters per request. Order is kept so a chunk never contains a partial slug list.
 */
export function chunkSlugsForCompare(slugs: readonly string[]): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i]!;
    const addedLen = current.length === 0 ? slug.length : 1 + slug.length;
    if (current.length >= 15 || (current.length > 0 && currentLen + addedLen > 1000)) {
      chunks.push(current.join(","));
      current = [slug];
      currentLen = slug.length;
    } else {
      current.push(slug);
      currentLen += addedLen;
    }
  }
  if (current.length > 0) chunks.push(current.join(","));
  return chunks;
}

export const SLUGS_15_SCHEMA = slugsInputSchema(15);

export const POWDER_ALERT_RULE_INPUT = z.object({
  id: z.string().trim().min(1).max(MAX_POWDER_ALERT_ID_LENGTH).optional(),
  resortSlug: identifier.nullish(),
  minSnow24hCm: z.number().min(0).max(MAX_POWDER_ALERT_SNOW_CM).default(DEFAULT_POWDER_ALERT_SNOW_CM),
  minPowderScore: z.number().min(0).max(10).default(DEFAULT_POWDER_ALERT_SCORE),
  isEnabled: z.boolean().default(true),
});

export const POWDER_ALERTS_TOOL_INPUT = z.object({
  rules: z.array(POWDER_ALERT_RULE_INPUT).min(1).max(MAX_POWDER_ALERT_RULES),
  slugs: SLUGS_15_SCHEMA.optional(),
});
