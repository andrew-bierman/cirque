import type { TravelResult } from "@cirque/contracts";
import type { FetcherLike } from "../pipeline/fetch-types";
import type { Env } from "../types";

export const TRAVEL_SNAPSHOT_FRESH_MS = 30 * 60_000;
export const TRAVEL_FUTURE_SKEW_MS = 60_000;
export const TRAVEL_MAX_RESPONSE_BYTES = 512 * 1024;
export const TRAVEL_USER_AGENT = "CirqueWeather/1.0 (+https://cirque.ski)";

type Row = Record<string, unknown>;
type AlertItem = TravelResult["alerts"]["items"][number];

const iso = (ms: number) => new Date(ms).toISOString();
const asObject = (v: unknown): Row | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : undefined;

function hashAlertId(rawId: string): number {
  let hash = 0;
  for (let i = 0; i < rawId.length; i++) {
    hash = (hash * 31 + rawId.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) || 1;
}

export function parseNwsZoneAlerts(
  payload: unknown,
  now: number,
): { items: AlertItem[]; latestUpdatedAt: string | null } {
  const features = asObject(payload)?.features;
  if (!Array.isArray(features)) return { items: [], latestUpdatedAt: null };

  const items: AlertItem[] = [];
  let latestMs: number | null = null;
  for (const feature of features) {
    const props = asObject(asObject(feature)?.properties);
    if (!props) continue;
    const sentStr =
      typeof props.sent === "string"
        ? props.sent
        : typeof props.effective === "string"
          ? props.effective
          : null;
    const expiresStr = typeof props.expires === "string" ? props.expires : null;
    if (!sentStr) continue;
    const sentMs = Date.parse(sentStr);
    if (!Number.isFinite(sentMs) || sentMs > now + TRAVEL_FUTURE_SKEW_MS)
      continue;
    if (expiresStr) {
      const expiresMs = Date.parse(expiresStr);
      if (Number.isFinite(expiresMs) && expiresMs <= now) continue;
    }
    const headline =
      (typeof props.headline === "string" && props.headline.trim()) ||
      (typeof props.event === "string" && props.event.trim()) ||
      "";
    if (!headline) continue;
    const rawId = typeof props.id === "string" ? props.id : headline;
    items.push({
      id: hashAlertId(rawId),
      message: headline,
      updatedAt: iso(sentMs),
    });
    if (latestMs === null || sentMs > latestMs) latestMs = sentMs;
  }

  return {
    items: items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    latestUpdatedAt: latestMs === null ? null : iso(latestMs),
  };
}

export function isNwsSnapshotFresh(
  payload: unknown,
  uploadedMs: number | null,
  now: number,
): boolean {
  const obj = asObject(payload);
  if (!obj || !Array.isArray(obj.features)) return false;
  const withinWindow = (ms: number) =>
    ms <= now + TRAVEL_FUTURE_SKEW_MS && now - ms <= TRAVEL_SNAPSHOT_FRESH_MS;
  if (uploadedMs !== null && !withinWindow(uploadedMs)) return false;
  if (typeof obj.updated === "string") {
    const updatedMs = Date.parse(obj.updated);
    if (Number.isFinite(updatedMs)) return withinWindow(updatedMs);
  }
  // Nothing dates this snapshot, so its age cannot be verified: it is never treated as current.
  return uploadedMs !== null;
}

export async function fetchQualifiedFeaturesJson(
  fetcher: FetcherLike,
  url: string,
): Promise<{ payload: unknown; rawText: string } | null> {
  try {
    const response = await fetcher(url, {
      // Workers rejects "error". A redirect answer is not ok, so it still counts as a failure
      redirect: "manual",
      headers: { "User-Agent": TRAVEL_USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const rawText = await response.text();
    if (rawText.length > TRAVEL_MAX_RESPONSE_BYTES) return null;
    const payload = JSON.parse(rawText) as unknown;
    // ArcGIS/NWS feature feeds must carry a `features` array; an error payload must never overwrite a valid snapshot.
    if (!Array.isArray(asObject(payload)?.features)) return null;
    return { payload, rawText };
  } catch {
    return null;
  }
}

export interface TravelR2Snapshot {
  payload: unknown;
  uploadedMs: number | null;
}

interface EtagCachedTravelSnapshot extends TravelR2Snapshot {
  etag: string;
}

let inFlightTravelR2Reads = new WeakMap<object, Map<string, Promise<TravelR2Snapshot>>>();
let etagTravelR2Cache = new WeakMap<object, Map<string, EtagCachedTravelSnapshot>>();

/** Clears isolate-local travel R2 coalescing and ETag-validated snapshot caches. */
export function clearTravelR2Cache(): void {
  inFlightTravelR2Reads = new WeakMap();
  etagTravelR2Cache = new WeakMap();
}

function getBucketMap<T>(store: WeakMap<object, Map<string, T>>, bucket: object): Map<string, T> {
  let map = store.get(bucket);
  if (!map) {
    map = new Map();
    store.set(bucket, map);
  }
  return map;
}

function extractR2Etag(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { etag?: unknown; httpEtag?: unknown };
  if (typeof record.etag === "string" && record.etag.length > 0) return record.etag;
  if (typeof record.httpEtag === "string" && record.httpEtag.length > 0) return record.httpEtag;
  return null;
}

export async function readTravelR2Snapshot(
  env: Env,
  key: string,
): Promise<TravelR2Snapshot> {
  const bucket = env.FORECAST_BUCKET;
  if (!bucket) return { payload: null, uploadedMs: null };

  const bucketInFlight = getBucketMap(inFlightTravelR2Reads, bucket);
  const existingFlight = bucketInFlight.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const readPromise = (async (): Promise<TravelR2Snapshot> => {
    const etagCache = getBucketMap(etagTravelR2Cache, bucket);
    try {
      const data = await bucket.get(key);
      if (
        data &&
        "size" in data &&
        typeof data.size === "number" &&
        Number.isFinite(data.size) &&
        data.size >= 0 &&
        data.size <= TRAVEL_MAX_RESPONSE_BYTES
      ) {
        const uploadedRaw =
          "uploaded" in data
            ? (data as { uploaded?: unknown }).uploaded
            : undefined;
        const uploadedMs =
          uploadedRaw instanceof Date && Number.isFinite(uploadedRaw.getTime())
            ? uploadedRaw.getTime()
            : typeof uploadedRaw === "string" &&
                Number.isFinite(Date.parse(uploadedRaw))
              ? Date.parse(uploadedRaw)
              : null;

        const etag = extractR2Etag(data);
        if (etag) {
          const cached = etagCache.get(key);
          if (cached && cached.etag === etag) {
            const body =
              "body" in data
                ? (data as { body?: { cancel?: () => Promise<unknown> } | null }).body
                : null;
            await body?.cancel?.().catch(() => {});
            return { payload: cached.payload, uploadedMs: uploadedMs ?? cached.uploadedMs };
          }
        }

        const payload = await data.json();
        if (etag) {
          etagCache.set(key, { etag, payload, uploadedMs });
        } else {
          etagCache.delete(key);
        }
        return { payload, uploadedMs };
      }
      etagCache.delete(key);
    } catch {
      // Unavailable; handled by caller
    }
    return { payload: null, uploadedMs: null };
  })().finally(() => {
    if (bucketInFlight.get(key) === readPromise) {
      bucketInFlight.delete(key);
    }
  });

  bucketInFlight.set(key, readPromise);
  return readPromise;
}

export async function putTravelR2Text(
  env: Env,
  key: string,
  rawText: string,
): Promise<void> {
  if (env.FORECAST_BUCKET && typeof env.FORECAST_BUCKET.put === "function") {
    try {
      await env.FORECAST_BUCKET.put(key, rawText, {
        httpMetadata: { contentType: "application/json" },
      });
      etagTravelR2Cache.get(env.FORECAST_BUCKET)?.delete(key);
    } catch {
      // Best-effort R2 cache write
    }
  }
}

export async function refreshNwsZoneAlertsSnapshot(
  env: Env,
  feedUrl: string,
  snapshotKey: string,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<unknown> {
  const res = await fetchQualifiedFeaturesJson(fetcher, feedUrl);
  if (res) {
    await putTravelR2Text(env, snapshotKey, res.rawText);
    return res.payload;
  }
  return null;
}
