import type {
  Resort,
  TrackRecordDay,
  TrackRecordResponse,
  TrackRecordTruth,
} from "@cirque/contracts";
import { hasSnotelStation } from "./snotel";

/** Forecasts archived before this include invented ones and station times that were hours off. */
export const TRACK_RECORD_START = "2026-12-26T06:00:00.000Z";
const TRACK_RECORD_START_MS = Date.parse(TRACK_RECORD_START);
export const TRACK_RECORD_MAX_DAYS = 14;
const MIN_CHECKED_DAYS = 5;
const SNOW_DAY_CM = 2.5;
const ISSUE_HOUR = 6;
const MAX_HOURS_FROM_ISSUE_HOUR = 3;
const MAX_CLOCK_FORMATTERS = 64;

const TRUTH_NOTES: Record<TrackRecordTruth, string> = {
  station:
    "Measured as the change in snow depth at a nearby SNOTEL station. Settling and wind can lower it.",
  model_analysis:
    "No snow station reports here, so this uses Open-Meteo's own estimate of past snowfall. It is not a measurement.",
};

/** A stored 24-hour forecast. `observedCm` is null until its window has been checked. */
export interface TrackRecordRow {
  issuedAt: string;
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  observedCm: number | null;
  /** Null when the row was scored against model analysis rather than a station. */
  observedSweMm?: number | null;
}

const localClockFormatters = new Map<string, Intl.DateTimeFormat>();

function getLocalClockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = localClockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (localClockFormatters.size >= MAX_CLOCK_FORMATTERS) {
      const oldest = localClockFormatters.keys().next().value;
      if (oldest !== undefined) localClockFormatters.delete(oldest);
    }
    localClockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function readLocalClock(
  formatter: Intl.DateTimeFormat,
  ms: number,
): { date: string; hour: number } {
  const parts = formatter.formatToParts(ms);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;
  let minute = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    switch (part.type) {
      case "year":
        year = part.value;
        break;
      case "month":
        month = part.value;
        break;
      case "day":
        day = part.value;
        break;
      case "hour":
        hour = Number(part.value);
        break;
      case "minute":
        minute = Number(part.value);
        break;
    }
  }
  return {
    date: `${year}-${month}-${day}`,
    hour: hour + minute / 60,
  };
}

/** The forecast made nearest 6 AM on each local day, whether or not it has been checked yet. */
function pickDailyForecasts(
  rows: readonly TrackRecordRow[],
  timezone: string,
): Map<string, { row: TrackRecordRow; distance: number }> {
  const byDate = new Map<string, { row: TrackRecordRow; distance: number }>();
  if (rows.length === 0) return byDate;
  const formatter = getLocalClockFormatter(timezone);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const issuedMs = Date.parse(row.issuedAt);
    if (!(issuedMs >= TRACK_RECORD_START_MS)) continue;
    const { date, hour } = readLocalClock(formatter, issuedMs);
    const distance = Math.abs(hour - ISSUE_HOUR);
    if (distance > MAX_HOURS_FROM_ISSUE_HOUR) continue;
    const chosen = byDate.get(date);
    if (!chosen || distance < chosen.distance) {
      byDate.set(date, { row, distance });
    }
  }
  return byDate;
}

function writeHeadline(checkedDays: number, snowDays: number, inRange: number): string {
  if (checkedDays < MIN_CHECKED_DAYS) return "Not enough checked forecasts yet.";
  if (snowDays === 0) return `No snow days in the last ${checkedDays} checked days.`;
  return `${inRange} of ${snowDays} snow ${snowDays === 1 ? "day" : "days"} landed in the forecast range.`;
}

/** Puts recent forecasts for a resort beside the snow that fell, one per local day. */
export function buildTrackRecord(
  resort: Resort,
  rows: readonly TrackRecordRow[],
): TrackRecordResponse {
  const byDate = pickDailyForecasts(rows, resort.timezone);
  const truth: TrackRecordTruth = hasSnotelStation(resort) ? "station" : "model_analysis";
  const allDays: TrackRecordDay[] = [];
  for (const [date, { row }] of byDate) {
    if (row.observedCm === null) continue;
    // Days scored before a resort had a station are not station measurements
    if (truth === "station" && row.observedSweMm === null) continue;
    const observedCm = row.observedCm;
    allDays.push({
      date,
      issuedAt: row.issuedAt,
      p10Cm: row.p10Cm,
      p50Cm: row.p50Cm,
      p90Cm: row.p90Cm,
      observedCm,
      isInRange: observedCm >= row.p10Cm && observedCm <= row.p90Cm,
      isSnowDay: Math.max(row.p50Cm, observedCm) >= SNOW_DAY_CM,
    });
  }
  if (allDays.length > 1) {
    allDays.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
  }
  const days =
    allDays.length > TRACK_RECORD_MAX_DAYS
      ? allDays.slice(0, TRACK_RECORD_MAX_DAYS)
      : allDays;

  let snowDayCount = 0;
  let inRange = 0;
  for (let i = 0; i < days.length; i++) {
    const day = days[i]!;
    if (day.isSnowDay) {
      snowDayCount += 1;
      if (day.isInRange) inRange += 1;
    }
  }
  return {
    resortSlug: resort.slug,
    resortName: resort.name,
    timezone: resort.timezone,
    truth,
    truthNote: TRUTH_NOTES[truth],
    headline: writeHeadline(days.length, snowDayCount, inRange),
    score:
      days.length >= MIN_CHECKED_DAYS && snowDayCount > 0
        ? { snowDays: snowDayCount, inRange }
        : null,
    days,
  };
}
