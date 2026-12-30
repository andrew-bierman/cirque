import { describe, expect, test } from "bun:test";
import type { HourlyPoint } from "@cirque/contracts";
import { getFixtureForecast } from "../src/lib/fixtures";
import { deriveHourlyDays, sliceHourlyBySelection } from "../src/lib/hourly";
import {
  buildHourlyGlobalIndex,
  buildHourlySliceMetrics,
  findActiveWaveIdByIndex,
  resolveHighlightJumpTarget,
} from "../src/lib/hourly-strip-metrics";
import { extractStormWaves } from "../src/lib/storm-intelligence";

const BASE_POINT = getFixtureForecast("alta").bands.mid.hourly[0] as HourlyPoint;

function buildWallClockHourly(count: number, snowAt: Record<number, number> = {}): HourlyPoint[] {
  const startMs = Date.UTC(2026, 0, 15, 22, 0, 0);
  return Array.from({ length: count }, (_, idx) => {
    const iso = new Date(startMs + idx * 3_600_000).toISOString().slice(0, 16);
    return {
      ...BASE_POINT,
      time: iso,
      snowfallCm: snowAt[idx] ?? 0,
    };
  });
}

describe("buildHourlySliceMetrics", () => {
  test("computes cumulative snow, day-boundary badges, peak maxSnow, and O(1) index map in one pass", () => {
    // 22:00 and 23:00 on Jan 15, then Jan 16 starting at idx 2, then Jan 17 at idx 26.
    const hourly = buildWallClockHourly(30, { 0: 1.5, 2: 4.0, 26: 2.5 });
    const days = deriveHourlyDays(hourly, "America/Denver");
    const dayLabelByDate = new Map(days.map((d) => [d.date, d.label]));

    const metrics = buildHourlySliceMetrics(hourly, "America/Denver", dayLabelByDate);

    expect(metrics.cumulativeSnowCm).toHaveLength(30);
    expect(metrics.cumulativeSnowCm[0]).toBe(1.5);
    expect(metrics.cumulativeSnowCm[1]).toBe(1.5);
    expect(metrics.cumulativeSnowCm[2]).toBe(5.5);
    expect(metrics.totalSliceSnowCm).toBe(8.0);
    expect(metrics.maxSnow).toBe(4.0);

    // Day boundary tags appear only on the first hour of each subsequent day.
    expect(metrics.dayTags[0]).toBeUndefined();
    expect(metrics.dayTags[1]).toBeUndefined();
    expect(metrics.dayTags[2]).toBe("Fri");
    expect(metrics.dayTags[3]).toBeUndefined();
    expect(metrics.dayTags[26]).toBe("Sat");

    // O(1) index map resolves every hour accurately.
    expect(metrics.indexByTime.get(hourly[0]!.time)).toBe(0);
    expect(metrics.indexByTime.get(hourly[26]!.time)).toBe(26);
    expect(metrics.indexByTime.get("missing")).toBeUndefined();
  });

  test("clamps maxSnow to 0.5 on dry slices and handles empty slices", () => {
    const dry = buildWallClockHourly(6);
    const dryMetrics = buildHourlySliceMetrics(dry, "America/Denver", new Map());
    expect(dryMetrics.maxSnow).toBe(0.5);
    expect(dryMetrics.totalSliceSnowCm).toBe(0);

    const empty = buildHourlySliceMetrics([], "America/Denver", new Map());
    expect(empty.cumulativeSnowCm).toEqual([]);
    expect(empty.dayTags).toEqual([]);
    expect(empty.maxSnow).toBe(0.5);
    expect(empty.indexByTime.size).toBe(0);
  });
});

describe("resolveHighlightJumpTarget", () => {
  const hourly = buildWallClockHourly(168);
  const globalIndexByTime = buildHourlyGlobalIndex(hourly);
  const days = deriveHourlyDays(hourly, "America/Denver");
  const dayLabelByDate = new Map(days.map((d) => [d.date, d.label]));

  test("keeps current view untouched when target hour is already in the visible slice", () => {
    const slice = sliceHourlyBySelection(hourly, "America/Denver", "24h", null);
    const { indexByTime } = buildHourlySliceMetrics(slice, "America/Denver", dayLabelByDate);

    const res = resolveHighlightJumpTarget(
      globalIndexByTime,
      hourly[10]!.time,
      "24h",
      null,
      indexByTime,
    );
    expect(res).toEqual({
      nextHorizon: "24h",
      clearSelectedDate: false,
      needsViewChange: false,
      found: true,
    });
  });

  test("widens horizon minimally when peak hour is beyond the current rolling window", () => {
    const slice = sliceHourlyBySelection(hourly, "America/Denver", "24h", null);
    const { indexByTime } = buildHourlySliceMetrics(slice, "America/Denver", dayLabelByDate);

    expect(
      resolveHighlightJumpTarget(globalIndexByTime, hourly[30]!.time, "24h", null, indexByTime),
    ).toEqual({
      nextHorizon: "48h",
      clearSelectedDate: false,
      needsViewChange: true,
      found: true,
    });

    expect(
      resolveHighlightJumpTarget(globalIndexByTime, hourly[60]!.time, "24h", null, indexByTime),
    ).toEqual({
      nextHorizon: "72h",
      clearSelectedDate: false,
      needsViewChange: true,
      found: true,
    });

    expect(
      resolveHighlightJumpTarget(globalIndexByTime, hourly[110]!.time, "48h", null, indexByTime),
    ).toEqual({
      nextHorizon: "7d",
      clearSelectedDate: false,
      needsViewChange: true,
      found: true,
    });
  });

  test("clears selectedDate filter when jumping to an hour on a different day", () => {
    const selectedDate = days[0]!.date;
    const slice = sliceHourlyBySelection(hourly, "America/Denver", "72h", selectedDate);
    const { indexByTime } = buildHourlySliceMetrics(slice, "America/Denver", dayLabelByDate);

    // Hour 10 is inside 72h, just excluded by the active single-day filter.
    expect(
      resolveHighlightJumpTarget(
        globalIndexByTime,
        hourly[10]!.time,
        "72h",
        selectedDate,
        indexByTime,
      ),
    ).toEqual({
      nextHorizon: "72h",
      clearSelectedDate: true,
      needsViewChange: true,
      found: true,
    });

    // Hour 120 requires both clearing the day filter and widening to 7d.
    expect(
      resolveHighlightJumpTarget(
        globalIndexByTime,
        hourly[120]!.time,
        "24h",
        selectedDate,
        indexByTime,
      ),
    ).toEqual({
      nextHorizon: "7d",
      clearSelectedDate: true,
      needsViewChange: true,
      found: true,
    });
  });

  test("reports found: false cleanly when target timestamp does not exist", () => {
    const slice = sliceHourlyBySelection(hourly, "America/Denver", "24h", null);
    const { indexByTime } = buildHourlySliceMetrics(slice, "America/Denver", dayLabelByDate);

    expect(
      resolveHighlightJumpTarget(
        globalIndexByTime,
        "2099-01-01T00:00",
        "24h",
        null,
        indexByTime,
      ),
    ).toEqual({
      nextHorizon: "24h",
      clearSelectedDate: false,
      needsViewChange: false,
      found: false,
    });
  });
});

describe("findActiveWaveIdByIndex", () => {
  test("resolves the active storm wave in O(1) index lookup", () => {
    const forecast = getFixtureForecast("alta");
    const hourly = forecast.bands.mid.hourly;
    const waves = extractStormWaves(hourly, forecast.timezone);
    const globalIndex = buildHourlyGlobalIndex(hourly);

    if (waves.length > 0) {
      const wave = waves[0]!;
      expect(findActiveWaveIdByIndex(globalIndex, wave.peakTime, waves)).toBe(wave.id);
    }
    expect(findActiveWaveIdByIndex(globalIndex, undefined, waves)).toBeNull();
    expect(findActiveWaveIdByIndex(globalIndex, "not-in-hourly", waves)).toBeNull();
    expect(findActiveWaveIdByIndex(globalIndex, hourly[0]?.time, [])).toBeNull();
  });
});
