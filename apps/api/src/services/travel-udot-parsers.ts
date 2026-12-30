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
const TRAILING_COMMA_RE = /,$/;
const OUTER_QUOTES_RE = /^"|"$/g;
const ESCAPED_QUOTE_RE = /""/g;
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
  const targetName = normalize(corridor.name);
  const targetRoadway = normalize(corridor.roadway);
  let hasHeader = false;
  let matchedRow: string[] | undefined;
  let matchCount = 0;

  let lineStart = 0;
  const csvLen = csv.length;
  while (lineStart <= csvLen) {
    const newlineIdx = csv.indexOf("\n", lineStart);
    const rawEnd = newlineIdx === -1 ? csvLen : newlineIdx;
    const lineEnd =
      rawEnd > lineStart && csv.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    if (lineEnd > lineStart) {
      const line = csv.slice(lineStart, lineEnd);
      const row = parseCsvLine(line);
      if (
        !hasHeader &&
        BULLETIN_HEADER_COLS.every((col, i) => normalize(row[col]) === BULLETIN_HEADER_NAMES[i])
      ) {
        hasHeader = true;
      } else if (normalize(row[1]) === targetName && normalize(row[2]) === targetRoadway) {
        matchCount++;
        if (matchCount > 1) return null;
        matchedRow = row;
      }
    }
    if (newlineIdx === -1) break;
    lineStart = newlineIdx + 1;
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

function parseAsciiDigits(raw: string, start: number, len: number): number {
  let out = 0;
  for (let i = start; i < start + len; i++) {
    const d = raw.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    out = out * 10 + d;
  }
  return out;
}

function daysInGregorianMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

/**
 * Parses ArcGIS UTC timestamps in `MM/DD/YYYY HH:MM AM|PM` format without regex or
 * calendar-verification `Date` allocations.
 */
export function parseArcGisUtcDateTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  let start = 0;
  let end = value.length;
  while (start < end && isAsciiWhitespace(value.charCodeAt(start))) start++;
  while (end > start && isAsciiWhitespace(value.charCodeAt(end - 1))) end--;
  // Minimum valid length: "MM/DD/YYYY HH:MM AM" = 19 chars
  if (end - start < 19) return null;

  if (value.charCodeAt(start + 2) !== 47 || value.charCodeAt(start + 5) !== 47) return null;
  const month = parseAsciiDigits(value, start, 2);
  const day = parseAsciiDigits(value, start + 3, 2);
  const year = parseAsciiDigits(value, start + 6, 4);
  if (month < 1 || month > 12 || year < 100 || day < 1 || day > daysInGregorianMonth(year, month)) {
    return null;
  }

  let pos = start + 10;
  const wsAfterDateStart = pos;
  while (pos < end && isAsciiWhitespace(value.charCodeAt(pos))) pos++;
  if (pos === wsAfterDateStart || pos + 5 >= end) return null;

  if (value.charCodeAt(pos + 2) !== 58) return null;
  let hour = parseAsciiDigits(value, pos, 2);
  const minute = parseAsciiDigits(value, pos + 3, 2);
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;

  pos += 5;
  const wsAfterTimeStart = pos;
  while (pos < end && isAsciiWhitespace(value.charCodeAt(pos))) pos++;
  if (pos === wsAfterTimeStart || end - pos !== 2) return null;

  const c0 = value.charCodeAt(pos) | 32; // ASCII lowercase
  const c1 = value.charCodeAt(pos + 1) | 32;
  if (c1 !== 109) return null; // 'm'
  if (c0 === 97) {
    // 'am'
    if (hour === 12) hour = 0;
  } else if (c0 === 112) {
    // 'pm'
    if (hour !== 12) hour += 12;
  } else {
    return null;
  }

  return Date.UTC(year, month - 1, day, hour, minute, 0);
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
  const parsed: Array<{
    orderKey: number;
    directionRank: number;
    obs: Observation;
  }> = [];
  let latestMs: number | null = null;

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
      obs: {
        segment: `${direction}: ${routeName}`,
        condition,
        weather: null,
        restriction: null,
        updatedAt: iso(recorded),
      },
    });
  }

  if (parsed.length > 1) {
    parsed.sort(
      (a, b) => a.directionRank - b.directionRank || a.orderKey - b.orderKey,
    );
  }

  const observations = new Array<Observation>(parsed.length);
  for (let i = 0; i < parsed.length; i++) {
    observations[i] = parsed[i]!.obs;
  }

  return {
    observations,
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
  const closures: ClosureEvent[] = [];
  const alerts: AlertItem[] = [];
  let latestClosureMs: number | null = null;
  let latestAlertMs: number | null = null;
  let tractionOrder: PublishedOrder | null = null;
  let tractionMs: number | null = null;

  for (const feature of features) {
    const attrs = asObject(asObject(feature)?.attributes);
    if (!attrs) continue;
    const matches =
      (typeof attrs.RoadwayName === "string" && matcher.test(attrs.RoadwayName)) ||
      (typeof attrs.Location === "string" && matcher.test(attrs.Location)) ||
      (typeof attrs.Description === "string" && matcher.test(attrs.Description));
    if (!matches) continue;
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
    const updatedIso = iso(updatedMs);

    const isClosure =
      hasStarted &&
      (isFullClosure ||
        (CLOSURE_KEYWORD_RE.test(roadText) && !REOPENED_RE.test(combined)));

    if (isClosure) {
      const scope = classifyClosureScope(direction, isFullClosure);
      closures.push({ id, scope, direction, updatedAt: updatedIso });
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
      alerts.push({ id, message: summary, updatedAt: updatedIso });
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
