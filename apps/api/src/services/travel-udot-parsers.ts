import {
  TRAVEL_FUTURE_SKEW_MS,
  TRAVEL_SNAPSHOT_FRESH_MS,
  parseNwsZoneAlerts,
} from "./travel-nws";
import type { Corridor, TravelResult } from "./travel-status";

const RTR_FRESH_MS = TRAVEL_SNAPSHOT_FRESH_MS;
const EVENT_MAX_AGE_MS = 24 * 60 * 60_000;
const FUTURE_SKEW_MS = TRAVEL_FUTURE_SKEW_MS;

const CANYON_BY_CORRIDOR: Record<string, string> = {
  "little-cottonwood-canyon": "Little Cottonwood Canyon",
  "big-cottonwood-canyon": "Big Cottonwood Canyon",
};

const CORRIDOR_MATCHERS: Record<string, RegExp> = {
  "little-cottonwood-canyon": /\bSR[-\s]?210\b|\blittle\s+cottonwood\b/i,
  "big-cottonwood-canyon": /\bSR[-\s]?190\b|\bbig\s+cottonwood\b/i,
};

const CSV_TOKEN_RE = /("(?:[^"]|"")*"|[^,]*)(,|$)/g;
const LINE_SPLIT_RE = /\r?\n/;
const TRAILING_COMMA_RE = /,$/;
const OUTER_QUOTES_RE = /^"|"$/g;
const ESCAPED_QUOTE_RE = /""/g;
const ARCGIS_DATETIME_RE = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\s+(AM|PM)$/i;
const BOTH_DIRECTIONS_RE = /^(both|all|both directions)$/;
const DIRECTIONAL_RE =
  /^(eb|wb|nb|sb|up|down|uphill|downhill|east|west|north|south|eastbound|westbound|northbound|southbound)$/;
const PARTIAL_CLOSURE_RE =
  /\b(shoulders?|ramps?|(left|right|center|single|one)[\s-]+lane|lane)\s+(is\s+)?(closed|closures?)\b/gi;
const CLOSURE_KEYWORD_RE = /\b(closed|closure|avalanche\s+control)\b/i;
const REOPENED_RE = /\breopen(ed)?\b/i;
const TRACTION_KEYWORD_RE = /\b(traction|chain|chains)\b/i;
const TRACTION_LIFTED_RE = /\b(none|lifted|cancelled|ended|no longer|not in effect)\b/i;

const BULLETIN_HEADER_COLS = [1, 2, 5, 6, 7] as const;
const BULLETIN_HEADER_NAMES = [
  "location reference",
  "roadway",
  "direction",
  "traction devices required",
  "restriction type",
] as const;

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
  // Fast path when no quoted fields exist (avoids regex + 3 string replacements per cell).
  if (!line.includes('"')) {
    return line.split(",");
  }
  // The published bulletin includes quoted comma-separated county names.
  return (line.match(CSV_TOKEN_RE) ?? []).map((part) =>
    part
      .replace(TRAILING_COMMA_RE, "")
      .replace(OUTER_QUOTES_RE, "")
      .replace(ESCAPED_QUOTE_RE, '"'),
  );
}

export function getUdotBulletinOrder(csv: string, corridor: Corridor): PublishedOrder | null {
  const lines = csv.split(LINE_SPLIT_RE);
  const targetName = normalize(corridor.name);
  const targetRoadway = normalize(corridor.roadway);
  let hasHeader = false;
  let matchedRow: string[] | undefined;
  let matchCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    if (!line) continue;
    const row = parseCsvLine(line);
    if (
      !hasHeader &&
      BULLETIN_HEADER_COLS.every((col, i) => normalize(row[col]) === BULLETIN_HEADER_NAMES[i])
    ) {
      hasHeader = true;
      continue;
    }
    if (normalize(row[1]) === targetName && normalize(row[2]) === targetRoadway) {
      matchCount++;
      if (matchCount > 1) return null;
      matchedRow = row;
    }
  }
  if (!hasHeader) {
    return null;
  }
  const requires = normalize(matchedRow?.[6]);
  const type = matchedRow?.[7]?.trim();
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
    direction: matchedRow?.[5]?.trim() || null,
  };
}

function parseArcGisUtcDateTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(ARCGIS_DATETIME_RE);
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
  ) {
    return null;
  }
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

export interface ParsedUdotTravelTimes {
  observations: Observation[];
  latestUpdatedAt: string | null;
  hasPayload: boolean;
  hasFreshRows: boolean;
}

export function parseUdotTravelTimes(
  payload: unknown,
  corridor: Corridor,
  now: number,
): ParsedUdotTravelTimes {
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

  const seenIds = new Set<number>();
  const matching: Row[] = [];
  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    if (!attrs || attrs.CANYON !== canyon) continue;
    const id = attrs.OBJECTID_1;
    if (typeof id !== "number" || !Number.isInteger(id)) continue;
    // Fail closed immediately if duplicate OBJECTID_1 records exist for this canyon.
    if (seenIds.has(id)) {
      return {
        observations: [],
        latestUpdatedAt: null,
        hasPayload: true,
        hasFreshRows: false,
      };
    }
    seenIds.add(id);
    matching.push(attrs);
  }

  const parsed: Array<{
    orderKey: number;
    directionRank: number;
    obs: Observation;
    recordedMs: number;
  }> = [];
  let latestMs: number | null = null;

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

    if (latestMs === null || recorded > latestMs) {
      latestMs = recorded;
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
  if (BOTH_DIRECTIONS_RE.test(d)) return "both_directions";
  if (DIRECTIONAL_RE.test(d)) return "directional";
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

  const seenIds = new Set<number>();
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
    if (seenIds.has(id)) {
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
    seenIds.add(id);
    matching.push(attrs);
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
    const startMs = parseArcGisUtcDateTime(attrs.StartTime);
    const hasStarted = startMs === null || startMs <= now;
    // A closed shoulder, ramp or single lane does not close the road
    const roadText = combined.replace(PARTIAL_CLOSURE_RE, "");

    const isClosure =
      hasStarted &&
      (isFullClosure ||
        (CLOSURE_KEYWORD_RE.test(roadText) && !REOPENED_RE.test(combined)));

    if (isClosure) {
      const scope = classifyClosureScope(direction, isFullClosure);
      closures.push({ id, scope, direction, updatedAt: iso(updatedMs) });
      if (latestClosureMs === null || updatedMs > latestClosureMs) {
        latestClosureMs = updatedMs;
      }
    }

    if (
      hasStarted &&
      TRACTION_KEYWORD_RE.test(combined) &&
      !TRACTION_LIFTED_RE.test(combined)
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
      if (latestAlertMs === null || updatedMs > latestAlertMs) {
        latestAlertMs = updatedMs;
      }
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

export function parseNwsUtz111Alerts(
  payload: unknown,
  now: number,
): { items: AlertItem[]; latestUpdatedAt: string | null } {
  return parseNwsZoneAlerts(payload, now);
}

export function isEventsSnapshotFresh(
  payload: unknown,
  uploadedMs: number | null,
  now: number,
): boolean {
  const features = asObject(payload)?.features;
  if (!Array.isArray(features)) return false;
  if (uploadedMs !== null) {
    return (
      uploadedMs <= now + FUTURE_SKEW_MS && now - uploadedMs <= RTR_FRESH_MS
    );
  }
  let maxUpdatedMs: number | null = null;
  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    const updatedMs = parseArcGisUtcDateTime(attrs?.LastUpdated);
    if (
      updatedMs !== null &&
      (maxUpdatedMs === null || updatedMs > maxUpdatedMs)
    ) {
      maxUpdatedMs = updatedMs;
    }
  }
  if (maxUpdatedMs !== null) {
    return (
      maxUpdatedMs <= now + FUTURE_SKEW_MS && now - maxUpdatedMs <= RTR_FRESH_MS
    );
  }
  // Nothing dates this snapshot, so its age cannot be verified: it is never treated as current.
  return false;
}
