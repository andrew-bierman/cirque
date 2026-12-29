import { McpServer, ResourceTemplate, completable } from "@modelcontextprotocol/server";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import {
  DEFAULT_POWDER_ALERT_SCORE,
  DEFAULT_POWDER_ALERT_SNOW_CM,
  evaluatePowderAlerts,
  MAX_POWDER_ALERT_ID_LENGTH,
  MAX_POWDER_ALERT_RULES,
  MAX_POWDER_ALERT_SNOW_CM,
  type PowderAlertCandidate,
  type PowderAlertRule,
} from "./powder-alerts";

const DEFAULT_API = "https://api.cirque.ski";
const MAX_API_BYTES = 512 * 1024;
const MAX_RESULT_BYTES = 32 * 1024;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const identifier = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const trimmedIdentifier = z.string().trim().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const obj = z.object({}).catchall(z.unknown());
type JsonObject = Record<string, unknown>;

/** Live production models (mirrors the API's `ML_MODEL_VERSION`) with their unseen-holdout benchmarks. */
export const CIRQUE_MODELS = {
  conus: { id: "cirque-3.0-conus", model: "Cirque-3.0-Edge-CONUS", benchmark: "Unseen winter 2025-26 vs operational NOAA NBM 2.5 km (11,654 storms, 506 SNOTEL stations)", crpsCm: 2.7, maeCm: 4.29, coverage80pct: 0.804 },
  global: { id: "cirque-3.0-global", model: "Cirque-3.0-Edge-Global", benchmark: "CirqueBench-Global-v5 (15,074 holdout storms, 286 stations)", crpsCm: 3.15, maeCm: 4.75, coverage80pct: 0.816 },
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
const explain = (reason: string | undefined) =>
  reason === undefined
    ? undefined
    : Object.hasOwn(MESSAGES, reason)
      ? MESSAGES[reason]
      : MESSAGES.invalid_response;
const explainTravelReason = (reason: string) =>
  Object.hasOwn(TRAVEL_REASON_MESSAGES, reason)
    ? TRAVEL_REASON_MESSAGES[reason]
    : UNQUALIFIED_SOURCE;

/** Only a `current` alerts answer with an empty list means there are no alerts. */
const ALERT_NOTES: Record<string, string | undefined> = {
  current: undefined,
  unavailable:
    "The National Weather Service could not be checked. This is not an all-clear. Any alerts listed were known when it was last reached (updatedAt) and have not expired.",
  not_covered:
    "No alert service covers this resort. This is not an all-clear. Check the local weather or avalanche service.",
};
const UNKNOWN_ALERT_STATUS_NOTE = "It is not known whether this alerts answer is current. This is not an all-clear.";
const STALE_FORECAST_NOTE =
  "Weather models could not be reached. This is the last real forecast, made at provenance.generatedAt. Say how old it is.";

function noted(note: string | undefined): JsonObject {
  return note ? { note } : {};
}

function forecastNote(data: JsonObject): string | undefined {
  const provenance = obj.safeParse(data.provenance);
  return provenance.success && provenance.data.cacheStatus === "stale" ? STALE_FORECAST_NOTE : undefined;
}

const STALE_RESORTS_NOTE =
  "Weather models could not be reached for every resort. Resorts marked stale show their last real forecast, made at their generatedAt. Say how old it is.";

function isStale(item: unknown): boolean {
  const parsed = obj.safeParse(item);
  return parsed.success && parsed.data.stale === true;
}

function rankingNote(items: unknown): string | undefined {
  return Array.isArray(items) && items.some(isStale) ? STALE_RESORTS_NOTE : undefined;
}

/** Replaces the placeholder numbers the API sends for unreported values with null. */
function withMissingReadingsNull(data: JsonObject): JsonObject {
  if (!Array.isArray(data.stations)) return data;
  return {
    ...data,
    stations: data.stations.map((station) => {
      const parsed = obj.safeParse(station);
      if (!parsed.success || !Array.isArray(parsed.data.missing)) return station;
      const gaps = parsed.data.missing.filter((field) => typeof field === "string");
      return { ...parsed.data, ...Object.fromEntries(gaps.map((field) => [field, null])) };
    }),
  };
}

const TRAVEL_SECTIONS = ["road", "traction", "closure", "alerts"] as const;
const BAND_KEYS = ["base", "mid", "summit"] as const;

/**
 * Replaces the API's machine reason codes (for example `no_qualified_keyless_feed`
 * or `no_active_closure_reported`) inside each travel section with an accurate
 * plain-language sentence. Evidence is otherwise untouched.
 */
export function sanitizeTravelData(data: JsonObject): JsonObject {
  const clean: JsonObject = { ...data };
  for (const key of TRAVEL_SECTIONS) {
    const section = clean[key];
    if (section && typeof section === "object" && !Array.isArray(section) && "reason" in section) {
      const { reason, ...rest } = section as JsonObject;
      clean[key] = typeof reason === "string" ? { ...rest, reason: explainTravelReason(reason) } : rest;
    }
  }
  return clean;
}

function pickSnowRange(value: unknown): JsonObject | undefined {
  const parsed = obj.safeParse(value);
  if (!parsed.success) return undefined;
  const range: JsonObject = {};
  for (const key of ["p10Cm", "p50Cm", "p90Cm"] as const) {
    if (typeof parsed.data[key] === "number" && Number.isFinite(parsed.data[key])) {
      range[key] = parsed.data[key];
    }
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

/**
 * Projects compact per-band summary objects for widget `_meta.bands`,
 * stripping bulky `hourly` and `daily` arrays so `_meta` stays bounded.
 */
export function summarizeBands(bands: unknown): JsonObject | undefined {
  const parsed = obj.safeParse(bands);
  if (!parsed.success) return undefined;
  const summary: JsonObject = {};
  for (const bandKey of BAND_KEYS) {
    const bandParsed = obj.safeParse(parsed.data[bandKey]);
    if (!bandParsed.success) continue;
    const raw = bandParsed.data;
    const compact: JsonObject = {};
    if (typeof raw.band === "string") compact.band = raw.band;
    if (typeof raw.elevationM === "number" && Number.isFinite(raw.elevationM)) compact.elevationM = raw.elevationM;
    if (typeof raw.elevationFt === "number" && Number.isFinite(raw.elevationFt)) compact.elevationFt = raw.elevationFt;
    if (typeof raw.snowOvernightCm === "number" && Number.isFinite(raw.snowOvernightCm)) {
      compact.snowOvernightCm = raw.snowOvernightCm;
    }
    const snow24h = pickSnowRange(raw.snow24h);
    if (snow24h) compact.snow24h = snow24h;
    const snow48h = pickSnowRange(raw.snow48h);
    if (snow48h) compact.snow48h = snow48h;
    const snow7d = pickSnowRange(raw.snow7d);
    if (snow7d) compact.snow7d = snow7d;
    if (typeof raw.currentTempC === "number" && Number.isFinite(raw.currentTempC)) {
      compact.currentTempC = raw.currentTempC;
    }
    if (typeof raw.temperatureC === "number" && Number.isFinite(raw.temperatureC)) {
      compact.temperatureC = raw.temperatureC;
    }
    if (typeof raw.currentWindKph === "number" && Number.isFinite(raw.currentWindKph)) {
      compact.currentWindKph = raw.currentWindKph;
    }
    if (typeof raw.avgSlr24h === "number" && Number.isFinite(raw.avgSlr24h)) compact.avgSlr24h = raw.avgSlr24h;
    if (typeof raw.snowQuality === "string") compact.snowQuality = raw.snowQuality;
    if (typeof raw.powderScore === "number" && Number.isFinite(raw.powderScore)) {
      compact.powderScore = raw.powderScore;
    }
    if (Object.keys(compact).length > 0) summary[bandKey] = compact;
  }
  return Object.keys(summary).length > 0 ? summary : undefined;
}

function projectForecastData(
  data: JsonObject,
  includeBands: boolean,
  includeModels = false,
): { data: JsonObject; resortSlug: string; bands?: JsonObject } | null {
  const resortSlug = typeof data.resortSlug === "string" ? data.resortSlug.trim() : "";
  if (!resortSlug || !obj.safeParse(data.briefing).success || !obj.safeParse(data.provenance).success) {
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

function isValidObservationsData(data: JsonObject): boolean {
  return Array.isArray(data.stations) && typeof data.updatedAt === "string";
}

function isValidDashboardData(data: JsonObject): boolean {
  return Array.isArray(data.leaders) && typeof data.generatedAt === "string";
}

function isValidScorecardData(data: JsonObject): boolean {
  return (
    typeof data.benchmarkName === "string" &&
    Array.isArray(data.models) &&
    typeof data.updatedAt === "string"
  );
}

function isValidLiveSummaryData(data: JsonObject): boolean {
  const hasCanonicalShape =
    Array.isArray(data.models) &&
    typeof data.sampleCount === "number" &&
    Number.isFinite(data.sampleCount);
  const hasCountShape =
    typeof data.verified === "number" && Number.isFinite(data.verified);
  return hasCanonicalShape || hasCountShape;
}

const UNAVAILABLE_REASONS = ["forecast_unavailable", "track_record_unavailable"];

/** The reason in a 503 body, when it is one the API is known to send. */
function readUnavailableReason(body: string): string | undefined {
  try {
    const error = obj.safeParse(JSON.parse(body)).data?.error;
    return UNAVAILABLE_REASONS.find((reason) => reason === error);
  } catch {
    return undefined;
  }
}

function hasTravelStatus(value: unknown): boolean {
  const parsed = obj.safeParse(value);
  return parsed.success && typeof parsed.data.status === "string";
}

function isValidTravelCorridorData(data: JsonObject): boolean {
  return (
    obj.safeParse(data.corridor).success &&
    typeof data.checkedAt === "string" &&
    hasTravelStatus(data.road) &&
    hasTravelStatus(data.traction) &&
    hasTravelStatus(data.closure) &&
    (data.alerts === undefined || hasTravelStatus(data.alerts))
  );
}

function unknownTravelCorridor(corridorId: string, reason: string, source: JsonObject): JsonObject {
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

function resourceJson(uri: URL, serialized: string) {
  return {
    contents: [{ uri: uri.href, mimeType: "application/json", text: serialized }],
  };
}

function boundedResourceJson(uri: URL, value: JsonObject, onOversized: () => JsonObject) {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return resourceJson(uri, JSON.stringify(onOversized()));
  }
  const totalBytes = new TextEncoder().encode(serialized).byteLength;
  return totalBytes > MAX_RESULT_BYTES
    ? resourceJson(uri, JSON.stringify(onOversized()))
    : resourceJson(uri, serialized);
}

export function apiOrigin(value: string = DEFAULT_API): URL {
  const base = new URL(value);
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (
    (base.protocol !== "https:" && !(base.protocol === "http:" && isLoopback)) ||
    base.username || base.password || base.pathname !== "/" || base.search || base.hash
  ) {
    throw new Error("CIRQUE_API_ORIGIN must be an HTTPS origin or an HTTP loopback origin.");
  }
  return base;
}

function output(
  value: JsonObject,
  isError = false,
  serialized = JSON.stringify(value),
  meta?: JsonObject,
) {
  return {
    content: [{ type: "text" as const, text: serialized }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
    ...(meta ? { _meta: meta } : {}),
  };
}

function boundedOutput(
  value: JsonObject,
  onOversized: () => ReturnType<typeof output>,
  meta?: JsonObject,
) {
  let serialized: string;
  let metaSerialized = "";
  try {
    serialized = JSON.stringify(value);
    if (meta) metaSerialized = JSON.stringify(meta);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return onOversized();
  }
  const encoder = new TextEncoder();
  const totalBytes =
    encoder.encode(serialized).byteLength +
    (meta ? encoder.encode(metaSerialized).byteLength : 0);
  return totalBytes > MAX_RESULT_BYTES
    ? onOversized()
    : output(value, false, serialized, meta);
}

type ReadApiBodyResult =
  | { ok: true; text: string }
  | { ok: false; reason: "response_too_large" | "invalid_response" };

async function readApiBody(body: ReadableStream<Uint8Array>): Promise<ReadApiBodyResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        try {
          return { ok: true, text: text + decoder.decode() };
        } catch (error) {
          if (error instanceof TypeError) return { ok: false, reason: "invalid_response" };
          throw error;
        }
      }
      bytes += value.byteLength;
      if (bytes > MAX_API_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "response_too_large" };
      }
      try {
        text += decoder.decode(value, { stream: true });
      } catch (error) {
        if (error instanceof TypeError) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "invalid_response" };
        }
        throw error;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

const MAX_MCP_ETAG_CACHE_ENTRIES = 64;

interface McpEtagCacheEntry {
  etag: string;
  data: JsonObject;
}

type McpApiResult =
  | { source: { url: string; retrievedAt: string }; data: JsonObject; reason?: undefined }
  | { source: { url: string; retrievedAt: string }; data?: undefined; reason: string };

interface McpInFlightEntry {
  promise: Promise<{ data?: JsonObject; reason?: string }>;
  controller: AbortController;
  activeCallers: number;
}

let mcpEtagCaches = new WeakMap<object, Map<string, McpEtagCacheEntry>>();
let mcpInFlightRequests = new WeakMap<object, Map<string, McpInFlightEntry>>();

export function clearMcpApiCache(): void {
  mcpEtagCaches = new WeakMap();
  mcpInFlightRequests = new WeakMap();
}

function getMcpScopedMap<T>(store: WeakMap<object, Map<string, T>>, scope: object): Map<string, T> {
  let map = store.get(scope);
  if (!map) {
    map = new Map();
    store.set(scope, map);
  }
  return map;
}

function setBoundedMcpEtagEntry(
  cache: Map<string, McpEtagCacheEntry>,
  key: string,
  entry: McpEtagCacheEntry,
): void {
  cache.delete(key);
  while (cache.size >= MAX_MCP_ETAG_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

function hasNoStoreCacheControl(header: string | null): boolean {
  if (!header) return false;
  return header
    .toLowerCase()
    .split(",")
    .some((part) => part.trim() === "no-store");
}

/** Thin adapter. Travel freshness and regulatory status belong to Cirque's API, not MCP. */
export function createCirqueServer(api = DEFAULT_API, fetchFn: typeof fetch = fetch): McpServer {
  const base = apiOrigin(api);
  const etagCache = getMcpScopedMap(mcpEtagCaches, fetchFn);
  const inFlightMap = getMcpScopedMap(mcpInFlightRequests, fetchFn);
  const server = new McpServer({
    name: "cirque",
    title: "Cirque Mountain Weather",
    version: pkg.version,
    websiteUrl: "https://cirque.ski",
    icons: [{ src: "https://cirque.ski/cirque-icon.png", mimeType: "image/png" }],
  });

  async function executeUpstreamGet(
    url: URL,
    cacheKey: string,
    collection: boolean,
    upstreamSignal: AbortSignal,
  ): Promise<{ data?: JsonObject; reason?: string }> {
    const cached = etagCache.get(cacheKey);
    const headers: Record<string, string> = cached
      ? { accept: "application/json", "if-none-match": cached.etag }
      : { accept: "application/json" };

    try {
      const timeoutSignal = AbortSignal.timeout(7_000);
      const requestSignal = AbortSignal.any([upstreamSignal, timeoutSignal]);
      const res = await fetchFn(url, {
        signal: requestSignal,
        redirect: "manual",
        headers,
      });

      if (res.status === 304) {
        await res.body?.cancel().catch(() => {});
        if (!cached) {
          return { reason: "upstream_unavailable" };
        }
        const refreshedEtag = res.headers.get("etag")?.trim() || cached.etag;
        const headerUnavailable = res.headers.get("x-cirque-unavailable-slugs");
        let data = cached.data;
        if (headerUnavailable !== null) {
          const unavailableSlugs = headerUnavailable.split(",").filter(Boolean);
          const { unavailableSlugs: _prev, ...rest } = cached.data;
          data = unavailableSlugs.length ? { ...rest, unavailableSlugs } : rest;
        }
        if (hasNoStoreCacheControl(res.headers.get("cache-control"))) {
          etagCache.delete(cacheKey);
        } else {
          setBoundedMcpEtagEntry(etagCache, cacheKey, { etag: refreshedEtag, data });
        }
        return { data };
      }

      if (!res.ok) {
        if (res.status === 503 && res.body && res.headers.get("content-type")?.includes("json")) {
          const body = await readApiBody(res.body);
          const reason = body.ok ? readUnavailableReason(body.text) : undefined;
          if (reason) return { reason };
        } else {
          await res.body?.cancel().catch(() => {});
        }
        const reason =
          res.status === 404
            ? "not_found"
            : res.status === 429
              ? "rate_limited"
              : "upstream_unavailable";
        return { reason };
      }
      const contentLength = res.headers.get("content-length");
      if (contentLength !== null) {
        const parsedLength = Number(contentLength);
        if (Number.isFinite(parsedLength) && parsedLength > MAX_API_BYTES) {
          await res.body?.cancel().catch(() => {});
          return { reason: "response_too_large" };
        }
      }
      if (!res.body) return { reason: "invalid_response" };
      const bodyResult = await readApiBody(res.body);
      if (!bodyResult.ok) return { reason: bodyResult.reason };
      let payload: unknown;
      try {
        payload = JSON.parse(bodyResult.text);
      } catch {
        return { reason: "invalid_response" };
      }
      const parsed = obj.safeParse(collection && Array.isArray(payload) ? { results: payload } : collection ? null : payload);
      if (!parsed.success) return { reason: "invalid_response" };
      const unavailableSlugs = res.headers.get("x-cirque-unavailable-slugs")?.split(",").filter(Boolean);
      const data: JsonObject = unavailableSlugs?.length ? { ...parsed.data, unavailableSlugs } : parsed.data;
      const etag = res.headers.get("etag")?.trim();
      const noStore = hasNoStoreCacheControl(res.headers.get("cache-control"));
      if (etag && !noStore) {
        setBoundedMcpEtagEntry(etagCache, cacheKey, { etag, data });
      } else if (noStore) {
        etagCache.delete(cacheKey);
      }
      return { data };
    } catch {
      return { reason: "upstream_unavailable" };
    }
  }

  async function get(
    path: string,
    query?: Record<string, string>,
    collection = false,
    signal?: AbortSignal,
  ): Promise<McpApiResult> {
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const source = { url: url.href, retrievedAt: new Date().toISOString() };
    if (signal?.aborted) {
      return { source, reason: "upstream_unavailable" };
    }

    const cacheKey = `${collection ? "col:" : "obj:"}${url.href}`;
    let flight = inFlightMap.get(cacheKey);
    if (!flight) {
      const controller = new AbortController();
      const promise = executeUpstreamGet(url, cacheKey, collection, controller.signal).finally(() => {
        if (inFlightMap.get(cacheKey)?.promise === promise) {
          inFlightMap.delete(cacheKey);
        }
      });
      flight = { promise, controller, activeCallers: 0 };
      inFlightMap.set(cacheKey, flight);
    }

    flight.activeCallers += 1;
    let settled = false;
    let onCallerAbort: (() => void) | undefined;

    try {
      const outcome = await (signal
        ? new Promise<{ data?: JsonObject; reason?: string }>((resolve) => {
            onCallerAbort = () => {
              if (settled) return;
              settled = true;
              flight!.activeCallers -= 1;
              if (flight!.activeCallers <= 0) {
                flight!.controller.abort(signal.reason);
              }
              resolve({ reason: "upstream_unavailable" });
            };
            signal.addEventListener("abort", onCallerAbort, { once: true });
            flight!.promise.then((res) => {
              if (settled) return;
              settled = true;
              flight!.activeCallers -= 1;
              resolve(res);
            });
          })
        : flight.promise.then((res) => {
            settled = true;
            flight!.activeCallers -= 1;
            return res;
          }));

      source.retrievedAt = new Date().toISOString();
      if (outcome.data) {
        return { source, data: outcome.data };
      }
      return { source, reason: outcome.reason ?? "upstream_unavailable" };
    } finally {
      if (signal && onCallerAbort) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  function result(
    { source, data, reason, note }: { source: JsonObject; data?: JsonObject; reason?: string; note?: string },
    meta?: JsonObject,
  ) {
    return data
      ? boundedOutput({ source, data, ...noted(note) }, () => output({ status: "unknown", reason: "response_too_large", message: explain("response_too_large"), source }, true), meta)
      : output({ status: "unknown", reason, message: explain(reason), source }, true);
  }

  const FALLBACK_RESORTS = ["alta", "snowbird", "jackson-hole", "mammoth-mountain", "niseko"];
  const CORRIDORS = ["donner-pass-i80", "little-cottonwood-canyon", "big-cottonwood-canyon", "i-70-vail-pass"];
  const REGIONS = ["Wasatch", "Colorado", "Tahoe", "Tetons", "Pacific Northwest", "Alps", "Japan", "British Columbia"];

  async function completeResortSlug(value: string): Promise<string[]> {
    const q = typeof value === "string" ? value.trim() : "";
    if (!q) return FALLBACK_RESORTS;
    if (q.length > 100) return [];
    const res = await get("/v1/resorts/search", { q }, true);
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    const seen = new Set<string>();
    const slugs: string[] = [];
    for (const item of results) {
      if (!item || typeof item !== "object" || !("slug" in item)) continue;
      const candidate = (item as { slug: unknown }).slug;
      if (typeof candidate !== "string" || !identifier.safeParse(candidate).success) continue;
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      slugs.push(candidate);
      if (slugs.length >= 10) break;
    }
    if (slugs.length > 0) return slugs;
    return FALLBACK_RESORTS.filter((s) => s.includes(q.toLowerCase()));
  }

  function completeCorridor(value: string): string[] {
    const q = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (q.length > 100) return [];
    return CORRIDORS.filter((c) => !q || c.includes(q));
  }

  function completeRegion(value: string): string[] {
    const q = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (q.length > 100) return [];
    return REGIONS.filter((r) => !q || r.toLowerCase().includes(q));
  }

  server.registerTool(
    "search_resorts",
    {
      title: "Search Ski Resorts",
      description: "Find a resort slug by name or region. Use the slug for forecast and station observations.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(100) }),
      annotations: readOnly,
    },
    async ({ query }, ctx) => result(await get("/v1/resorts/search", { q: query }, true, ctx.mcpReq.signal)),
  );

  server.registerTool(
    "get_resort_forecast",
    {
      title: "Get Resort Forecast",
      description: "Read Cirque's modeled storm briefing, separated from station observations or road weather.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
      _meta: {
        "openai/outputTemplate": "ui://widget/forecast-card.html",
        "openai/widgetAccessible": true,
        "openai/resultCanProduceWidget": true,
        "openai/toolInvocation/invoking": "Checking mountain forecast...",
        "openai/toolInvocation/invoked": "Forecast ready",
        ui: { resourceUri: "ui://widget/forecast-card.html" },
      },
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/forecast`, undefined, false, ctx.mcpReq.signal);
      if (!res.data) return result(res);
      const projected = projectForecastData(res.data, false);
      if (!projected) return result({ source: res.source, reason: "invalid_response" });
      // Keep structuredContent lean for LLM context; pass compact UI-only band summary in _meta (toolResponseMetadata).
      return result(
        { source: res.source, data: projected.data, note: forecastNote(projected.data) },
        {
          resortUrl: `https://cirque.ski/forecast/${encodeURIComponent(projected.resortSlug)}`,
          ...(projected.bands ? { bands: projected.bands } : {}),
        },
      );
    },
  );

  server.registerTool(
    "get_resort_observations",
    {
      title: "Get Station Observations",
      description: "Read snow and weather as measured at nearby stations. These are not resort-reported snowfall or road snow. A null value or a station in unavailableStations was not reported; never treat it as zero.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/observations`, undefined, false, ctx.mcpReq.signal);
      if (!res.data) return result(res);
      if (!isValidObservationsData(res.data)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result({ source: res.source, data: withMissingReadingsNull(res.data) });
    },
  );

  server.registerTool(
    "get_travel_corridor",
    {
      title: "Get Canyon Travel Corridor",
      description: "Read sourced road observations, traction orders, closures, and alerts separately. Corridor IDs include donner-pass-i80, little-cottonwood-canyon, big-cottonwood-canyon, and i-70-vail-pass. Unknown is not clear or open; follow posted signs and officers.",
      inputSchema: z.object({ corridor: identifier }),
      annotations: readOnly,
    },
    async ({ corridor }, ctx) => {
      const res = await get(`/v1/travel/corridors/${corridor}`, undefined, false, ctx.mcpReq.signal);
      if (res.data && isValidTravelCorridorData(res.data)) {
        return boundedOutput(
          { source: res.source, data: sanitizeTravelData(res.data) },
          () => output(unknownTravelCorridor(corridor, "response_too_large", res.source), true),
        );
      }
      return output(unknownTravelCorridor(corridor, res.reason ?? "invalid_response", res.source), true);
    },
  );

  function slugsInputSchema(maxItems: number) {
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
            const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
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

  function formatSlugsQuery(slugs: string | string[]): string {
    const parts = Array.isArray(slugs)
      ? slugs.map((s) => s.trim()).filter(Boolean)
      : slugs.split(",").map((s) => s.trim()).filter(Boolean);
    return [...new Set(parts)].join(",");
  }

  /**
   * Splits a slug list into the `slugs` query strings the API accepts: at most 15 slugs and at
   * most 1000 characters per request. Order is kept so a chunk never contains a partial slug list.
   */
  function chunkSlugsForCompare(slugs: readonly string[]): string[] {
    const chunks: string[] = [];
    let current: string[] = [];
    for (const slug of slugs) {
      if (current.length >= 15 || [...current, slug].join(",").length > 1000) {
        chunks.push(current.join(","));
        current = [slug];
      } else {
        current.push(slug);
      }
    }
    if (current.length > 0) chunks.push(current.join(","));
    return chunks;
  }

  server.registerTool(
    "get_snow_dashboard",
    {
      title: "Get Snowfall Dashboard",
      description: "Read the ranked snow forecast dashboard across tracked resorts, optionally filtered by resort slugs and limited to top leaders. Resorts in unavailableSlugs have no current forecast; that does not mean no snow. Resorts marked stale show an older forecast, made at generatedAt.",
      inputSchema: z.object({
        slugs: slugsInputSchema(15).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      annotations: readOnly,
      _meta: {
        "openai/outputTemplate": "ui://widget/snow-dashboard.html",
        "openai/widgetAccessible": true,
        "openai/resultCanProduceWidget": true,
        "openai/toolInvocation/invoking": "Ranking storm leaders...",
        "openai/toolInvocation/invoked": "Snowfall leaderboard ready",
        ui: { resourceUri: "ui://widget/snow-dashboard.html" },
      },
    },
    async ({ slugs, limit }, ctx) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = formatSlugsQuery(slugs);
      }
      if (limit !== undefined) {
        query.limit = String(limit);
      }
      const res = await get("/v1/dashboard", query, false, ctx.mcpReq.signal);
      if (res.data && !isValidDashboardData(res.data)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result({ ...res, note: rankingNote(res.data?.leaders) });
    },
  );

  server.registerTool(
    "get_point_forecast",
    {
      title: "Get Point Forecast",
      description: "Read Cirque's elevation-calibrated forecast for any latitude/longitude worldwide, separated from station observations or road weather.",
      inputSchema: z.object({
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        elevationM: z.number().min(-500).max(9000).optional(),
        name: z.string().trim().min(1).max(100).optional(),
        region: z.string().trim().min(1).max(128).optional(),
        timezone: z.string().trim().min(1).max(100).optional(),
      }),
      annotations: readOnly,
    },
    async ({ lat, lon, elevationM, name, region, timezone }, ctx) => {
      const query: Record<string, string> = { lat: String(lat), lon: String(lon) };
      if (elevationM !== undefined) query.elevationM = String(elevationM);
      if (name !== undefined) query.name = name;
      if (region !== undefined) query.region = region;
      if (timezone !== undefined) query.timezone = timezone;
      const res = await get("/v1/forecast/point", query, false, ctx.mcpReq.signal);
      if (!res.data) return result(res);
      const projected = projectForecastData(res.data, true);
      if (!projected) return result({ source: res.source, reason: "invalid_response" });
      return result(
        { source: res.source, data: projected.data, note: forecastNote(projected.data) },
        projected.bands ? { bands: projected.bands } : undefined,
      );
    },
  );

  server.registerTool(
    "get_resort_alerts",
    {
      title: "Get Resort Weather Alerts",
      description: "Read active NOAA/NWS weather alerts for a tracked US resort slug. An empty list means no alerts only when status is current; unavailable and not_covered are not all-clear.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/alerts`, undefined, false, ctx.mcpReq.signal);
      if (res.data && (typeof res.data.resortSlug !== "string" || !Array.isArray(res.data.alerts) || typeof res.data.updatedAt !== "string")) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      if (!res.data) return result(res);
      const { status } = res.data;
      const note = typeof status === "string" && Object.hasOwn(ALERT_NOTES, status)
        ? ALERT_NOTES[status]
        : UNKNOWN_ALERT_STATUS_NOTE;
      return result({ source: res.source, data: res.data, note });
    },
  );

  server.registerTool(
    "get_resort_track_record",
    {
      title: "Get Forecast Track Record",
      description: "Read how recent Cirque 24-hour forecasts for a resort compared with the snow that then fell, one per day for up to 14 days. Always report truthNote with the numbers. When truth is model_analysis, observedCm is an estimate, not a measurement. A null score means there is nothing to score yet, not a poor result.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/track-record`, undefined, false, ctx.mcpReq.signal);
      if (res.data && (typeof res.data.truthNote !== "string" || typeof res.data.headline !== "string" || !Array.isArray(res.data.days))) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "compare_resorts",
    {
      title: "Compare Resorts",
      description: "Compare snowfall, snow quality, wind hold risk, and confidence side by side for up to 15 tracked resort slugs. Resorts in unavailableSlugs have no current forecast; that does not mean no snow. Resorts marked stale show an older forecast, made at generatedAt.",
      inputSchema: z.object({
        slugs: slugsInputSchema(15).optional(),
      }),
      annotations: readOnly,
    },
    async ({ slugs }, ctx) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = formatSlugsQuery(slugs);
      }
      const res = await get("/v1/compare", query, true, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.results)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result({ ...res, note: rankingNote(res.data?.results) });
    },
  );

  const powderAlertRuleInput = z.object({
    id: z.string().trim().min(1).max(MAX_POWDER_ALERT_ID_LENGTH).optional(),
    resortSlug: identifier.nullish(),
    minSnow24hCm: z.number().min(0).max(MAX_POWDER_ALERT_SNOW_CM).default(DEFAULT_POWDER_ALERT_SNOW_CM),
    minPowderScore: z.number().min(0).max(10).default(DEFAULT_POWDER_ALERT_SCORE),
    isEnabled: z.boolean().default(true),
  });

  server.registerTool(
    "evaluate_powder_alerts",
    {
      title: "Evaluate Powder Alert Rules",
      description:
        "Check powder alert rules you supply against Cirque's current mid-mountain forecasts. A resort matches when its 24h p50 snowfall (cm) and powder score both meet at least one enabled rule. The server stores no rules or user state; pass them on each call. resortSlug null or omitted watches every compared resort. Same semantics as the Cirque web and mobile powder alerts. Resorts in unavailableSlugs were not checked. Resorts in staleSlugs were checked against an older forecast. Rules scoped to more resorts than one compare request allows are split across requests, and the call fails rather than answering for only part of them.",
      inputSchema: z.object({
        rules: z.array(powderAlertRuleInput).min(1).max(MAX_POWDER_ALERT_RULES),
        slugs: slugsInputSchema(15).optional(),
      }),
      annotations: readOnly,
    },
    async ({ rules, slugs }, ctx) => {
      const normalized: PowderAlertRule[] = rules.map((rule, index) => ({
        id: rule.id ?? `rule-${index + 1}`,
        resortSlug: rule.resortSlug ?? null,
        minSnow24hCm: rule.minSnow24hCm,
        minPowderScore: rule.minPowderScore,
        isEnabled: rule.isEnabled,
      }));
      const enabled = normalized.filter((rule) => rule.isEnabled);
      // Scoped rules only need their own resorts; a wildcard rule needs the API's default set.
      const scoped = enabled.length > 0 && enabled.every((rule) => rule.resortSlug !== null)
        ? [...new Set(enabled.map((rule) => rule.resortSlug as string))]
        : [];
      const requested =
        slugs !== undefined ? formatSlugsQuery(slugs).split(",").filter(Boolean) : scoped;
      // Every requested resort has to be compared, so a long list is split across requests
      // instead of silently falling back to the API's default set.
      const queries: Array<Record<string, string>> =
        requested.length > 0 ? chunkSlugsForCompare(requested).map((csv) => ({ slugs: csv })) : [{}];
      const responses = await Promise.all(
        queries.map((query) => get("/v1/compare", query, true, ctx.mcpReq.signal)),
      );
      const failed = responses.find((res) => !res.data || !Array.isArray(res.data.results));
      // A partial answer would read as a check of every rule, so one failed request fails the call.
      if (failed) {
        return result({ source: failed.source, reason: failed.data ? "invalid_response" : failed.reason });
      }
      const compared = responses.flatMap((res) =>
        Array.isArray(res.data?.results) ? res.data.results : [],
      );
      const candidates = compared.filter(
        (item): item is JsonObject & PowderAlertCandidate =>
          !!item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          typeof item.slug === "string" &&
          typeof item.powderScore === "number" &&
          Number.isFinite(item.powderScore) &&
          !!item.snow24h &&
          typeof item.snow24h === "object" &&
          typeof (item.snow24h as JsonObject).p50Cm === "number" &&
          Number.isFinite((item.snow24h as JsonObject).p50Cm),
      );
      const matches = evaluatePowderAlerts(candidates, normalized).map((item) => ({
        slug: item.slug,
        name: typeof item.name === "string" ? item.name : item.slug,
        snow24hP50Cm: item.snow24h.p50Cm,
        powderScore: item.powderScore,
        ...(typeof item.generatedAt === "string" ? { generatedAt: item.generatedAt } : {}),
        ...(isStale(item) ? { stale: true } : {}),
        matchedRuleIds: enabled
          .filter(
            (rule) =>
              (rule.resortSlug === null || rule.resortSlug === item.slug) &&
              item.snow24h.p50Cm >= rule.minSnow24hCm &&
              item.powderScore >= rule.minPowderScore,
          )
          .map((rule) => rule.id),
      }));
      const unavailableSlugs = [
        ...new Set(
          responses.flatMap((res) => {
            const value = res.data?.unavailableSlugs;
            return Array.isArray(value) ? value.filter((slug): slug is string => typeof slug === "string") : [];
          }),
        ),
      ];
      const staleSlugs = candidates.filter(isStale).map((item) => item.slug);
      const source =
        responses.length === 1
          ? responses[0]?.source
          : {
              urls: responses.map((res) => res.source.url),
              retrievedAt: responses[responses.length - 1]?.source.retrievedAt,
            };
      return result({
        source,
        data: {
          evaluated: candidates.length,
          matches,
          ...(staleSlugs.length > 0 ? { staleSlugs } : {}),
          ...(unavailableSlugs.length > 0 ? { unavailableSlugs } : {}),
        },
        note: rankingNote(candidates),
      });
    },
  );

  server.registerTool(
    "list_travel_corridors",
    {
      title: "List Travel Corridors",
      description: "List all curated canyon and mountain pass travel corridors monitored by Cirque.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async (_args, ctx) => {
      const res = await get("/v1/travel/corridors", undefined, false, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.corridors)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "get_accuracy_summary",
    {
      title: "Get Accuracy & Verification Summary",
      description: "Read Cirque's offline benchmark scorecard, live D1 verification summary, and production holdout metrics.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async (_args, ctx) => {
      const [scorecardRes, liveRes] = await Promise.all([
        get("/v1/accuracy", undefined, false, ctx.mcpReq.signal),
        get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal),
      ]);
      const scorecardData =
        scorecardRes.data && isValidScorecardData(scorecardRes.data) ? scorecardRes.data : null;
      const scorecardReason = scorecardData
        ? undefined
        : (scorecardRes.data ? "invalid_response" : (scorecardRes.reason ?? "upstream_unavailable"));
      const liveData =
        liveRes.data && isValidLiveSummaryData(liveRes.data) ? liveRes.data : null;
      const liveReason = liveData
        ? undefined
        : (liveRes.data ? "invalid_response" : (liveRes.reason ?? "upstream_unavailable"));
      const combinedSource = { scorecard: scorecardRes.source, liveSummary: liveRes.source };

      if (!scorecardData && !liveData) {
        const reason =
          liveReason === scorecardReason
            ? (liveReason ?? "upstream_unavailable")
            : (liveReason ?? scorecardReason ?? "upstream_unavailable");
        return output(
          {
            status: "unknown",
            reason,
            message: explain(reason),
            source: combinedSource,
            errors: {
              scorecard: { reason: scorecardReason, message: explain(scorecardReason) },
              liveSummary: { reason: liveReason, message: explain(liveReason) },
            },
          },
          true,
        );
      }

      const errors: JsonObject = {};
      if (scorecardReason) {
        errors.scorecard = { reason: scorecardReason, message: explain(scorecardReason) };
      }
      if (liveReason) {
        errors.liveSummary = { reason: liveReason, message: explain(liveReason) };
      }
      return result({
        source: combinedSource,
        data: {
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          scorecard: scorecardData,
          liveSummary: liveData,
          ...(Object.keys(errors).length > 0 ? { errors } : {}),
        },
      });
    },
  );

  server.registerResource(
    "cirque-accuracy-summary",
    "cirque://accuracy/summary",
    {
      title: "Cirque Accuracy & Verification Summary",
      description: "Live operational verification ledger plus holdout benchmarks for the production models cirque-3.0-conus and cirque-3.0-global.",
      mimeType: "application/json",
    },
    async (uri, ctx) => {
      const res = await get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal);
      const validLive = res.data && isValidLiveSummaryData(res.data) ? res.data : null;
      if (!validLive) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({
            status: "unknown",
            reason,
            message: explain(reason),
            source: res.source,
            models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
            holdoutConus: CIRQUE_MODELS.conus,
            holdoutGlobal: CIRQUE_MODELS.global,
            liveSummary: { status: "unknown", reason, message: explain(reason) },
          }),
        );
      }
      return boundedResourceJson(
        uri,
        {
          source: res.source,
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          liveSummary: validLive,
        },
        () => ({
          status: "unknown",
          reason: "response_too_large",
          message: explain("response_too_large"),
          source: res.source,
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          liveSummary: { status: "unknown", reason: "response_too_large", message: explain("response_too_large") },
        }),
      );
    },
  );

  server.registerResource(
    "cirque-resorts-catalog",
    "cirque://resorts/catalog",
    {
      title: "Cirque Monitored Resorts Catalog",
      description: "Ranked resort dashboard summary with slugs, regions, and 7-day snow totals.",
      mimeType: "application/json",
    },
    async (uri, ctx) => {
      const res = await get("/v1/dashboard", undefined, false, ctx.mcpReq.signal);
      if (!res.data || !isValidDashboardData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...res.data, source: res.source, ...noted(rankingNote(res.data.leaders)) },
        () => ({
          status: "unknown",
          source: res.source,
          reason: "response_too_large",
          message: explain("response_too_large"),
        }),
      );
    },
  );

  server.registerResource(
    "cirque-research-paper",
    "cirque://research/paper",
    {
      title: "Cirque Research Paper & LLM Index",
      description: "Links and summary for the Cirque white paper, CirqueBench datasets, and .md/.json LLM endpoints.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# Cirque: Physics-Informed Conformal Distillation for Mountain Snowfall",
            "",
            "- **White Paper (Web & Markdown):** https://cirque.ski/research · https://cirque.ski/research.md",
            "- **LLM Index:** https://cirque.ski/llms.txt · https://cirque.ski/llms-full.txt",
            "- **Hugging Face Datasets (`CirqueBench`, CC-BY-SA-4.0):** https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
            "- **Hugging Face Weights (`Cirque-3.0-Edge-CONUS` / `Cirque-3.0-Edge-Global`, GPL-3.0-or-later):** https://huggingface.co/andrewbierman/cirque-1-edge",
          ].join("\n"),
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-resort-forecast",
    new ResourceTemplate("cirque://resorts/{slug}/forecast", {
      list: undefined,
      complete: { slug: completeResortSlug },
    }),
    {
      title: "Resort Snow Forecast (by slug)",
      description: "Elevation-calibrated snowfall quantiles and storm briefing for any tracked resort slug.",
      mimeType: "application/json",
    },
    async (uri, { slug }, ctx) => {
      const param = Array.isArray(slug) ? slug[0] : slug;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        return boundedResourceJson(
          uri,
          { status: "unknown", source: { url: uri.href }, reason: "invalid_slug", message: explain("invalid_slug") },
          () => ({
            status: "unknown",
            source: { url: "cirque://resorts/{slug}/forecast" },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          }),
        );
      }
      const res = await get(`/v1/resorts/${valid.data}/forecast`, undefined, false, ctx.mcpReq.signal);
      const projected = res.data ? projectForecastData(res.data, true, true) : null;
      if (!projected) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...projected.data, source: res.source, ...noted(forecastNote(projected.data)) },
        () => ({ status: "unknown", source: res.source, reason: "response_too_large", message: explain("response_too_large") }),
      );
    },
  );

  server.registerResource(
    "cirque-resort-observations",
    new ResourceTemplate("cirque://resorts/{slug}/observations", {
      list: undefined,
      complete: { slug: completeResortSlug },
    }),
    {
      title: "Resort Station Observations (by slug)",
      description: "Nearby USDA SNOTEL / GHCN station observations for a tracked resort slug.",
      mimeType: "application/json",
    },
    async (uri, { slug }, ctx) => {
      const param = Array.isArray(slug) ? slug[0] : slug;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        return boundedResourceJson(
          uri,
          { status: "unknown", source: { url: uri.href }, reason: "invalid_slug", message: explain("invalid_slug") },
          () => ({
            status: "unknown",
            source: { url: "cirque://resorts/{slug}/observations" },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          }),
        );
      }
      const res = await get(`/v1/resorts/${valid.data}/observations`, undefined, false, ctx.mcpReq.signal);
      if (!res.data || !isValidObservationsData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...withMissingReadingsNull(res.data), source: res.source },
        () => ({ status: "unknown", source: res.source, reason: "response_too_large", message: explain("response_too_large") }),
      );
    },
  );

  server.registerResource(
    "cirque-travel-corridor",
    new ResourceTemplate("cirque://corridors/{corridor}", {
      list: undefined,
      complete: { corridor: completeCorridor },
    }),
    {
      title: "Canyon Travel Corridor Status",
      description: "Sourced road, traction, and closure status for canyon travel corridors.",
      mimeType: "application/json",
    },
    async (uri, { corridor }, ctx) => {
      const param = Array.isArray(corridor) ? corridor[0] : corridor;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        const safeId = typeof param === "string" ? param.slice(0, 100) : "";
        return boundedResourceJson(
          uri,
          unknownTravelCorridor(safeId, "invalid_corridor", { url: uri.href }),
          () => unknownTravelCorridor(safeId, "invalid_corridor", { url: "cirque://corridors/{corridor}" }),
        );
      }
      const res = await get(`/v1/travel/corridors/${valid.data}`, undefined, false, ctx.mcpReq.signal);
      if (!res.data || !isValidTravelCorridorData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(uri, JSON.stringify(unknownTravelCorridor(valid.data, reason, res.source)));
      }
      return boundedResourceJson(
        uri,
        { ...sanitizeTravelData(res.data), source: res.source },
        () => unknownTravelCorridor(valid.data, "response_too_large", res.source),
      );
    },
  );

  server.registerPrompt(
    "plan-powder-trip",
    {
      title: "Plan a Powder Trip",
      description: "Find the best upcoming storm window and canyon road status for a ski region.",
      argsSchema: {
        region: completable(z.string().trim().min(1).max(100).describe("Mountain region or state (e.g. Wasatch, Colorado, Japan, Alps)"), completeRegion),
        days: z.string().trim().min(1).max(20).optional().describe("Trip horizon in days (default 3-5)"),
      },
    },
    ({ region, days }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Use get_snow_dashboard and search_resorts for "${region}", then call get_resort_forecast for the top 3 resorts over the next ${days ?? "3-5"} days. Compare Base/Mid/Summit snowfall ranges (p10-p90), snow-to-liquid ratio, ridge wind, and travel corridor status.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "compare-resorts",
    {
      title: "Compare Resorts Side by Side",
      description: "Compare snowfall, snow quality, wind scour, and elevation bands across resorts.",
      argsSchema: {
        resorts: z.string().trim().min(1).max(500).describe("Comma-separated resort names or slugs (e.g. alta,snowbird,jackson-hole)"),
      },
    },
    ({ resorts }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Search and fetch get_resort_forecast for each resort in "${resorts}". Summarize 24h/48h/7d snowfall (p10/p50/p90), freezing level, ridge wind scour, and model agreement.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "explain-forecast-physics",
    {
      title: "Explain Resort Forecast Physics",
      description: "Break down NWP model spread, 700 hPa DGZ, SLR, and SNOTEL observations for a resort.",
      argsSchema: {
        resort: completable(z.string().trim().min(1).max(100).describe("Resort slug (e.g. alta)"), completeResortSlug),
      },
    },
    ({ resort }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Call get_resort_forecast and get_resort_observations for "${resort}", and read cirque://accuracy/summary. Explain the elevation-band snowfall range, snow density (SLR), upper-air temperature, and nearby SNOTEL ground truth.`,
          },
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-forecast-widget",
    "ui://widget/forecast-card.html",
    {
      title: "Cirque Forecast Card (ChatGPT Apps SDK)",
      description: "Interactive Base, Mid, and Summit snowfall card rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Interactive Base, Mid, and Summit snowfall card with follow-up actions.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": { connect_domains: ["https://api.cirque.ski"], resource_domains: ["https://cirque.ski"] },
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --band: rgba(15,23,42,0.55); --accent: #7dd3fc; }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --band: #f1f5f9; --accent: #0284c7; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 6px; }
  .sub { font-size: 12px; color: var(--muted); margin: 0 0 12px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .band { background: var(--band); border-radius: 10px; padding: 10px; }
  .lbl { font-size: 11px; text-transform: uppercase; color: var(--accent); font-weight: 600; }
  .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
  .actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--border); background: transparent; color: var(--fg); border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
</style>
</head>
<body>
<div class="card">
  <div class="title" id="name">Cirque Mountain Forecast</div>
  <div class="sub" id="summary">Loading forecast...</div>
  <div class="grid" id="bands"></div>
  <div class="actions">
    <button class="btn" id="btn-obs">Station Observations</button>
    <button class="btn" id="btn-open">Open on cirque.ski</button>
  </div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const out = oa.toolOutput || {};
    const meta = oa.toolResponseMetadata || {};
    const isUnknown = out.status === "unknown";
    const data = (!isUnknown && out.data && typeof out.data === "object") ? out.data : (!isUnknown ? out : {});
    const slug = typeof data.resortSlug === "string" ? data.resortSlug.trim() : "";
    document.getElementById("name").textContent = isUnknown
      ? "Forecast unavailable"
      : (data.resortName || slug || "Cirque Forecast");
    const provenance = data.provenance || {};
    const madeAt = new Date(provenance.generatedAt);
    const age = provenance.cacheStatus !== "stale"
      ? ""
      : "Weather models could not be reached. This is an older forecast" +
        (Number.isNaN(madeAt.getTime()) ? ". " : ", made " + madeAt.toLocaleString() + ". ");
    document.getElementById("summary").textContent = isUnknown
      ? (typeof out.message === "string" && out.message ? out.message : "Forecast data is currently unavailable.")
      : age + ((data.briefing && data.briefing.headline) || "Elevation-calibrated snowfall quantiles (p10-p90).");
    const bands = isUnknown ? {} : (meta.bands || data.bands || {});
    const el = document.getElementById("bands");
    el.replaceChildren();
    ["base", "mid", "summit"].forEach((k) => {
      const b = bands[k];
      if (!b || typeof b !== "object") return;
      const div = document.createElement("div");
      div.className = "band";
      const lbl = document.createElement("div");
      lbl.className = "lbl";
      lbl.textContent = k;
      const val = document.createElement("div");
      val.className = "val";
      const snow48h = b.snow48h && typeof b.snow48h.p50Cm === "number" && Number.isFinite(b.snow48h.p50Cm) ? b.snow48h.p50Cm : null;
      const snow7d = b.snow7d && typeof b.snow7d.p50Cm === "number" && Number.isFinite(b.snow7d.p50Cm) ? b.snow7d.p50Cm : null;
      val.textContent = snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : (b.snowQuality || "--"));
      div.append(lbl, val);
      el.appendChild(div);
    });
    document.getElementById("btn-obs").onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Check SNOTEL observations and travel corridor for " + (data.resortName || slug || "this resort") });
    document.getElementById("btn-open").onclick = () => {
      if (!oa.openExternal) return;
      const hasValidResortUrl = !isUnknown &&
        Boolean(slug) &&
        typeof meta.resortUrl === "string" &&
        meta.resortUrl.startsWith("https://cirque.ski/forecast/") &&
        meta.resortUrl.length > "https://cirque.ski/forecast/".length;
      const href = hasValidResortUrl
        ? meta.resortUrl
        : (slug ? "https://cirque.ski/forecast/" + encodeURIComponent(slug) : "https://cirque.ski");
      oa.openExternal({ href });
    };
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`,
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-dashboard-widget",
    "ui://widget/snow-dashboard.html",
    {
      title: "Cirque Snowfall Leaderboard (ChatGPT Apps SDK)",
      description: "Ranked storm snowfall leaderboard rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Ranked ski resort snowfall leaderboard with quick forecast drill-down.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": { connect_domains: ["https://api.cirque.ski"], resource_domains: ["https://cirque.ski"] },
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --row: rgba(15,23,42,0.5); }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --row: #f1f5f9; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 10px; }
  .row { display: flex; justify-content: space-between; align-items: center; background: var(--row); border-radius: 8px; padding: 8px 10px; margin-bottom: 6px; font-size: 13px; cursor: pointer; }
  .muted { color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<div class="card">
  <div class="title">Cirque Snowfall Leaders</div>
  <div id="rows"></div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const el = document.getElementById("rows");
    el.replaceChildren();
    if (!oa.toolOutput || typeof oa.toolOutput !== "object") {
      const loading = document.createElement("div");
      loading.className = "muted";
      loading.textContent = "Loading snowfall leaderboard...";
      el.appendChild(loading);
      return;
    }
    const out = oa.toolOutput;
    const isUnknown = out.status === "unknown";
    const data = (!isUnknown && out.data && typeof out.data === "object") ? out.data : (!isUnknown ? out : {});
    if (isUnknown || !Array.isArray(data.leaders)) {
      const msg = document.createElement("div");
      msg.className = "muted";
      msg.textContent = typeof out.message === "string" && out.message ? out.message : "Snowfall leaderboard is currently unavailable.";
      el.appendChild(msg);
      return;
    }
    const missing = Array.isArray(data.unavailableSlugs) ? data.unavailableSlugs : [];
    const addMissing = () => {
      if (missing.length === 0) return;
      const line = document.createElement("div");
      line.className = "muted";
      line.textContent = "No current forecast: " + missing.join(", ");
      el.appendChild(line);
    };
    const leaders = data.leaders.slice(0, 8);
    if (leaders.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "No resorts matched this snowfall leaderboard query.";
      el.appendChild(empty);
      addMissing();
      return;
    }
    leaders.forEach((r) => {
      if (!r || typeof r !== "object") return;
      const div = document.createElement("div");
      div.className = "row";
      const label = String(r.name || r.slug || "");
      const nameEl = document.createElement("span");
      nameEl.textContent = label;
      const snowEl = document.createElement("span");
      snowEl.className = "muted";
      const snow48h = r.snow48h && typeof r.snow48h.p50Cm === "number" && Number.isFinite(r.snow48h.p50Cm) ? r.snow48h.p50Cm : null;
      const snow7d = r.snow7d && typeof r.snow7d.p50Cm === "number" && Number.isFinite(r.snow7d.p50Cm) ? r.snow7d.p50Cm : null;
      const madeAt = new Date(r.generatedAt);
      const age = r.stale !== true
        ? ""
        : " (older forecast" + (Number.isNaN(madeAt.getTime()) ? ")" : ", made " + madeAt.toLocaleString() + ")");
      snowEl.textContent = (snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : "")) + age;
      div.append(nameEl, snowEl);
      div.onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Show full Base/Mid/Summit forecast for " + (label || "this resort") });
      el.appendChild(div);
    });
    addMissing();
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`,
        },
      ],
    }),
  );

  return server;
}
