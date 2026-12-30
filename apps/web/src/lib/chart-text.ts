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
import type { TrackRecordResponse, TrackRecordTruth } from "@cirque/contracts";
import { isCalendarDate } from "@cirque/contracts";

/** What a chart shows, in words and as a table. */
export interface ChartText {
  summary: string;
  columns: string[];
  /**
   * The table behind the chart. It is built the first time a reader asks for it, so a
   * chart nobody opens never pays for formatting its rows.
   */
  readonly rows: string[][];
}

const HORIZON_NAMES: Record<ForecastHorizon, string> = {
  "24h": "24 hours",
  "48h": "48 hours",
  "72h": "72 hours",
  "7d": "7 days",
};

const NO_DATA = "No forecast hours to show.";

/** Screen readers read `5"` as "5 quote", so sentences spell the unit. */
const withUnit = (value: number, unit: string) => `${value.toLocaleString("en-US")} ${unit}`;

const spellInches = (text: string) => text.replace(/"/g, " in");

function findPeak<T>(items: T[], getValue: (item: T) => number): T | undefined {
  return items.reduce<T | undefined>(
    (peak, item) => (peak === undefined || getValue(item) > getValue(peak) ? item : peak),
    undefined,
  );
}

const minMax = (values: number[]) => [Math.min(...values), Math.max(...values)] as const;

/**
 * Builds the table rows only when they are first read. A chart can have a hundred and
 * sixty-eight rows of formatted numbers, and most of them are never opened.
 */
function chartText(
  summary: string,
  columns: string[],
  buildRows: () => string[][],
): ChartText {
  let cached: string[][] | undefined;
  return {
    summary,
    columns,
    get rows() {
      cached ??= buildRows();
      return cached;
    },
  };
}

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
  const buildRows = () =>
    points.map((point) => [
      point.label,
      ...[point.p50, point.p10, point.p90, point.cumulative, point.snowLine].map((value) =>
        value.toLocaleString("en-US"),
      ),
    ]);
  const peak = findPeak(points, ({ p50 }) => p50);
  if (!peak) return chartText(NO_DATA, columns, buildRows);

  const total = points[points.length - 1]!.cumulative;
  const span = isDaily ? `${points.length} days` : HORIZON_NAMES[window];
  const range = totalRange
    ? `, likely ${totalRange.low.toLocaleString("en-US")} to ${withUnit(totalRange.high, units.snow)}`
    : "";
  const [lowLine, highLine] = minMax(points.map(({ snowLine }) => snowLine));
  return chartText(
    [
      `Snowfall over the next ${span}: ${withUnit(total, units.snow)} expected${range}.`,
      peak.p50 > 0
        ? `Most in one ${isDaily ? "day" : "hour"}: ${withUnit(peak.p50, units.snow)} (${peak.p10} to ${peak.p90}), ${peak.label}.`
        : `No single ${isDaily ? "day" : "hour"} brings measurable snow.`,
      `Snow line ${lowLine.toLocaleString("en-US")} to ${withUnit(highLine, units.elevation)}.`,
    ].join(" "),
    columns,
    buildRows,
  );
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
  const buildRows = () =>
    points.map((point) =>
      isTemp
        ? [
            point.label,
            formatTemp(point.rawTempC, unit),
            formatTemp(point.rawApparentTempC, unit),
            formatElevation(point.freezingLevelM, unit),
          ]
        : [
            point.label,
            formatWind(point.rawWindKph, unit),
            formatWind(point.rawWindGustKph, unit),
            formatElevation(point.snowLineM, unit),
          ],
    );
  if (points.length === 0) return chartText(NO_DATA, columns, buildRows);

  const span = `next ${points.length} hours`;
  if (isTemp) {
    const coldest = findPeak(points, ({ rawTempC }) => -rawTempC)!;
    const [low, high] = minMax(points.map(({ rawTempC }) => rawTempC));
    const chill = Math.min(...points.map(({ rawApparentTempC }) => rawApparentTempC));
    return chartText(
      `Air temperature over the ${span}: ${formatTemp(low, unit)} to ${formatTemp(high, unit)}, coldest ${coldest.label}. Lowest wind chill ${formatTemp(chill, unit)}.`,
      columns,
      buildRows,
    );
  }
  const strongest = findPeak(points, ({ rawWindGustKph }) => rawWindGustKph)!;
  const [low, high] = minMax(points.map(({ rawWindKph }) => rawWindKph));
  return chartText(
    `Sustained wind over the ${span}: ${formatWind(low, unit)} to ${formatWind(high, unit)}. Strongest ridge gust ${formatWind(strongest.rawWindGustKph, unit)}, ${strongest.label}.`,
    columns,
    buildRows,
  );
}

export interface BandPoint {
  bandLabel: string;
  elevationLabel: string;
  raw24hCm: number;
  raw48hCm: number;
  raw7dCm: number;
}

export function describeBands(points: BandPoint[], unit: UnitSystem): ChartText {
  const snow = (cm: number) => formatSnow(cm, unit);
  return chartText(
    `Expected snow by elevation. ${points
      .map(
        (point) =>
          `${point.bandLabel}: 24 hours ${spellInches(snow(point.raw24hCm))}, 48 hours ${spellInches(snow(point.raw48hCm))}, 7 days ${spellInches(snow(point.raw7dCm))}.`,
      )
      .join(" ")}`,
    ["Elevation", "24 h", "48 h", "7 days"],
    () =>
      points.map((point) => [
        `${point.bandLabel} (${point.elevationLabel})`,
        snow(point.raw24hCm),
        snow(point.raw48hCm),
        snow(point.raw7dCm),
      ]),
  );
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
  const buildRows = () =>
    points.map((point) => [
      point.label,
      formatSwe(point.rawPrecipMm, unit),
      point.slr === null ? UNKNOWN_VALUE : `${point.slr}:1`,
      formatSnow(point.rawSnowCm, unit, { decimals: 1 }),
    ]);
  const wettest = findPeak(points, ({ rawPrecipMm }) => rawPrecipMm);
  if (!wettest) return chartText(NO_DATA, columns, buildRows);

  const total = points.reduce((sum, { rawPrecipMm }) => sum + rawPrecipMm, 0);
  const ratios = points.flatMap(({ slr }) => (slr === null ? [] : [slr]));
  const [low, high] = minMax(ratios);
  const water = `Water over the next ${points.length} hours: ${spellInches(formatSwe(total, unit))}`;
  return chartText(
    [
      wettest.rawPrecipMm > 0
        ? `${water}, most ${wettest.label} (${spellInches(formatSwe(wettest.rawPrecipMm, unit))}).`
        : `${water}.`,
      ratios.length > 0 ? `Snow-to-liquid ratio ${low}:1 to ${high}:1.` : "No snow to measure a ratio for.",
    ].join(" "),
    columns,
    buildRows,
  );
}

export interface ModelPoint {
  displayName: string;
  raw24hCm: number;
  raw48hCm: number;
}

export function describeModels(points: ModelPoint[], unit: UnitSystem): ChartText {
  const snow = (cm: number) => formatSnow(cm, unit);
  const columns = ["Model", "24 h", "48 h"];
  const buildRows = () =>
    points.map((point) => [
      point.displayName,
      snow(point.raw24hCm),
      snow(point.raw48hCm),
    ]);
  if (points.length === 0) return chartText("No model results to show.", columns, buildRows);

  const describeSpread = (name: string, getValue: (point: ModelPoint) => number) => {
    const lowest = findPeak(points, (point) => -getValue(point))!;
    const highest = findPeak(points, getValue)!;
    return `${name}: ${spellInches(snow(getValue(lowest)))} (${lowest.displayName}) to ${spellInches(snow(getValue(highest)))} (${highest.displayName}).`;
  };
  return chartText(
    `Snowfall from ${points.length} models. ${describeSpread("24 hours", ({ raw24hCm }) => raw24hCm)} ${describeSpread("48 hours", ({ raw48hCm }) => raw48hCm)}`,
    columns,
    buildRows,
  );
}

/** What to call the amount a forecast is compared with. An estimate is never called measured. */
export const OBSERVED_LABELS: Record<TrackRecordTruth, string> = {
  station: "Measured",
  model_analysis: "Estimated",
};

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
  return TRACK_RECORD_DAY.format(new Date(`${date}T00:00:00Z`));
};

export function describeTrackRecord(record: TrackRecordResponse, unit: UnitSystem): ChartText {
  const { days, headline, truth } = record;
  const snow = (cm: number) => formatSnow(cm, unit);
  const observedLabel = OBSERVED_LABELS[truth];
  const columns = ["Day", "Low", "Expected", "High", observedLabel, "In range"];
  const buildRows = () =>
    days.map((day) => [
      formatTrackRecordDay(day.date),
      snow(day.p10Cm),
      snow(day.p50Cm),
      snow(day.p90Cm),
      snow(day.observedCm),
      day.isInRange ? "Yes" : "No",
    ]);
  const snowiest = findPeak(days, ({ observedCm }) => observedCm);
  if (!snowiest) return chartText(headline, columns, buildRows);
  return chartText(
    `${headline} ${days.length} checked ${days.length === 1 ? "day" : "days"}. Snowiest: ${formatTrackRecordDay(snowiest.date)}, ${observedLabel.toLowerCase()} ${spellInches(snow(snowiest.observedCm))}, forecast ${spellInches(snow(snowiest.p10Cm))} to ${spellInches(snow(snowiest.p90Cm))}.`,
    columns,
    buildRows,
  );
}
