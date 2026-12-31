import type { HourlyPoint, StormWindow } from "@cirque/contracts";
import { finiteOr, roundTo } from "./physics";

export interface StormWindowOptions {
  /** Snowfall (cm) an hour needs to count as snowing. Default 0.3. */
  minSnowfallCmPerHour?: number;
  /** Shortest run of snowing hours that counts as a storm. Default 3. */
  minDurationHours?: number;
  /** Total snowfall (cm) a window needs to count as a storm. Default 5. */
  minTotalSnowCm?: number;
}

const DEFAULT_MIN_SNOWFALL_CM_PER_HOUR = 0.3;
const DEFAULT_MIN_DURATION_HOURS = 3;
const DEFAULT_MIN_TOTAL_SNOW_CM = 5;

function datePart(time: string): string {
  // Hourly times are ISO-8601 (`2026-12-31T14:00`); the date is everything
  // before the `T`. Anything without a `T` counts as its own date.
  const idx = time.indexOf("T");
  return idx === -1 ? time : time.slice(0, idx);
}

function summarizeWindow(points: readonly HourlyPoint[]): StormWindow {
  let totalSnowCm = 0;
  let peakHourlySnowCm = 0;
  let slrSum = 0;
  let peakWindKph = 0;
  let peakWindGustKph = 0;
  const days = new Set<string>();
  for (const point of points) {
    const snowfallCm = Math.max(0, finiteOr(point.snowfallCm, 0));
    totalSnowCm += snowfallCm;
    if (snowfallCm > peakHourlySnowCm) peakHourlySnowCm = snowfallCm;
    slrSum += finiteOr(point.slr, 0);
    if (finiteOr(point.windKph, 0) > peakWindKph)
      peakWindKph = finiteOr(point.windKph, 0);
    if (finiteOr(point.windGustKph, 0) > peakWindGustKph)
      peakWindGustKph = finiteOr(point.windGustKph, 0);
    days.add(datePart(point.time));
  }
  return {
    startTime: points[0]!.time,
    endTime: points[points.length - 1]!.time,
    durationHours: points.length,
    dayCount: days.size,
    isMultiDay: days.size > 1,
    totalSnowCm: roundTo(totalSnowCm, 1),
    peakHourlySnowCm: roundTo(peakHourlySnowCm, 1),
    meanSlr: roundTo(points.length > 0 ? slrSum / points.length : 0, 1),
    peakWindKph: roundTo(peakWindKph, 1),
    peakWindGustKph: roundTo(peakWindGustKph, 1),
  };
}

/**
 * Detect multi-day storm windows in an hourly series: maximal runs of hours
 * snowing at or above `minSnowfallCmPerHour` that last at least
 * `minDurationHours` and accumulate at least `minTotalSnowCm`. A single dry
 * hour ends a window (no gap bridging), so windows are disjoint and in input
 * order. Non-finite snowfall counts as dry.
 */
export function findStormWindows(
  hourly: readonly HourlyPoint[],
  options: StormWindowOptions = {},
): StormWindow[] {
  const minSnowfall = Math.max(
    0,
    finiteOr(options.minSnowfallCmPerHour, DEFAULT_MIN_SNOWFALL_CM_PER_HOUR),
  );
  const minDuration = Math.max(
    1,
    Math.floor(finiteOr(options.minDurationHours, DEFAULT_MIN_DURATION_HOURS)),
  );
  const minTotal = Math.max(
    0,
    finiteOr(options.minTotalSnowCm, DEFAULT_MIN_TOTAL_SNOW_CM),
  );

  const windows: StormWindow[] = [];
  let run: HourlyPoint[] = [];
  const flush = () => {
    if (run.length >= minDuration) {
      // Compare the unrounded total: a run totalling 4.96 cm must not pass a
      // 5 cm threshold just because it rounds to 5.0.
      const total = run.reduce(
        (sum, point) => sum + Math.max(0, finiteOr(point.snowfallCm, 0)),
        0,
      );
      if (total >= minTotal) windows.push(summarizeWindow(run));
    }
    run = [];
  };
  for (const point of hourly) {
    if (Math.max(0, finiteOr(point.snowfallCm, 0)) >= minSnowfall) {
      run.push(point);
    } else {
      flush();
    }
  }
  flush();
  return windows;
}

/** The deepest storm window (most total snow, earliest on a tie), or `null`. */
export function bestStormWindow(
  hourly: readonly HourlyPoint[],
  options: StormWindowOptions = {},
): StormWindow | null {
  let best: StormWindow | null = null;
  for (const window of findStormWindows(hourly, options)) {
    if (best === null || window.totalSnowCm > best.totalSnowCm) best = window;
  }
  return best;
}
