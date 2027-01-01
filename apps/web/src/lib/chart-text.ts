import { UNKNOWN_VALUE } from "@/lib/data-source";
import type { ForecastHorizon } from "@/lib/hourly";
import {
  type UnitSystem,
  formatElevation,
  formatSnow,
  formatSwe,
  formatTemp,
  formatWind,
} from "@/lib/units";
import type { TrackRecordDay, TrackRecordResponse, TrackRecordTruth } from "@cirque/contracts";
import { isCalendarDate } from "@cirque/contracts";

/** What a chart shows, in words and as a table. */
export interface ChartText {
  summary: string;
  columns: string[];
  rows: string[][];
}

const HORIZON_NAMES: Record<ForecastHorizon, string> = {
  "24h": "24 hours",
  "48h": "48 hours",
  "72h": "72 hours",
  "7d": "7 days",
};

const NO_DATA = "No forecast hours to show.";

const EN_US_NUMBER_FORMAT = new Intl.NumberFormat("en-US");
const DOUBLE_QUOTE_RE = /"/g;
const TRACK_RECORD_DAY_CACHE_LIMIT = 512;
const trackRecordDayCache = new Map<string, string>();

const formatNumber = (value: number) => EN_US_NUMBER_FORMAT.format(value);

/** Screen readers read `5"` as "5 quote", so sentences spell the unit. */
const withUnit = (value: number, unit: string) => `${formatNumber(value)} ${unit}`;

const spellInches = (text: string) => text.replace(DOUBLE_QUOTE_RE, " in");

export interface SnowfallPoint {
  label: string;
  p10: number;
  p50: number;
  p90: number;
  cumulative: number;
  snowLine: number;
}

/** `points` are in display units, as drawn. `totalRange` is the calibrated range for the window. */
export function describeSnowfall(
  points: SnowfallPoint[],
  window: ForecastHorizon | "daily",
  units: { snow: string; elevation: string },
  totalRange?: { low: number; high: number },
): ChartText {
  const isDaily = window === "daily";
  const columns = [
    isDaily ? "Day" : "Time",
    `Expected (${units.snow})`,
    `Low (${units.snow})`,
    `High (${units.snow})`,
    `Running total (${units.snow})`,
    `Snow line (${units.elevation})`,
  ];
  const count = points.length;
  if (count === 0) return { summary: NO_DATA, columns, rows: [] };

  const rows: string[][] = new Array(count);
  let peak = points[0]!;
  let lowLine = peak.snowLine;
  let highLine = peak.snowLine;
  for (let i = 0; i < count; i += 1) {
    const point = points[i]!;
    rows[i] = [
      point.label,
      formatNumber(point.p50),
      formatNumber(point.p10),
      formatNumber(point.p90),
      formatNumber(point.cumulative),
      formatNumber(point.snowLine),
    ];
    if (point.p50 > peak.p50) peak = point;
    if (point.snowLine < lowLine) lowLine = point.snowLine;
    if (point.snowLine > highLine) highLine = point.snowLine;
  }

  const total = points[count - 1]!.cumulative;
  const span = isDaily ? `${count} days` : HORIZON_NAMES[window];
  const range = totalRange
    ? `, likely ${formatNumber(totalRange.low)} to ${withUnit(totalRange.high, units.snow)}`
    : "";
  const peakSentence =
    peak.p50 > 0
      ? `Most in one ${isDaily ? "day" : "hour"}: ${withUnit(peak.p50, units.snow)} (${peak.p10} to ${peak.p90}), ${peak.label}.`
      : `No single ${isDaily ? "day" : "hour"} brings measurable snow.`;
  return {
    summary: `Snowfall over the next ${span}: ${withUnit(total, units.snow)} expected${range}. ${peakSentence} Snow line ${formatNumber(lowLine)} to ${withUnit(highLine, units.elevation)}.`,
    columns,
    rows,
  };
}

export interface AtmosphericPoint {
  label: string;
  rawTempC: number;
  rawApparentTempC: number;
  rawWindKph: number;
  rawWindGustKph: number;
  freezingLevelM: number;
  snowLineM: number;
}

export function describeAtmosphere(
  points: AtmosphericPoint[],
  mode: "temp" | "wind",
  unit: UnitSystem,
): ChartText {
  const isTemp = mode === "temp";
  const columns = isTemp
    ? ["Time", "Air temperature", "Wind chill", "Freezing level"]
    : ["Time", "Sustained wind", "Ridge gust", "Snow line"];
  const count = points.length;
  if (count === 0) return { summary: NO_DATA, columns, rows: [] };

  const rows: string[][] = new Array(count);
  const span = `next ${count} hours`;
  if (isTemp) {
    let coldest = points[0]!;
    let high = coldest.rawTempC;
    let chill = coldest.rawApparentTempC;
    for (let i = 0; i < count; i += 1) {
      const point = points[i]!;
      rows[i] = [
        point.label,
        formatTemp(point.rawTempC, unit),
        formatTemp(point.rawApparentTempC, unit),
        formatElevation(point.freezingLevelM, unit),
      ];
      if (point.rawTempC < coldest.rawTempC) coldest = point;
      if (point.rawTempC > high) high = point.rawTempC;
      if (point.rawApparentTempC < chill) chill = point.rawApparentTempC;
    }
    return {
      summary: `Air temperature over the ${span}: ${formatTemp(coldest.rawTempC, unit)} to ${formatTemp(high, unit)}, coldest ${coldest.label}. Lowest wind chill ${formatTemp(chill, unit)}.`,
      columns,
      rows,
    };
  }

  let strongest = points[0]!;
  let low = strongest.rawWindKph;
  let high = strongest.rawWindKph;
  for (let i = 0; i < count; i += 1) {
    const point = points[i]!;
    rows[i] = [
      point.label,
      formatWind(point.rawWindKph, unit),
      formatWind(point.rawWindGustKph, unit),
      formatElevation(point.snowLineM, unit),
    ];
    if (point.rawWindGustKph > strongest.rawWindGustKph) strongest = point;
    if (point.rawWindKph < low) low = point.rawWindKph;
    if (point.rawWindKph > high) high = point.rawWindKph;
  }
  return {
    summary: `Sustained wind over the ${span}: ${formatWind(low, unit)} to ${formatWind(high, unit)}. Strongest ridge gust ${formatWind(strongest.rawWindGustKph, unit)}, ${strongest.label}.`,
    columns,
    rows,
  };
}

export interface BandPoint {
  bandLabel: string;
  elevationLabel: string;
  raw24hCm: number;
  raw48hCm: number;
  raw7dCm: number;
}

export function describeBands(points: BandPoint[], unit: UnitSystem): ChartText {
  const count = points.length;
  const summaryParts: string[] = new Array(count);
  const rows: string[][] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const point = points[i]!;
    const s24 = formatSnow(point.raw24hCm, unit);
    const s48 = formatSnow(point.raw48hCm, unit);
    const s7d = formatSnow(point.raw7dCm, unit);
    summaryParts[i] =
      `${point.bandLabel}: 24 hours ${spellInches(s24)}, 48 hours ${spellInches(s48)}, 7 days ${spellInches(s7d)}.`;
    rows[i] = [`${point.bandLabel} (${point.elevationLabel})`, s24, s48, s7d];
  }
  return {
    summary: `Expected snow by elevation. ${summaryParts.join(" ")}`,
    columns: ["Elevation", "24 h", "48 h", "7 days"],
    rows,
  };
}

export interface DensityPoint {
  label: string;
  /** Null in hours with no snow. */
  slr: number | null;
  rawPrecipMm: number;
  rawSnowCm: number;
}

export function describeDensity(points: DensityPoint[], unit: UnitSystem): ChartText {
  const columns = ["Time", "Water", "Snow-to-liquid ratio", "Snowfall"];
  const count = points.length;
  if (count === 0) return { summary: NO_DATA, columns, rows: [] };

  const rows: string[][] = new Array(count);
  const first = points[0]!;
  const firstSwe = formatSwe(first.rawPrecipMm, unit);
  rows[0] = [
    first.label,
    firstSwe,
    first.slr === null ? UNKNOWN_VALUE : `${first.slr}:1`,
    formatSnow(first.rawSnowCm, unit, { decimals: 1 }),
  ];

  let wettest = first;
  let wettestSwe = firstSwe;
  let total = first.rawPrecipMm;
  let hasRatio = first.slr !== null;
  let lowRatio = first.slr ?? Infinity;
  let highRatio = first.slr ?? -Infinity;

  for (let i = 1; i < count; i += 1) {
    const point = points[i]!;
    const sweFormatted = formatSwe(point.rawPrecipMm, unit);
    rows[i] = [
      point.label,
      sweFormatted,
      point.slr === null ? UNKNOWN_VALUE : `${point.slr}:1`,
      formatSnow(point.rawSnowCm, unit, { decimals: 1 }),
    ];
    total += point.rawPrecipMm;
    if (point.rawPrecipMm > wettest.rawPrecipMm) {
      wettest = point;
      wettestSwe = sweFormatted;
    }
    if (point.slr !== null) {
      hasRatio = true;
      if (point.slr < lowRatio) lowRatio = point.slr;
      if (point.slr > highRatio) highRatio = point.slr;
    }
  }

  const water = `Water over the next ${count} hours: ${spellInches(formatSwe(total, unit))}`;
  const waterSentence =
    wettest.rawPrecipMm > 0
      ? `${water}, most ${wettest.label} (${spellInches(wettestSwe)}).`
      : `${water}.`;
  const ratioSentence = hasRatio
    ? `Snow-to-liquid ratio ${lowRatio}:1 to ${highRatio}:1.`
    : "No snow to measure a ratio for.";
  return {
    summary: `${waterSentence} ${ratioSentence}`,
    columns,
    rows,
  };
}

export interface ModelPoint {
  displayName: string;
  raw24hCm: number;
  raw48hCm: number;
}

export function describeModels(points: ModelPoint[], unit: UnitSystem): ChartText {
  const columns = ["Model", "24 h", "48 h"];
  const count = points.length;
  if (count === 0) return { summary: "No model results to show.", columns, rows: [] };

  const rows: string[][] = new Array(count);
  const first = points[0]!;
  const first24 = formatSnow(first.raw24hCm, unit);
  const first48 = formatSnow(first.raw48hCm, unit);
  rows[0] = [first.displayName, first24, first48];

  let low24 = first;
  let high24 = first;
  let low48 = first;
  let high48 = first;
  let low24Str = first24;
  let high24Str = first24;
  let low48Str = first48;
  let high48Str = first48;

  for (let i = 1; i < count; i += 1) {
    const point = points[i]!;
    const s24 = formatSnow(point.raw24hCm, unit);
    const s48 = formatSnow(point.raw48hCm, unit);
    rows[i] = [point.displayName, s24, s48];
    if (point.raw24hCm < low24.raw24hCm) {
      low24 = point;
      low24Str = s24;
    }
    if (point.raw24hCm > high24.raw24hCm) {
      high24 = point;
      high24Str = s24;
    }
    if (point.raw48hCm < low48.raw48hCm) {
      low48 = point;
      low48Str = s48;
    }
    if (point.raw48hCm > high48.raw48hCm) {
      high48 = point;
      high48Str = s48;
    }
  }

  return {
    summary: `Snowfall from ${count} models. 24 hours: ${spellInches(low24Str)} (${low24.displayName}) to ${spellInches(high24Str)} (${high24.displayName}). 48 hours: ${spellInches(low48Str)} (${low48.displayName}) to ${spellInches(high48Str)} (${high48.displayName}).`,
    columns,
    rows,
  };
}

/** What to call the amount a forecast is compared with. An estimate is never called measured. */
export const OBSERVED_LABELS: Record<TrackRecordTruth, string> = {
  station: "Measured",
  model_analysis: "Estimated",
};

export const OBSERVED_SOURCE_LABELS: Record<NonNullable<TrackRecordDay["observedSource"]>, string> = {
  station_depth: "Station depth",
  station_water: "Station water",
};

export const observedSourceLabel = (day: TrackRecordDay) =>
  day.observedSource ? OBSERVED_SOURCE_LABELS[day.observedSource] : "Station";

const TRACK_RECORD_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "Sun, Dec 27" for a `YYYY-MM-DD` day. */
export const formatTrackRecordDay = (date: string) => {
  if (!isCalendarDate(date)) {
    // A day that is not a real day is shown as it arrived rather than rolled
    // over to another month, the way the Apple and Android apps show it.
    return date;
  }
  const cached = trackRecordDayCache.get(date);
  if (cached !== undefined) {
    return cached;
  }
  const formatted = TRACK_RECORD_DAY.format(new Date(`${date}T00:00:00Z`));
  if (trackRecordDayCache.size >= TRACK_RECORD_DAY_CACHE_LIMIT) {
    const oldestKey = trackRecordDayCache.keys().next().value;
    if (oldestKey !== undefined) {
      trackRecordDayCache.delete(oldestKey);
    }
  }
  trackRecordDayCache.set(date, formatted);
  return formatted;
};

export function describeTrackRecord(record: TrackRecordResponse, unit: UnitSystem): ChartText {
  const { days, headline, truth } = record;
  const observedLabel = OBSERVED_LABELS[truth];
  const columns = ["Day", "Low", "Expected", "High", observedLabel, "Source", "In range"];
  const count = days.length;
  if (count === 0) return { summary: headline, columns, rows: [] };

  const rows: string[][] = new Array(count);
  let snowiestObserved = -Infinity;
  let snowiestRow: string[] | undefined;

  for (let i = 0; i < count; i += 1) {
    const day = days[i]!;
    const row = [
      formatTrackRecordDay(day.date),
      formatSnow(day.p10Cm, unit),
      formatSnow(day.p50Cm, unit),
      formatSnow(day.p90Cm, unit),
      formatSnow(day.observedCm, unit),
      observedSourceLabel(day),
      day.isInRange ? "Yes" : "No",
    ];
    rows[i] = row;
    if (snowiestRow === undefined || day.observedCm > snowiestObserved) {
      snowiestObserved = day.observedCm;
      snowiestRow = row;
    }
  }

  return {
    summary: `${headline} ${count} graded ${count === 1 ? "day" : "days"}. Snowiest: ${snowiestRow![0]}, ${observedLabel.toLowerCase()} ${spellInches(snowiestRow![4]!)}, forecast ${spellInches(snowiestRow![1]!)} to ${spellInches(snowiestRow![3]!)}.`,
    columns,
    rows,
  };
}
