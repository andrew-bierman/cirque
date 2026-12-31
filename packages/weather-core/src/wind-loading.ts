import type {
  HourlyPoint,
  TripScore,
  WindLoadingIndicator,
  WindLoadingRisk,
} from "@cirque/contracts";
import { finiteOr, roundTo } from "./physics";
import {
  bestStormWindow,
  effectiveSlr,
  scoreSnowQuality,
} from "./storm-window";

export interface WindLoadingOptions {
  /** Sustained wind (kph) at/above which falling snow counts as loading. Default 35. */
  windThresholdKph?: number;
  /** Shortest loading run (hours) that counts. Default 2. */
  minDurationHours?: number;
  /** Snowfall (cm) an hour needs to count as snowing. Default 0.3. */
  minSnowfallCmPerHour?: number;
}

const DEFAULT_WIND_THRESHOLD_KPH = 35;
const DEFAULT_MIN_DURATION_HOURS = 2;
const DEFAULT_MIN_SNOWFALL_CM_PER_HOUR = 0.3;

function riskFor(
  durationHours: number,
  loadingSnowCm: number,
  peakWindGustKph: number,
): WindLoadingRisk {
  if (durationHours >= 4 && loadingSnowCm >= 10 && peakWindGustKph >= 70)
    return "high";
  if (durationHours >= 2 && loadingSnowCm >= 5) return "moderate";
  return "low";
}

/**
 * Detect wind-loading periods: maximal runs of hours snowing at/above
 * `minSnowfallCmPerHour` with sustained wind at/above `windThresholdKph`.
 * A single calm or dry hour ends a run. Non-finite wind/snowfall counts as
 * calm/dry. Risk is a heuristic from run length, loaded snow, and peak gust.
 */
export function assessWindLoading(
  hourly: readonly HourlyPoint[],
  options: WindLoadingOptions = {},
): WindLoadingIndicator[] {
  const windThreshold = Math.max(
    0,
    finiteOr(options.windThresholdKph, DEFAULT_WIND_THRESHOLD_KPH),
  );
  const minDuration = Math.max(
    1,
    Math.floor(finiteOr(options.minDurationHours, DEFAULT_MIN_DURATION_HOURS)),
  );
  const minSnowfall = Math.max(
    0,
    finiteOr(options.minSnowfallCmPerHour, DEFAULT_MIN_SNOWFALL_CM_PER_HOUR),
  );

  const indicators: WindLoadingIndicator[] = [];
  let run: HourlyPoint[] = [];
  const flush = () => {
    if (run.length >= minDuration) {
      let loadingSnowCm = 0;
      let peakWindKph = 0;
      let peakWindGustKph = 0;
      let slrSum = 0;
      for (const point of run) {
        loadingSnowCm += Math.max(0, finiteOr(point.snowfallCm, 0));
        peakWindKph = Math.max(peakWindKph, finiteOr(point.windKph, 0));
        peakWindGustKph = Math.max(
          peakWindGustKph,
          finiteOr(point.windGustKph, 0),
        );
        slrSum += effectiveSlr(point);
      }
      indicators.push({
        startTime: run[0]!.time,
        endTime: run[run.length - 1]!.time,
        durationHours: run.length,
        loadingSnowCm: roundTo(loadingSnowCm, 1),
        peakWindKph: roundTo(peakWindKph, 1),
        peakWindGustKph: roundTo(peakWindGustKph, 1),
        meanSlr: roundTo(slrSum / run.length, 1),
        risk: riskFor(run.length, loadingSnowCm, peakWindGustKph),
      });
    }
    run = [];
  };
  for (const point of hourly) {
    const loading =
      Math.max(0, finiteOr(point.snowfallCm, 0)) >= minSnowfall &&
      finiteOr(point.windKph, 0) >= windThreshold;
    if (loading) run.push(point);
    else flush();
  }
  flush();
  return indicators;
}

const RISK_RANK: Record<WindLoadingRisk, number> = {
  low: 0,
  moderate: 1,
  high: 2,
};

const AVALANCHE_PENALTY: Record<WindLoadingRisk, number> = {
  low: 0,
  moderate: 0.7,
  high: 1.5,
};

function overlapsWindow(
  indicator: WindLoadingIndicator,
  windowStart: string,
  windowEnd: string,
): boolean {
  const start = Date.parse(indicator.startTime);
  const end = Date.parse(indicator.endTime);
  const winStart = Date.parse(windowStart);
  const winEnd = Date.parse(windowEnd);
  if (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    Number.isFinite(winStart) &&
    Number.isFinite(winEnd)
  ) {
    return start <= winEnd && end >= winStart;
  }
  return indicator.startTime <= windowEnd && indicator.endTime >= windowStart;
}

/**
 * Score a trip over an hourly series (0–10) from its deepest storm window:
 * snowfall depth (up to 6 points), light SLR (up to 2.3), minus a peak-gust
 * penalty (above 40 kph) and a wind-loading/avalanche-risk penalty. The
 * avalanche risk is the worst loading indicator overlapping the window
 * itself, not the whole series. No storm window scores 0. The same inputs
 * always give the same score.
 */
export function scoreTrip(hourly: readonly HourlyPoint[]): TripScore {
  const window = bestStormWindow(hourly);
  if (window === null) {
    return {
      score: 0,
      windowStartTime: null,
      windowEndTime: null,
      isMultiDay: false,
      totalSnowCm: 0,
      meanSlr: 0,
      snowQualityScore: 0,
      peakWindGustKph: 0,
      avalancheRisk: "low",
    };
  }
  const indicators = assessWindLoading(hourly);
  let avalancheRisk: WindLoadingRisk = "low";
  for (const indicator of indicators) {
    if (
      overlapsWindow(indicator, window.startTime, window.endTime) &&
      RISK_RANK[indicator.risk] > RISK_RANK[avalancheRisk]
    ) {
      avalancheRisk = indicator.risk;
    }
  }
  const windowHours = hourly.filter(
    (point) => point.time >= window.startTime && point.time <= window.endTime,
  );
  const snowQualityScore =
    windowHours.length > 0
      ? roundTo(
          windowHours.reduce((sum, point) => sum + scoreSnowQuality(point), 0) /
            windowHours.length,
          1,
        )
      : 0;
  const snowfallPoints = Math.min(window.totalSnowCm / 25, 1) * 6;
  const slrPoints = Math.min(Math.max(window.meanSlr - 7, 0) / 8.5, 1) * 2.3;
  const gustPenalty =
    window.peakWindGustKph > 40
      ? Math.min((window.peakWindGustKph - 40) * 0.06, 2.2)
      : 0;
  const score = roundTo(
    Math.max(
      0,
      Math.min(
        10,
        snowfallPoints +
          slrPoints -
          gustPenalty -
          AVALANCHE_PENALTY[avalancheRisk],
      ),
    ),
    1,
  );
  return {
    score,
    windowStartTime: window.startTime,
    windowEndTime: window.endTime,
    isMultiDay: window.isMultiDay,
    totalSnowCm: window.totalSnowCm,
    meanSlr: window.meanSlr,
    snowQualityScore,
    peakWindGustKph: window.peakWindGustKph,
    avalancheRisk,
  };
}
