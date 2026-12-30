import type { HourlyPoint } from "@cirque/contracts";
import {
  FORECAST_HORIZONS,
  type ForecastHorizon,
  getHorizonHours,
  getLocalDateKey,
} from "./hourly";
import type { StormWave } from "./storm-intelligence";

export interface HourlySliceMetrics {
  cumulativeSnowCm: number[];
  dayTags: Array<string | undefined>;
  maxSnow: number;
  totalSliceSnowCm: number;
  indexByTime: Map<string, number>;
}

/**
 * Computes cumulative snow, day-boundary badges, peak snowfall normalization, and O(1)
 * timestamp lookup for a visible hourly slice in a single pass.
 */
export function buildHourlySliceMetrics(
  slice: readonly HourlyPoint[],
  timezone: string,
  dayLabelByDate: ReadonlyMap<string, string>,
): HourlySliceMetrics {
  const len = slice.length;
  const cumulativeSnowCm = new Array<number>(len);
  const dayTags = new Array<string | undefined>(len);
  const indexByTime = new Map<string, number>();
  let running = 0;
  let maxSnow = 0.5;
  let prevDateKey = "";

  for (let i = 0; i < len; i++) {
    const point = slice[i]!;
    running += point.snowfallCm;
    cumulativeSnowCm[i] = running;
    if (point.snowfallCm > maxSnow) {
      maxSnow = point.snowfallCm;
    }
    indexByTime.set(point.time, i);

    const dateKey = getLocalDateKey(point.time, timezone);
    if (i > 0 && dateKey !== prevDateKey) {
      dayTags[i] = dayLabelByDate.get(dateKey);
    }
    prevDateKey = dateKey;
  }

  return {
    cumulativeSnowCm,
    dayTags,
    maxSnow,
    totalSliceSnowCm: running,
    indexByTime,
  };
}

/** Builds an O(1) map from hourly ISO timestamp to its global index in the full hourly array. */
export function buildHourlyGlobalIndex(hourly: readonly HourlyPoint[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < hourly.length; i++) {
    const pt = hourly[i];
    if (pt) {
      map.set(pt.time, i);
    }
  }
  return map;
}

/** Resolves which storm wave covers `inspectedTime` using an O(1) global index lookup. */
export function findActiveWaveIdByIndex(
  globalIndexByTime: ReadonlyMap<string, number>,
  inspectedTime: string | undefined,
  stormWaves: readonly StormWave[],
): string | null {
  if (!inspectedTime || stormWaves.length === 0) {
    return null;
  }
  const globalIdx = globalIndexByTime.get(inspectedTime);
  if (globalIdx === undefined) {
    return null;
  }
  for (let i = 0; i < stormWaves.length; i++) {
    const wave = stormWaves[i]!;
    if (globalIdx >= wave.startIndex && globalIdx <= wave.endIndex) {
      return wave.id;
    }
  }
  return null;
}

export interface HighlightJumpResolution {
  nextHorizon: ForecastHorizon;
  clearSelectedDate: boolean;
  needsViewChange: boolean;
  found: boolean;
}

/**
 * Resolves the minimal horizon / day-filter change needed to bring a highlighted hour
 * (e.g. peak snow or peak gust) into view inside `HourlyStrip`.
 */
export function resolveHighlightJumpTarget(
  globalIndexByTime: ReadonlyMap<string, number>,
  targetTime: string,
  currentHorizon: ForecastHorizon,
  selectedDate: string | null,
  currentSliceIndexByTime: ReadonlyMap<string, number>,
): HighlightJumpResolution {
  if (currentSliceIndexByTime.has(targetTime)) {
    return {
      nextHorizon: currentHorizon,
      clearSelectedDate: false,
      needsViewChange: false,
      found: true,
    };
  }

  const fullIdx = globalIndexByTime.get(targetTime);
  if (fullIdx === undefined) {
    return {
      nextHorizon: currentHorizon,
      clearSelectedDate: false,
      needsViewChange: false,
      found: false,
    };
  }

  const currentHours = getHorizonHours(currentHorizon);
  let nextHorizon = currentHorizon;
  if (fullIdx >= currentHours) {
    const matching = FORECAST_HORIZONS.find((opt) => fullIdx < opt.hours);
    nextHorizon = matching ? matching.value : "7d";
  }

  return {
    nextHorizon,
    clearSelectedDate: selectedDate !== null,
    needsViewChange: selectedDate !== null || nextHorizon !== currentHorizon,
    found: true,
  };
}
