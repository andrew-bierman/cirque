import type { HourlyPoint } from "@cirque/contracts";

export type ForecastHorizon = "24h" | "48h" | "72h" | "7d";

export const FORECAST_HORIZONS: ReadonlyArray<{
  value: ForecastHorizon;
  label: string;
  hours: number;
}> = [
  { value: "24h", label: "24h", hours: 24 },
  { value: "48h", label: "48h", hours: 48 },
  { value: "72h", label: "72h", hours: 72 },
  { value: "7d", label: "7d", hours: 168 },
];

const HORIZON_HOURS: Record<ForecastHorizon, number> = {
  "24h": 24,
  "48h": 48,
  "72h": 72,
  "7d": 168,
};

export interface HourlyDaySummary {
  date: string;
  label: string;
  startIndex: number;
  count: number;
  totalSnowCm: number;
}

const COMPASS_POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

export function formatCompassDirection(deg: number): string {
  const normalized = ((deg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % COMPASS_POINTS.length;
  return COMPASS_POINTS[idx] ?? "N";
}

const ZONE_SUFFIX = /(Z|[+-]\d{2}:?\d{2})$/;
const WALL_CLOCK_DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|1\d|2[0-8])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const formatterCache = new Map<string, Intl.DateTimeFormat>();
/** Serialized option keys, memoized per options object so hot loops never re-stringify. */
const optionsKeyCache = new WeakMap<object, string>();
/** Bounded memo of fully formatted strings: hour strips re-format the same ~168 stamps per render. */
const formattedCache = new Map<string, string>();
const FORMATTED_CACHE_LIMIT = 4096;

function optionsKey(options: Intl.DateTimeFormatOptions): string {
  let key = optionsKeyCache.get(options);
  if (key === undefined) {
    key = JSON.stringify(options);
    optionsKeyCache.set(options, key);
  }
  return key;
}

const DATE_KEY_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
};
const WEEKDAY_OPTIONS: Intl.DateTimeFormatOptions = { weekday: "short" };
const HOUR_OPTIONS: Intl.DateTimeFormatOptions = { hour: "numeric" };
const HOUR_WITH_DAY_OPTIONS: Intl.DateTimeFormatOptions = {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
};

/**
 * Formats a forecast timestamp in the resort's timezone. The API passes Open-Meteo's
 * resort-local times through without an offset (`2026-12-26T09:00`); those already are
 * resort wall-clock time, so they are formatted as-is and never read in the viewer's zone.
 */
export function formatResortTime(
  isoTime: string,
  timezone: string,
  options: Intl.DateTimeFormatOptions,
  locale = "en-US",
): string {
  const isWallClock = isoTime.includes("T") && !ZONE_SUFFIX.test(isoTime);
  const timeZone = isWallClock ? "UTC" : timezone;
  const key = `${locale}|${timeZone}|${optionsKey(options)}`;
  const resultKey = `${key}|${isoTime}`;
  const cached = formattedCache.get(resultKey);
  if (cached !== undefined) return cached;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    formatterCache.set(key, formatter);
  }
  // Throws RangeError on unparseable input, so failures are never cached.
  const result = formatter.format(new Date(isWallClock ? `${isoTime}Z` : isoTime));
  if (formattedCache.size >= FORMATTED_CACHE_LIMIT) {
    const oldestKey = formattedCache.keys().next().value;
    if (oldestKey !== undefined) {
      formattedCache.delete(oldestKey);
    }
  }
  formattedCache.set(resultKey, result);
  return result;
}

export function getLocalDateKey(isoTime: string, timezone: string): string {
  // Valid wall-clock timestamps with day 01..28 cannot roll across months in UTC.
  if (WALL_CLOCK_DATE_RE.test(isoTime)) {
    return isoTime.slice(0, 10);
  }
  try {
    return formatResortTime(
      isoTime,
      timezone,
      DATE_KEY_OPTIONS,
      "en-CA",
    );
  } catch {
    return isoTime.slice(0, 10);
  }
}

export function getDayShortLabel(isoTime: string, timezone: string, isFirstDay: boolean): string {
  if (isFirstDay) {
    return "Today";
  }
  try {
    return formatResortTime(isoTime, timezone, WEEKDAY_OPTIONS);
  } catch {
    return isoTime.slice(5, 10);
  }
}

/** UTC ISO string for `isoTime`, or `null` when it is not a parseable date. */
function toUtcIsoOrNull(isoTime: string): string | null {
  const ms = new Date(isoTime).getTime();
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const UNKNOWN_TIME_LABEL = "—";

export function formatHourShort(isoTime: string, timezone: string): string {
  try {
    return formatResortTime(isoTime, timezone, HOUR_OPTIONS);
  } catch {
    return toUtcIsoOrNull(isoTime)?.slice(11, 16) ?? UNKNOWN_TIME_LABEL;
  }
}

export function formatHourWithDay(isoTime: string, timezone: string): string {
  try {
    return formatResortTime(isoTime, timezone, HOUR_WITH_DAY_OPTIONS);
  } catch {
    return toUtcIsoOrNull(isoTime)?.slice(0, 16).replace("T", " ") ?? UNKNOWN_TIME_LABEL;
  }
}

export function deriveHourlyDays(hourly: HourlyPoint[], timezone: string): HourlyDaySummary[] {
  const days: HourlyDaySummary[] = [];
  const indexByDate = new Map<string, number>();

  for (let i = 0; i < hourly.length; i++) {
    const point = hourly[i];
    if (!point) continue;
    const date = getLocalDateKey(point.time, timezone);
    const existingIdx = indexByDate.get(date);
    if (existingIdx === undefined) {
      if (days.length >= 7) {
        break;
      }
      indexByDate.set(date, days.length);
      days.push({
        date,
        label: getDayShortLabel(point.time, timezone, days.length === 0),
        startIndex: i,
        count: 1,
        totalSnowCm: point.snowfallCm,
      });
    } else {
      const target = days[existingIdx];
      if (target) {
        target.count += 1;
        target.totalSnowCm += point.snowfallCm;
      }
    }
  }

  return days;
}

export function getHorizonHours(horizon: ForecastHorizon): number {
  return HORIZON_HOURS[horizon] ?? 24;
}

export function sliceHourlyBySelection(
  hourly: HourlyPoint[],
  timezone: string,
  horizon: ForecastHorizon,
  selectedDate: string | null,
): HourlyPoint[] {
  if (selectedDate) {
    const filtered = hourly.filter((p) => getLocalDateKey(p.time, timezone) === selectedDate);
    if (filtered.length > 0) {
      return filtered;
    }
  }
  return hourly.slice(0, getHorizonHours(horizon));
}
