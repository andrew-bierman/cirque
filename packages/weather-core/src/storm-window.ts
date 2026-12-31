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

/**
 * SLR implied by an hour's snowfall and liquid precipitation: snowfall depth
 * divided by liquid depth (`precipMm * 0.1` cm). Returns 0 when there is no
 * usable liquid precipitation (or no snowfall), so callers can fall back to
 * the hour's precomputed `slr`.
 */
export function deriveSlr(snowfallCm: number, precipMm: number): number {
  const snow = finiteOr(snowfallCm, 0);
  const precip = finiteOr(precipMm, 0);
  if (snow <= 0 || precip <= 0) return 0;
  return roundTo(snow / (precip * 0.1), 1);
}

/**
 * The SLR to summarize for an hour: the value implied by its snowfall and
 * liquid precipitation when both are present, otherwise the hour's
 * precomputed `slr` (0 when non-finite).
 */
export function effectiveSlr(point: HourlyPoint): number {
  const derived = deriveSlr(point.snowfallCm, point.precipMm);
  return derived > 0 ? derived : finiteOr(point.slr, 0);
}

/**
 * Score one hour's snow quality 0–10: light (high-SLR) snow in cold, calm air
 * scores highest; wind above 35 kph and rain-only hours (precipitation but
 * no snowfall) take points away. Non-finite inputs count as 0.
 */
export function scoreSnowQuality(point: HourlyPoint): number {
  const slr = finiteOr(point.slr, 0);
  const tempC = finiteOr(point.tempC, 0);
  const windKph = Math.max(0, finiteOr(point.windKph, 0));
  const snowfallCm = Math.max(0, finiteOr(point.snowfallCm, 0));
  const precipMm = Math.max(0, finiteOr(point.precipMm, 0));
  const slrPoints = Math.min(Math.max((slr - 5) / 10, 0), 1) * 5;
  const coldPoints = Math.min(Math.max(-tempC / 10, 0), 1) * 2;
  const windPenalty = Math.min(Math.max(windKph - 35, 0) * 0.05, 1.5);
  const rainPenalty = precipMm > 0 && snowfallCm < 0.3 ? 2 : 0;
  return roundTo(
    Math.min(
      10,
      Math.max(0, slrPoints + coldPoints - windPenalty - rainPenalty),
    ),
    1,
  );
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
    slrSum += effectiveSlr(point);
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

interface StormWindowCandidate {
  window: StormWindow;
  /** Unrounded total snowfall, for picking the deepest window. */
  totalSnowCm: number;
}

function findStormWindowCandidates(
  hourly: readonly HourlyPoint[],
  options: StormWindowOptions,
): StormWindowCandidate[] {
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

  const candidates: StormWindowCandidate[] = [];
  let run: HourlyPoint[] = [];
  const flush = () => {
    if (run.length >= minDuration) {
      // Compare the unrounded total: a run totalling 4.96 cm must not pass a
      // 5 cm threshold just because it rounds to 5.0.
      const total = run.reduce(
        (sum, point) => sum + Math.max(0, finiteOr(point.snowfallCm, 0)),
        0,
      );
      if (total >= minTotal)
        candidates.push({ window: summarizeWindow(run), totalSnowCm: total });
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
  return candidates;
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
  return findStormWindowCandidates(hourly, options).map(
    (candidate) => candidate.window,
  );
}

/** The deepest storm window (most total snow, earliest on a tie), or `null`. */
export function bestStormWindow(
  hourly: readonly HourlyPoint[],
  options: StormWindowOptions = {},
): StormWindow | null {
  let best: StormWindowCandidate | null = null;
  for (const candidate of findStormWindowCandidates(hourly, options)) {
    // Compare unrounded totals so 10.04 cm beats 10.02 cm even though both
    // round to 10.0; strict `>` keeps the earliest window on an exact tie.
    if (best === null || candidate.totalSnowCm > best.totalSnowCm)
      best = candidate;
  }
  return best?.window ?? null;
}
