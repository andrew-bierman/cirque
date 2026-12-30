import type { FetcherLike } from "../pipeline/fetch-types";
import { createScopedTtlCache } from "../routes/runtime";
import type { Env } from "../types";
import {
  isNwsSnapshotFresh,
  isOversizedContentLength,
  parseNwsZoneAlerts,
  putTravelR2Text,
  readTravelR2Snapshot,
  refreshNwsZoneAlertsSnapshot,
} from "./travel-nws";
import type { TravelProvider, TravelResult } from "./travel-status";

export const CALTRANS_CHAIN_FEED = "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json";
export const CALTRANS_CHAIN_SNAPSHOT = "travel/caltrans/d3-chain-controls.json";
/**
 * NOAA/NWS public-domain forecast zones covering I-80 Donner Pass checkpoints:
 * CAZ133 (Kingvale 39.3174,-120.4310 & Donner Summit 39.3182,-120.3294) and
 * CAZ072 (Donner Lake Interchange 39.3279,-120.2330).
 */
export const NWS_DONNER_ALERTS_FEED =
  "https://api.weather.gov/alerts/active?zone=CAZ072,CAZ133";
export const CALTRANS_NWS_SNAPSHOT = "travel/caltrans/nws-donner-alerts.json";
const QUICKMAP = "https://quickmap.dot.ca.gov/";
const FRESH_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
// Exact Caltrans indexes: the two named checkpoints, in both directions.
// Alternate equipment and roads elsewhere in District 3 are out of scope.
const CHECKPOINTS = new Map([
  ["3-PLA-80-69.01-W-202", { direction: "West", milepost: 170.37, name: "Kingvale" }],
  ["3-PLA-80-69.22-E-190", { direction: "East", milepost: 170.57, name: "Kingvale" }],
  ["3-NEV-80-R009.68L-W-201", { direction: "West", milepost: 180.95, name: "Donner Lake Interchange" }],
  ["3-NEV-80-R009R-E-191", { direction: "East", milepost: 180.12, name: "Donner Lake Interchange" }],
]);
const pt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Los_Angeles", dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
});
const iso = (ms: number) => new Date(ms).toISOString();
type Row = Record<string, unknown>;
const object = (v: unknown): Row | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Row : undefined;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}:\d{2}$/;
const COMMA_NBSP_RE = /[,\u00a0]/g;
const MULTI_SPACE_RE = / +/g;
const ACTIVE_R_CODE_RE = /^R-[123]$/;
const PT_ZONES = ["-07:00", "-08:00"] as const;
const MAX_PT_WALL_TIME_CACHE = 512;
const ptWallTimeCache = new Map<string, number | null>();

function resolvePtWallTimeMs(date: string, time: string): number | null {
  const wallTime = `${date} ${time}`;
  const cached = ptWallTimeCache.get(wallTime);
  if (cached !== undefined) {
    return cached;
  }

  let matchedMs = Number.NaN;
  let matchCount = 0;
  for (let i = 0; i < PT_ZONES.length; i += 1) {
    const ms = Date.parse(`${date}T${time}${PT_ZONES[i]}`);
    if (!Number.isFinite(ms)) continue;
    const formatted = pt.format(new Date(ms));
    if (
      formatted === wallTime ||
      formatted.replace(COMMA_NBSP_RE, " ").replace(MULTI_SPACE_RE, " ") === wallTime
    ) {
      matchedMs = ms;
      matchCount += 1;
    }
  }
  // Fall-back duplicated times and impossible DST times stay unknown.
  const resolved = matchCount === 1 ? matchedMs : null;
  if (ptWallTimeCache.size >= MAX_PT_WALL_TIME_CACHE) {
    const oldestKey = ptWallTimeCache.keys().next().value;
    if (oldestKey !== undefined) {
      ptWallTimeCache.delete(oldestKey);
    }
  }
  ptWallTimeCache.set(wallTime, resolved);
  return resolved;
}

function timestamp(row: Row | undefined, dateName: string, timeName: string): number | null {
  const date = row?.[dateName], time = row?.[timeName];
  if (typeof date !== "string" || typeof time !== "string" ||
    !DATE_RE.test(date) || !TIME_RE.test(time)) return null;
  return resolvePtWallTimeMs(date, time);
}

export function parseCaltransCheckpoints(payload: unknown, now: number) {
  const rows = object(payload)?.data;
  if (!Array.isArray(rows)) return null;
  const byId = new Map<string, Row[]>();
  for (const wrapper of rows) {
    const row = object(object(wrapper)?.cc);
    const id = row?.index;
    if (!row || typeof id !== "string" || !CHECKPOINTS.has(id)) continue;
    const list = byId.get(id);
    if (list) list.push(row);
    else byId.set(id, [row]);
  }
  const checkpoints: Array<{
    id: string;
    direction: string;
    milepost: number;
    name: string;
    code: string;
    updatedAt: string | null;
    statusChangedAt: string | null;
    fresh: boolean;
  }> = [];
  for (const [id, point] of CHECKPOINTS) {
    const matches = byId.get(id);
    const row = matches?.length === 1 ? matches[0] : undefined;
    const loc = object(row?.location);
    const statusData = object(row?.statusData);
    if ((loc?.district !== "3" && loc?.district !== 3) || loc?.route !== "I-80" ||
        loc.direction !== point.direction || Number(loc.milepost) !== point.milepost || row?.inService !== "true") continue;
    const code = statusData?.status;
    if (typeof code !== "string" || !code || code.length > 30 || code === "Not Reported") continue;
    const recorded = timestamp(object(row.recordTimestamp), "recordDate", "recordTime");
    const changed = timestamp(object(statusData?.statusTimestamp), "statusDate", "statusTime");
    checkpoints.push({
      id, ...point, code,
      updatedAt: recorded === null ? null : iso(recorded),
      statusChangedAt: changed === null || recorded === null || changed > recorded ? null : iso(changed),
      fresh: recorded !== null && recorded <= now && now - recorded <= FRESH_MS,
    });
  }
  return checkpoints;
}

async function fetchQualifiedCaltransPayload(
  fetcher: FetcherLike,
): Promise<{ payload: unknown; rawText: string } | null> {
  try {
    const response = await fetcher(CALTRANS_CHAIN_FEED, {
      // Workers rejects "error". A redirect answer is not ok, so it still counts as a failure
      redirect: "manual",
      headers: { "User-Agent": "CirqueWeather/1.0 (+https://cirque.ski)" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || isOversizedContentLength(response, MAX_RESPONSE_BYTES)) {
      await response.body?.cancel?.().catch(() => {});
      return null;
    }
    const rawText = await response.text();
    if (rawText.length > MAX_RESPONSE_BYTES) return null;
    const payload = JSON.parse(rawText) as unknown;
    // A body without rows must not replace the last good snapshot
    if (!Array.isArray(object(payload)?.data)) return null;
    return { payload, rawText };
  } catch {
    return null;
  }
}

export async function refreshCaltransChainSnapshot(
  env: Env,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<unknown> {
  const fetched = await fetchQualifiedCaltransPayload(fetcher);
  if (!fetched) return null;
  await putTravelR2Text(env, CALTRANS_CHAIN_SNAPSHOT, fetched.rawText);
  return fetched.payload;
}

export async function refreshCaltransNwsSnapshot(
  env: Env,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<unknown> {
  return refreshNwsZoneAlertsSnapshot(
    env,
    NWS_DONNER_ALERTS_FEED,
    CALTRANS_NWS_SNAPSHOT,
    fetcher,
  );
}

export function createCaltransProvider(fetcher: FetcherLike, clock = Date.now): TravelProvider {
  const readCachedCanary = createScopedTtlCache<unknown>(60_000);
  const readCachedR2Refresh = createScopedTtlCache<unknown>(60_000);
  const readCachedNwsRefresh = createScopedTtlCache<unknown>(60_000, {
    isEmpty: (value) => value === null,
  });
  return {
    async read(corridor, env) {
      const now = clock();
      let payload: unknown = null;
      let nwsPayload: unknown = null;
      let cachedCheckpoints: ReturnType<typeof parseCaltransCheckpoints> = null;
      if (env.ENVIRONMENT === "development" && env.CALTRANS_CHAIN_CANARY === "true") {
        payload = await readCachedCanary(now, () =>
          fetchQualifiedCaltransPayload(fetcher).then((res) => res?.payload ?? null),
        );
      } else if (env.FORECAST_BUCKET) {
        const [chainSnap, nwsSnap] = await Promise.all([
          readTravelR2Snapshot(env, CALTRANS_CHAIN_SNAPSHOT),
          readTravelR2Snapshot(env, CALTRANS_NWS_SNAPSHOT),
        ]);
        payload = chainSnap.payload;
        nwsPayload = nwsSnap.payload;

        const initialCheckpoints = parseCaltransCheckpoints(payload, now);
        const hasFreshCheckpoint = initialCheckpoints?.some((cp) => cp.fresh) ?? false;
        const nwsFresh = isNwsSnapshotFresh(nwsPayload, nwsSnap.uploadedMs, now);
        if (typeof env.FORECAST_BUCKET.put === "function") {
          const [refreshedPayload, refreshedNws] = await Promise.all([
            !hasFreshCheckpoint
              ? readCachedR2Refresh(now, () => refreshCaltransChainSnapshot(env, fetcher))
              : Promise.resolve(null),
            !nwsFresh
              ? readCachedNwsRefresh(now, () => refreshCaltransNwsSnapshot(env, fetcher))
              : Promise.resolve(null),
          ]);
          if (refreshedPayload !== null) {
            payload = refreshedPayload;
          } else {
            cachedCheckpoints = initialCheckpoints;
          }
          if (refreshedNws !== null) nwsPayload = refreshedNws;
        } else {
          // Warm read-only R2 hit: reuse initialCheckpoints instead of parsing the same payload twice.
          cachedCheckpoints = initialCheckpoints;
        }
      }
      const checkpoints = cachedCheckpoints ?? parseCaltransCheckpoints(payload, now) ?? [];
      // Point controls can show a current requirement somewhere, never that the
      // entire segment or either direction is clear. RC/HT aren't R-levels.
      let hasActiveRequirement = false;
      let latestFresh: string | null = null;
      for (const cp of checkpoints) {
        if (!cp.fresh) continue;
        if (!hasActiveRequirement && ACTIVE_R_CODE_RE.test(cp.code)) {
          hasActiveRequirement = true;
        }
        if (cp.updatedAt !== null && (latestFresh === null || cp.updatedAt > latestFresh)) {
          latestFresh = cp.updatedAt;
        }
      }
      const source = { url: QUICKMAP, updatedAt: null };
      const unknown = "not_covered_by_chain_control_feed";
      const traction: TravelResult["traction"] = {
        status: hasActiveRequirement ? "required" : "unknown",
        scope: "sampled_checkpoints_only",
        checkpoints,
        publishedOrder: null,
        source: { url: CALTRANS_CHAIN_FEED, updatedAt: latestFresh },
        ...(hasActiveRequirement ? {} : { reason: checkpoints.length === 0 ? "no_qualified_snapshot_or_match"
          : latestFresh === null ? "stale_or_unverifiable_snapshot" : "checkpoint_data_cannot_establish_corridor_clearance" }),
      };
      const nws = parseNwsZoneAlerts(nwsPayload, now);
      const alerts: TravelResult["alerts"] =
        nws.items.length > 0
          ? {
              status: "reported",
              items: nws.items,
              source: {
                url: NWS_DONNER_ALERTS_FEED,
                updatedAt: nws.latestUpdatedAt,
              },
            }
          : {
              status: "unknown",
              items: [],
              source:
                nwsPayload !== null
                  ? { url: NWS_DONNER_ALERTS_FEED, updatedAt: null }
                  : source,
              reason:
                nwsPayload !== null ? "no_active_alerts_reported" : unknown,
            };
      return {
        corridor, checkedAt: iso(now), traction,
        road: { status: "unknown", observations: [], source, reason: unknown },
        closure: { status: "unknown", events: [], source, reason: unknown },
        alerts,
      };
    },
  };
}
