import type { FetcherLike } from "../pipeline/fetch-types";
import { getRequestScopeKey } from "../routes/runtime";
import type { Env } from "../types";
import type { Corridor, TravelProvider, TravelResult } from "./travel-status";

const TRAFFIC = "https://www.udottraffic.utah.gov";
export const UDOT_CANYON_NOTICES =
  "https://cottonwoodcanyons.udot.utah.gov/road-information/";
// Embedded by UDOT's official /roadrestrictions page. No upstream row timestamps.
export const UDOT_TRACTION_CSV =
  "https://docs.google.com/spreadsheets/d/1JjdTh7ahRjev_j_sgNoU6T9eQFqbvjcQKRvXPZBZ6rc/pub?output=csv";

const UDOT_EVENTS_WHERE = [
  ...["SR-210", "SR 210", "SR210", "SR-190", "SR 190", "SR190", "COTTONWOOD"].map(
    (term) => `UPPER(RoadwayName) LIKE '%${term}%'`,
  ),
  ...[
    "SR-210",
    "SR 210",
    "SR210",
    "SR-190",
    "SR 190",
    "SR190",
    "COTTONWOOD",
    "ALTA",
    "SNOWBIRD",
    "BRIGHTON",
    "SOLITUDE",
  ].flatMap((term) => [
    `UPPER(Location) LIKE '%${term}%'`,
    `UPPER(Description) LIKE '%${term}%'`,
  ]),
].join(" OR ");

export const UDOT_RTR_FEED =
  "https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Roads_To_Recreation_Data_Public_View/FeatureServer/0/query?where=CANYON%20IN%20(%27Little%20Cottonwood%20Canyon%27,%27Big%20Cottonwood%20Canyon%27)&outFields=OBJECTID_1,Route_Name,CANYON,DIRECTION,Current_Travel_Time__min_,Free_Flow_Travel_Time__min_,Delay_Factor,Distance__miles_,LATEST_LOCAL_DATETIME&returnGeometry=false&f=json";
export const UDOT_EVENTS_FEED =
  `https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Traffic_Events_View/FeatureServer/0/query?where=${encodeURIComponent(UDOT_EVENTS_WHERE)}&outFields=OBJECTID,County,Description,Direction,EventCategory,EventSubType,Reason,IsFullClosure,LaneImpact,LastUpdated,Location,RoadwayName,Severity,SourceId,StartTime,EndTime&returnGeometry=false&f=json`;
export const NWS_UTZ111_ALERTS_FEED =
  "https://api.weather.gov/alerts/active?zone=UTZ111";

export const UDOT_RTR_SNAPSHOT = "travel/udot/cottonwood-travel-times.json";
export const UDOT_EVENTS_SNAPSHOT = "travel/udot/traffic-events.json";
export const UDOT_NWS_SNAPSHOT = "travel/udot/nws-utz111-alerts.json";

const BULLETIN_CACHE_MS = 60_000;
const RTR_FRESH_MS = 30 * 60_000;
const EVENT_MAX_AGE_MS = 24 * 60 * 60_000;
const FUTURE_SKEW_MS = 60_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const USER_AGENT = "CirqueWeather/1.0 (+https://cirque.ski)";

const CANYON_BY_CORRIDOR: Record<string, string> = {
  "little-cottonwood-canyon": "Little Cottonwood Canyon",
  "big-cottonwood-canyon": "Big Cottonwood Canyon",
};

const CORRIDOR_MATCHERS: Record<string, RegExp> = {
  "little-cottonwood-canyon": /\bSR[-\s]?210\b|\blittle\s+cottonwood\b/i,
  "big-cottonwood-canyon": /\bSR[-\s]?190\b|\bbig\s+cottonwood\b/i,
};

type Row = Record<string, unknown>;
type Observation = TravelResult["road"]["observations"][number];
type ClosureEvent = TravelResult["closure"]["events"][number];
type PublishedOrder = NonNullable<TravelResult["traction"]["publishedOrder"]>;
type AlertItem = TravelResult["alerts"]["items"][number];

const normalize = (s: string | undefined) => s?.trim().toLowerCase() ?? "";
const iso = (ms: number) => new Date(ms).toISOString();
const asObject = (v: unknown): Row | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : undefined;

function parseCsvLine(line: string): string[] {
  // The published bulletin includes quoted comma-separated county names.
  return (line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((part) =>
    part.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'),
  );
}

function getOrder(csv: string, corridor: Corridor): PublishedOrder | null {
  const rows = csv.split(/\r?\n/).map(parseCsvLine);
  if (
    !rows.some((row) =>
      [1, 2, 5, 6, 7].every(
        (col, i) =>
          normalize(row[col]) ===
          [
            "location reference",
            "roadway",
            "direction",
            "traction devices required",
            "restriction type",
          ][i],
      ),
    )
  ) {
    return null;
  }
  const matches = rows.filter(
    (row) =>
      normalize(row[1]) === normalize(corridor.name) &&
      normalize(row[2]) === normalize(corridor.roadway),
  );
  const row = matches.length === 1 ? matches[0] : undefined;
  const requires = normalize(row?.[6]);
  const type = row?.[7]?.trim();
  if (
    !type ||
    (requires !== "yes" && requires !== "no") ||
    (requires === "yes") === (normalize(type) === "none")
  ) {
    return null;
  }
  return {
    devicesRequired: requires === "yes",
    type,
    direction: row?.[5]?.trim() || null,
  };
}

function parseArcGisUtcDateTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value
    .trim()
    .match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\s+(AM|PM)$/i);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  let hour = Number(match[4]);
  const minute = Number(match[5]);
  const ampm = match[6]!.toUpperCase();
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 1 ||
    hour > 12 ||
    minute > 59
  )
    return null;
  if (ampm === "AM" && hour === 12) hour = 0;
  if (ampm === "PM" && hour !== 12) hour += 12;
  const ms = Date.UTC(year, month - 1, day, hour, minute, 0);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

export function parseUdotTravelTimes(
  payload: unknown,
  corridor: Corridor,
  now: number,
): {
  observations: Observation[];
  latestUpdatedAt: string | null;
  hasPayload: boolean;
  hasFreshRows: boolean;
} {
  const canyon = CANYON_BY_CORRIDOR[corridor.id];
  const features = asObject(payload)?.features;
  if (!canyon || !Array.isArray(features)) {
    return {
      observations: [],
      latestUpdatedAt: null,
      hasPayload: false,
      hasFreshRows: false,
    };
  }

  const byId = new Map<number, Row[]>();
  const matching: Row[] = [];
  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    if (!attrs || attrs.CANYON !== canyon) continue;
    const id = attrs.OBJECTID_1;
    if (typeof id !== "number" || !Number.isInteger(id)) continue;
    byId.set(id, [...(byId.get(id) ?? []), attrs]);
    matching.push(attrs);
  }

  // Fail closed if duplicate OBJECTID_1 records exist for this canyon.
  if ([...byId.values()].some((group) => group.length !== 1)) {
    return {
      observations: [],
      latestUpdatedAt: null,
      hasPayload: true,
      hasFreshRows: false,
    };
  }

  const parsed: Array<{
    orderKey: number;
    directionRank: number;
    obs: Observation;
    recordedMs: number;
  }> = [];
  for (const attrs of matching) {
    const id = attrs.OBJECTID_1 as number;
    const routeName =
      typeof attrs.Route_Name === "string" ? attrs.Route_Name.trim() : "";
    const direction =
      attrs.DIRECTION === "Up" || attrs.DIRECTION === "Down"
        ? attrs.DIRECTION
        : null;
    const current = attrs.Current_Travel_Time__min_;
    const freeFlow = attrs.Free_Flow_Travel_Time__min_;
    const recorded = attrs.LATEST_LOCAL_DATETIME;

    if (
      !routeName ||
      !direction ||
      typeof current !== "number" ||
      !Number.isFinite(current) ||
      current <= 0 ||
      typeof freeFlow !== "number" ||
      !Number.isFinite(freeFlow) ||
      freeFlow <= 0 ||
      typeof recorded !== "number" ||
      !Number.isFinite(recorded)
    ) {
      continue;
    }

    if (recorded > now + FUTURE_SKEW_MS || now - recorded > RTR_FRESH_MS) {
      continue;
    }

    const delay = Math.round(current - freeFlow);
    const condition =
      delay > 0
        ? `${Math.round(current)} min (+${delay} min delay, free-flow ${Math.round(freeFlow)} min)`
        : `${Math.round(current)} min (free-flow ${Math.round(freeFlow)} min)`;

    parsed.push({
      orderKey: id,
      directionRank: direction === "Up" ? 0 : 1,
      recordedMs: recorded,
      obs: {
        segment: `${direction}: ${routeName}`,
        condition,
        weather: null,
        restriction: null,
        updatedAt: iso(recorded),
      },
    });
  }

  parsed.sort(
    (a, b) => a.directionRank - b.directionRank || a.orderKey - b.orderKey,
  );
  const latestMs = parsed.reduce<number | null>(
    (max, item) =>
      max === null || item.recordedMs > max ? item.recordedMs : max,
    null,
  );

  return {
    observations: parsed.map((item) => item.obs),
    latestUpdatedAt: latestMs === null ? null : iso(latestMs),
    hasPayload: true,
    hasFreshRows: parsed.length > 0,
  };
}

function classifyClosureScope(
  directionRaw: string | null,
  isFullClosure: boolean,
): ClosureEvent["scope"] {
  if (!directionRaw) return isFullClosure ? "both_directions" : "unknown";
  const d = directionRaw.trim().toLowerCase();
  if (/^(both|all|both directions)$/.test(d)) return "both_directions";
  if (
    /^(eb|wb|nb|sb|up|down|uphill|downhill|east|west|north|south|eastbound|westbound|northbound|southbound)$/.test(
      d,
    )
  ) {
    return "directional";
  }
  return "unknown";
}

export function parseUdotTrafficEvents(
  payload: unknown,
  corridor: Corridor,
  now: number,
): {
  closures: ClosureEvent[];
  closureUpdatedAt: string | null;
  tractionOrder: PublishedOrder | null;
  tractionUpdatedAt: string | null;
  alerts: AlertItem[];
  alertsUpdatedAt: string | null;
  hasPayload: boolean;
} {
  const matcher = CORRIDOR_MATCHERS[corridor.id];
  const features = asObject(payload)?.features;
  if (!matcher || !Array.isArray(features)) {
    return {
      closures: [],
      closureUpdatedAt: null,
      tractionOrder: null,
      tractionUpdatedAt: null,
      alerts: [],
      alertsUpdatedAt: null,
      hasPayload: false,
    };
  }

  const byId = new Map<number, Row[]>();
  const matching: Row[] = [];
  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    if (!attrs) continue;
    const text = [attrs.RoadwayName, attrs.Location, attrs.Description]
      .filter((v): v is string => typeof v === "string")
      .join(" ");
    if (!matcher.test(text)) continue;
    const id = attrs.OBJECTID;
    if (typeof id !== "number" || !Number.isInteger(id)) continue;
    byId.set(id, [...(byId.get(id) ?? []), attrs]);
    matching.push(attrs);
  }

  if ([...byId.values()].some((group) => group.length !== 1)) {
    return {
      closures: [],
      closureUpdatedAt: null,
      tractionOrder: null,
      tractionUpdatedAt: null,
      alerts: [],
      alertsUpdatedAt: null,
      hasPayload: true,
    };
  }

  const closures: ClosureEvent[] = [];
  const alerts: AlertItem[] = [];
  let latestClosureMs: number | null = null;
  let latestAlertMs: number | null = null;
  let tractionOrder: PublishedOrder | null = null;
  let tractionMs: number | null = null;

  for (const attrs of matching) {
    const id = attrs.OBJECTID as number;
    const updatedMs = parseArcGisUtcDateTime(attrs.LastUpdated);
    if (updatedMs === null || updatedMs > now + FUTURE_SKEW_MS) continue;

    const endMs = parseArcGisUtcDateTime(attrs.EndTime);
    if (endMs !== null && endMs < now) continue;
    if (endMs === null && now - updatedMs > EVENT_MAX_AGE_MS) continue;

    const direction =
      typeof attrs.Direction === "string" && attrs.Direction.trim()
        ? attrs.Direction.trim()
        : null;
    const isFullClosure =
      attrs.IsFullClosure === 1 || attrs.IsFullClosure === true;
    const category =
      typeof attrs.EventCategory === "string" ? attrs.EventCategory.trim() : "";
    const subType =
      typeof attrs.EventSubType === "string" ? attrs.EventSubType.trim() : "";
    const description =
      typeof attrs.Description === "string" ? attrs.Description.trim() : "";
    const location =
      typeof attrs.Location === "string" ? attrs.Location.trim() : "";
    const combined = `${category} ${subType} ${description}`;

    const isClosure =
      isFullClosure ||
      (/\b(closed|closure|avalanche\s+control)\b/i.test(combined) &&
        !/\breopen(ed)?\b/i.test(combined));

    if (isClosure) {
      const scope = classifyClosureScope(direction, isFullClosure);
      closures.push({ id, scope, direction, updatedAt: iso(updatedMs) });
      if (latestClosureMs === null || updatedMs > latestClosureMs)
        latestClosureMs = updatedMs;
    }

    if (
      /\b(traction|chain|chains)\b/i.test(combined) &&
      !/\b(none|lifted|cancelled)\b/i.test(combined)
    ) {
      if (tractionMs === null || updatedMs > tractionMs) {
        tractionOrder = {
          devicesRequired: true,
          type: subType || "Traction Law Active",
          direction,
        };
        tractionMs = updatedMs;
      }
    }

    const summary =
      description ||
      [subType || category, location].filter(Boolean).join(" — ");
    if (summary) {
      alerts.push({ id, message: summary, updatedAt: iso(updatedMs) });
      if (latestAlertMs === null || updatedMs > latestAlertMs)
        latestAlertMs = updatedMs;
    }
  }

  return {
    closures,
    closureUpdatedAt: latestClosureMs === null ? null : iso(latestClosureMs),
    tractionOrder,
    tractionUpdatedAt: tractionMs === null ? null : iso(tractionMs),
    alerts,
    alertsUpdatedAt: latestAlertMs === null ? null : iso(latestAlertMs),
    hasPayload: true,
  };
}

function hashAlertId(rawId: string): number {
  let hash = 0;
  for (let i = 0; i < rawId.length; i++) {
    hash = (hash * 31 + rawId.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) || 1;
}

export function parseNwsUtz111Alerts(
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
    if (!Number.isFinite(sentMs) || sentMs > now + FUTURE_SKEW_MS) continue;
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
    items,
    latestUpdatedAt: latestMs === null ? null : iso(latestMs),
  };
}

async function fetchQualifiedJson(
  fetcher: FetcherLike,
  url: string,
): Promise<{ payload: unknown; rawText: string } | null> {
  try {
    const response = await fetcher(url, {
      redirect: "error",
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const rawText = await response.text();
    if (rawText.length > MAX_RESPONSE_BYTES) return null;
    return { payload: JSON.parse(rawText) as unknown, rawText };
  } catch {
    return null;
  }
}

async function readR2Snapshot(
  env: Env,
  key: string,
): Promise<{ payload: unknown; uploadedMs: number | null }> {
  if (!env.FORECAST_BUCKET) return { payload: null, uploadedMs: null };
  try {
    const data = await env.FORECAST_BUCKET.get(key);
    if (
      data &&
      "size" in data &&
      typeof data.size === "number" &&
      Number.isFinite(data.size) &&
      data.size >= 0 &&
      data.size <= MAX_RESPONSE_BYTES
    ) {
      const uploadedRaw =
        "uploaded" in data ? (data as { uploaded?: unknown }).uploaded : undefined;
      const uploadedMs =
        uploadedRaw instanceof Date && Number.isFinite(uploadedRaw.getTime())
          ? uploadedRaw.getTime()
          : typeof uploadedRaw === "string" && Number.isFinite(Date.parse(uploadedRaw))
            ? Date.parse(uploadedRaw)
            : null;
      return { payload: await data.json(), uploadedMs };
    }
  } catch {
    // Unavailable; handled by caller
  }
  return { payload: null, uploadedMs: null };
}

function isEventsSnapshotFresh(
  payload: unknown,
  uploadedMs: number | null,
  now: number,
): boolean {
  const features = asObject(payload)?.features;
  if (!Array.isArray(features)) return false;
  if (uploadedMs !== null) {
    return uploadedMs <= now + FUTURE_SKEW_MS && now - uploadedMs <= RTR_FRESH_MS;
  }
  let maxUpdatedMs: number | null = null;
  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    const updatedMs = parseArcGisUtcDateTime(attrs?.LastUpdated);
    if (updatedMs !== null && (maxUpdatedMs === null || updatedMs > maxUpdatedMs)) {
      maxUpdatedMs = updatedMs;
    }
  }
  if (maxUpdatedMs !== null) {
    return maxUpdatedMs <= now + FUTURE_SKEW_MS && now - maxUpdatedMs <= RTR_FRESH_MS;
  }
  return true;
}

function isNwsSnapshotFresh(
  payload: unknown,
  uploadedMs: number | null,
  now: number,
): boolean {
  const obj = asObject(payload);
  if (!obj || !Array.isArray(obj.features)) return false;
  if (uploadedMs !== null) {
    if (uploadedMs > now + FUTURE_SKEW_MS || now - uploadedMs > RTR_FRESH_MS) {
      return false;
    }
  }
  if (typeof obj.updated === "string") {
    const updatedMs = Date.parse(obj.updated);
    if (Number.isFinite(updatedMs)) {
      return updatedMs <= now + FUTURE_SKEW_MS && now - updatedMs <= RTR_FRESH_MS;
    }
  }
  return true;
}

async function putR2Text(
  env: Env,
  key: string,
  rawText: string,
): Promise<void> {
  if (env.FORECAST_BUCKET && typeof env.FORECAST_BUCKET.put === "function") {
    try {
      await env.FORECAST_BUCKET.put(key, rawText, {
        httpMetadata: { contentType: "application/json" },
      });
    } catch {
      // Best-effort R2 cache write
    }
  }
}

export async function refreshUdotTravelSnapshots(
  env: Env,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<{ rtr: unknown; events: unknown; nws: unknown }> {
  const [rtrRes, eventsRes, nwsRes] = await Promise.all([
    fetchQualifiedJson(fetcher, UDOT_RTR_FEED),
    fetchQualifiedJson(fetcher, UDOT_EVENTS_FEED),
    fetchQualifiedJson(fetcher, NWS_UTZ111_ALERTS_FEED),
  ]);

  await Promise.all([
    rtrRes
      ? putR2Text(env, UDOT_RTR_SNAPSHOT, rtrRes.rawText)
      : Promise.resolve(),
    eventsRes
      ? putR2Text(env, UDOT_EVENTS_SNAPSHOT, eventsRes.rawText)
      : Promise.resolve(),
    nwsRes
      ? putR2Text(env, UDOT_NWS_SNAPSHOT, nwsRes.rawText)
      : Promise.resolve(),
  ]);

  return {
    rtr: rtrRes?.payload ?? null,
    events: eventsRes?.payload ?? null,
    nws: nwsRes?.payload ?? null,
  };
}

export function createUdotProvider(
  fetcher: FetcherLike,
  clock = Date.now,
): TravelProvider {
  let cachedBulletin: { expires: number; value: string | null } | undefined;
  let r2Refresh:
    | {
        expires: number;
        value: { rtr: unknown; events: unknown; nws: unknown };
      }
    | undefined;
  const inFlightBulletin = new WeakMap<object, Promise<string | null>>();
  const inFlightR2Refresh = new WeakMap<
    object,
    Promise<{ rtr: unknown; events: unknown; nws: unknown }>
  >();
  const nonRequestScope = {};

  async function loadBulletin(): Promise<string | null> {
    try {
      const response = await fetcher(UDOT_TRACTION_CSV, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      return await response.text();
    } catch {
      return null;
    }
  }

  return {
    async read(corridor, env) {
      const now = clock();
      const scopeKey = getRequestScopeKey() ?? env.FORECAST_BUCKET ?? nonRequestScope;
      const canary =
        env.ENVIRONMENT === "development" &&
        env.UDOT_BULLETIN_CANARY === "true";
      let csv: string | null = null;
      if (canary) {
        if (!cachedBulletin || cachedBulletin.expires <= now) {
          let pending = inFlightBulletin.get(scopeKey);
          if (!pending) {
            pending = loadBulletin().finally(() => {
              inFlightBulletin.delete(scopeKey);
            });
            inFlightBulletin.set(scopeKey, pending);
          }
          const value = await pending;
          cachedBulletin = {
            expires: clock() + BULLETIN_CACHE_MS,
            value,
          };
        }
        csv = cachedBulletin.value;
      }
      const canaryOrder = csv === null ? null : getOrder(csv, corridor);

      let rtrPayload: unknown = null;
      let eventsPayload: unknown = null;
      let nwsPayload: unknown = null;

      if (env.FORECAST_BUCKET) {
        const [rtrSnap, eventsSnap, nwsSnap] = await Promise.all([
          readR2Snapshot(env, UDOT_RTR_SNAPSHOT),
          readR2Snapshot(env, UDOT_EVENTS_SNAPSHOT),
          readR2Snapshot(env, UDOT_NWS_SNAPSHOT),
        ]);
        rtrPayload = rtrSnap.payload;
        eventsPayload = eventsSnap.payload;
        nwsPayload = nwsSnap.payload;

        const initialRtr = parseUdotTravelTimes(rtrPayload, corridor, now);
        const eventsFresh = isEventsSnapshotFresh(eventsPayload, eventsSnap.uploadedMs, now);
        const nwsFresh = isNwsSnapshotFresh(nwsPayload, nwsSnap.uploadedMs, now);
        if (
          (!initialRtr.hasFreshRows || !eventsFresh || !nwsFresh) &&
          typeof env.FORECAST_BUCKET.put === "function"
        ) {
          if (!r2Refresh || r2Refresh.expires <= now) {
            let pending = inFlightR2Refresh.get(scopeKey);
            if (!pending) {
              pending = refreshUdotTravelSnapshots(env, fetcher).finally(() => {
                inFlightR2Refresh.delete(scopeKey);
              });
              inFlightR2Refresh.set(scopeKey, pending);
            }
            const value = await pending;
            r2Refresh = {
              expires: clock() + BULLETIN_CACHE_MS,
              value,
            };
          }
          const refreshed = r2Refresh.value;
          if (refreshed.rtr !== null) rtrPayload = refreshed.rtr;
          if (refreshed.events !== null) eventsPayload = refreshed.events;
          if (refreshed.nws !== null) nwsPayload = refreshed.nws;
        }
      }

      const rtr = parseUdotTravelTimes(rtrPayload, corridor, now);
      const events = parseUdotTrafficEvents(eventsPayload, corridor, now);
      const nws = parseNwsUtz111Alerts(nwsPayload, now);

      const road: TravelResult["road"] = rtr.hasFreshRows
        ? {
            status: "reported",
            observations: rtr.observations,
            source: {
              url: UDOT_CANYON_NOTICES,
              updatedAt: rtr.latestUpdatedAt,
            },
          }
        : {
            status: "unknown",
            observations: [],
            source: { url: `${TRAFFIC}/roadconditions`, updatedAt: null },
            reason: !env.FORECAST_BUCKET
              ? "no_qualified_keyless_feed"
              : rtr.hasPayload
                ? "stale_or_unverifiable_snapshot"
                : "no_qualified_snapshot_or_match",
          };

      const hasFullClosure = events.closures.some(
        (c) => c.scope === "both_directions" || c.scope === "unknown",
      );
      const closure: TravelResult["closure"] =
        events.closures.length > 0
          ? {
              status: hasFullClosure ? "closed" : "directional",
              events: events.closures,
              source: {
                url: UDOT_CANYON_NOTICES,
                updatedAt: events.closureUpdatedAt,
              },
            }
          : {
              status: "unknown",
              events: [],
              source: { url: UDOT_CANYON_NOTICES, updatedAt: null },
              reason: events.hasPayload
                ? "no_active_closure_reported"
                : "no_qualified_keyless_feed",
            };

      const combinedAlerts = [...events.alerts, ...nws.items].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
      const latestAlertAt = combinedAlerts[0]?.updatedAt ?? null;
      const alerts: TravelResult["alerts"] =
        combinedAlerts.length > 0
          ? {
              status: "reported",
              items: combinedAlerts,
              source: {
                url:
                  events.alerts.length > 0
                    ? UDOT_CANYON_NOTICES
                    : NWS_UTZ111_ALERTS_FEED,
                updatedAt: latestAlertAt,
              },
            }
          : {
              status: "unknown",
              items: [],
              source: { url: UDOT_CANYON_NOTICES, updatedAt: null },
              reason:
                events.hasPayload || nwsPayload !== null
                  ? "no_active_alerts_reported"
                  : "no_qualified_keyless_feed",
            };

      const traction: TravelResult["traction"] =
        events.tractionOrder !== null
          ? {
              status: "required",
              publishedOrder: events.tractionOrder,
              source: {
                url: UDOT_CANYON_NOTICES,
                updatedAt: events.tractionUpdatedAt,
              },
            }
          : {
              status: "unknown",
              publishedOrder: canaryOrder,
              source: { url: `${TRAFFIC}/roadrestrictions`, updatedAt: null },
              reason: !canary
                ? "no_qualified_timestamped_bulletin"
                : csv === null
                  ? "feed_unavailable"
                  : canaryOrder
                    ? "source_timestamp_not_published"
                    : "no_unambiguous_match",
            };

      return {
        corridor,
        checkedAt: iso(now),
        road,
        traction,
        closure,
        alerts,
      };
    },
  };
}
