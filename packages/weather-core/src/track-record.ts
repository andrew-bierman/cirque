import type {
  Resort,
  TrackRecordDay,
  TrackRecordResponse,
  TrackRecordTruth,
  TrackRecordUngradedDay,
} from "@cirque/contracts";
import { estimateNewSnowCm } from "./calibration";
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
const SWE_MATCH_TOLERANCE_MS = 3 * 3600_000;

const TRUTH_NOTES: Record<TrackRecordTruth, string> = {
  station:
    "New snow measured at a nearby SNOTEL station, from its depth and water content. A figure from water assumes 10:1 snow and never exceeds the wettest weather model. Resort snow reports are not used. Days when the station registered no new snow are not scored, because stations often read zero while snow falls.",
  model_analysis:
    "No snow station or resort report is available here, so no day is scored. Any estimate shown is Open-Meteo's own, not a measurement.",
};

/** A stored 24-hour forecast. `observedCm` is null until its window has been checked. */
export interface TrackRecordRow {
  issuedAt: string;
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  observedCm: number | null;
  /** The station's total water at the window end. Null when scored against model analysis. */
  observedSweMm?: number | null;
  /** The window the forecast covers, used to find the water gained across it. */
  targetWindowStart?: string;
  targetWindowEnd?: string;
  /** The wettest weather model's total, which caps snow inferred from water. */
  maxModelCm?: number | null;
}

/** Water gained over a row's window, from the reading an earlier row stored near its start. */
function waterGainMm(
  row: TrackRecordRow,
  readings: ReadonlyArray<{ endMs: number; sweMm: number }>,
): number | null {
  const startMs = Date.parse(row.targetWindowStart ?? "");
  if (row.observedSweMm == null || !Number.isFinite(startMs)) return null;
  let best: { offsetMs: number; sweMm: number } | null = null;
  for (const reading of readings) {
    const offsetMs = Math.abs(reading.endMs - startMs);
    if (offsetMs <= SWE_MATCH_TOLERANCE_MS && (!best || offsetMs < best.offsetMs)) {
      best = { offsetMs, sweMm: reading.sweMm };
    }
  }
  return best ? row.observedSweMm - best.sweMm : null;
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

function writeHeadline(
  truth: TrackRecordTruth,
  checkedDays: number,
  ungradedDays: number,
  snowDays: number,
  inRange: number,
): string {
  if (truth === "model_analysis") return "Not scored: there is no snowfall measurement here.";
  if (checkedDays < MIN_CHECKED_DAYS) {
    return ungradedDays > 0
      ? "Not enough days with measured snow to score yet."
      : "Not enough checked forecasts yet.";
  }
  if (snowDays === 0) return `No snow days in the last ${checkedDays} checked days.`;
  return `${inRange} of ${snowDays} snow ${snowDays === 1 ? "day" : "days"} landed in the forecast range.`;
}

/** Puts recent forecasts for a resort beside the snow measured, one per local day. */
export function buildTrackRecord(
  resort: Resort,
  rows: readonly TrackRecordRow[],
): TrackRecordResponse {
  const byDate = pickDailyForecasts(rows, resort.timezone);
  const truth: TrackRecordTruth = hasSnotelStation(resort) ? "station" : "model_analysis";
  const readings: Array<{ endMs: number; sweMm: number }> = [];
  for (const row of rows) {
    const endMs = Date.parse(row.targetWindowEnd ?? "");
    if (row.observedSweMm != null && Number.isFinite(endMs)) {
      readings.push({ endMs, sweMm: row.observedSweMm });
    }
  }

  const checked = [...byDate]
    .filter(
      ([, { row }]) =>
        row.observedCm !== null &&
        // Days scored before a resort had a station are not station measurements
        !(truth === "station" && row.observedSweMm === null),
    )
    .sort((a, b) => (b[0] > a[0] ? 1 : -1))
    .slice(0, TRACK_RECORD_MAX_DAYS);

  const days: TrackRecordDay[] = [];
  const ungradedDays: TrackRecordUngradedDay[] = [];
  for (const [date, { row }] of checked) {
    const { issuedAt, p10Cm, p50Cm, p90Cm } = row;
    const forecast = { date, issuedAt, p10Cm, p50Cm, p90Cm };
    const readingCm = row.observedCm!;
    if (truth === "model_analysis") {
      ungradedDays.push({
        ...forecast,
        reason: "model_estimate_only",
        modelEstimateCm: readingCm,
      });
      continue;
    }
    const observedCm = estimateNewSnowCm(
      readingCm,
      waterGainMm(row, readings),
      row.maxModelCm ?? Number.NaN,
    );
    if (!(observedCm > 0)) {
      ungradedDays.push({ ...forecast, reason: "station_no_new_snow", modelEstimateCm: null });
      continue;
    }
    days.push({
      ...forecast,
      observedCm,
      observedSource: observedCm > readingCm ? "station_water" : "station_depth",
      isInRange: observedCm >= p10Cm && observedCm <= p90Cm,
      isSnowDay: Math.max(p50Cm, observedCm) >= SNOW_DAY_CM,
    });
  }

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
    headline: writeHeadline(truth, days.length, ungradedDays.length, snowDayCount, inRange),
    score:
      days.length >= MIN_CHECKED_DAYS && snowDayCount > 0
        ? { snowDays: snowDayCount, inRange }
        : null,
    days,
    ungradedDays,
  };
}
