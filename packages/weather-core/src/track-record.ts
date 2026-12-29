import {
  type Resort,
  type TrackRecordDay,
  type TrackRecordResponse,
  TrackRecordResponseSchema,
  type TrackRecordTruth,
} from "@cirque/contracts";
import { hasSnotelStation } from "./snotel";

/** Forecasts archived before this include invented ones and station times that were hours off. */
export const TRACK_RECORD_START = "2026-12-26T06:00:00.000Z";
export const TRACK_RECORD_MAX_DAYS = 14;
const MIN_CHECKED_DAYS = 5;
const SNOW_DAY_CM = 2.5;
const ISSUE_HOUR = 6;
const MAX_HOURS_FROM_ISSUE_HOUR = 3;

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
}

function createLocalClock(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (iso: string) => {
    const parts = Object.fromEntries(
      format.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]),
    );
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      hour: Number(parts.hour) + Number(parts.minute) / 60,
    };
  };
}

/** The forecast made nearest 6 AM on each local day, whether or not it has been checked yet. */
function pickDailyForecasts(rows: readonly TrackRecordRow[], timezone: string) {
  const readLocalClock = createLocalClock(timezone);
  const byDate = new Map<string, { row: TrackRecordRow; distance: number }>();
  for (const row of rows) {
    if (!(Date.parse(row.issuedAt) >= Date.parse(TRACK_RECORD_START))) continue;
    const { date, hour } = readLocalClock(row.issuedAt);
    const distance = Math.abs(hour - ISSUE_HOUR);
    if (distance > MAX_HOURS_FROM_ISSUE_HOUR) continue;
    const chosen = byDate.get(date);
    if (!chosen || distance < chosen.distance) byDate.set(date, { row, distance });
  }
  return [...byDate].map(([date, { row }]) => ({ date, row }));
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
  const days: TrackRecordDay[] = pickDailyForecasts(rows, resort.timezone)
    .flatMap(({ date, row: { observedCm, ...forecast } }) =>
      observedCm === null
        ? []
        : [
            {
              date,
              ...forecast,
              observedCm,
              isInRange: observedCm >= forecast.p10Cm && observedCm <= forecast.p90Cm,
              isSnowDay: Math.max(forecast.p50Cm, observedCm) >= SNOW_DAY_CM,
            },
          ],
    )
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, TRACK_RECORD_MAX_DAYS);

  const snowDays = days.filter(({ isSnowDay }) => isSnowDay);
  const inRange = snowDays.filter(({ isInRange }) => isInRange).length;
  const truth: TrackRecordTruth = hasSnotelStation(resort) ? "station" : "model_analysis";
  return TrackRecordResponseSchema.parse({
    resortSlug: resort.slug,
    resortName: resort.name,
    timezone: resort.timezone,
    truth,
    truthNote: TRUTH_NOTES[truth],
    headline: writeHeadline(days.length, snowDays.length, inRange),
    score:
      days.length >= MIN_CHECKED_DAYS && snowDays.length > 0
        ? { snowDays: snowDays.length, inRange }
        : null,
    days,
  });
}
