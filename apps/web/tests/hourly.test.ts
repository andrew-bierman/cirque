import { describe, expect, test } from "bun:test";
import { getFixtureForecast } from "../src/lib/fixtures";
import type { HourlyPoint } from "@cirque/contracts";
import {
  deriveHourlyDays,
  formatCompassDirection,
  formatHourShort,
  formatHourWithDay,
  getDayShortLabel,
  getHorizonHours,
  getLocalDateKey,
  sliceHourlyBySelection,
} from "../src/lib/hourly";

const BASE_POINT = getFixtureForecast("alta").bands.mid.hourly[0] as HourlyPoint;

/** Builds hourly points starting at `startIso`, `stepHours` apart. */
function buildHourly(startIso: string, count: number, stepHours: number, snowfallCm = 1): HourlyPoint[] {
  const startMs = new Date(startIso).getTime();
  return Array.from({ length: count }, (_, i) => ({
    ...BASE_POINT,
    time: new Date(startMs + i * stepHours * 3_600_000).toISOString(),
    snowfallCm,
  }));
}

describe("hourly forecast helpers", () => {
  test("fixture hourly data spans 168 hours across 7+ local days", () => {
    const forecast = getFixtureForecast("alta");
    const hourly = forecast.bands.mid.hourly;
    expect(hourly).toHaveLength(168);

    const days = deriveHourlyDays(hourly, forecast.timezone);
    expect(days.length).toBeGreaterThanOrEqual(7);
    expect(days[0]?.label).toBe("Today");
  });

  test("sliceHourlyBySelection respects 24h, 48h, 72h, 7d and single-day drilldown", () => {
    const forecast = getFixtureForecast("alta");
    const hourly = forecast.bands.mid.hourly;
    const tz = forecast.timezone;

    expect(sliceHourlyBySelection(hourly, tz, "24h", null)).toHaveLength(24);
    expect(sliceHourlyBySelection(hourly, tz, "48h", null)).toHaveLength(48);
    expect(sliceHourlyBySelection(hourly, tz, "72h", null)).toHaveLength(72);
    expect(sliceHourlyBySelection(hourly, tz, "7d", null)).toHaveLength(168);

    const days = deriveHourlyDays(hourly, tz);
    const targetDay = days[2];
    expect(targetDay).toBeDefined();

    const daySlice = sliceHourlyBySelection(hourly, tz, "24h", targetDay!.date);
    expect(daySlice).toHaveLength(targetDay!.count);
    for (const pt of daySlice) {
      expect(getLocalDateKey(pt.time, tz)).toBe(targetDay!.date);
    }
  });

  test("formatCompassDirection maps azimuth degrees to 8-point labels", () => {
    expect(formatCompassDirection(0)).toBe("N");
    expect(formatCompassDirection(90)).toBe("E");
    expect(formatCompassDirection(225)).toBe("SW");
    expect(formatCompassDirection(315)).toBe("NW");
    expect(formatCompassDirection(360)).toBe("N");
  });
});

describe("hourly time formatting", () => {
  const ISO = "2026-01-15T18:30:00.000Z"; // Thursday

  test("getLocalDateKey buckets by the resort's local calendar day, not UTC", () => {
    expect(getLocalDateKey("2026-01-15T03:00:00Z", "America/Denver")).toBe("2026-01-14");
    expect(getLocalDateKey("2026-01-15T03:00:00Z", "UTC")).toBe("2026-01-15");
    expect(getLocalDateKey("2026-01-15T18:00:00Z", "Asia/Tokyo")).toBe("2026-01-16");
  });

  test("getLocalDateKey falls back to the ISO date for an invalid timezone or timestamp", () => {
    expect(getLocalDateKey(ISO, "Not/AZone")).toBe("2026-01-15");
    expect(getLocalDateKey(ISO, "auto")).toBe("2026-01-15");
    expect(getLocalDateKey("not-a-date", "UTC")).toBe("not-a-date");
  });

  test("getDayShortLabel returns Today for the first day and a weekday otherwise", () => {
    expect(getDayShortLabel(ISO, "UTC", true)).toBe("Today");
    expect(getDayShortLabel(ISO, "Not/AZone", true)).toBe("Today");
    expect(getDayShortLabel(ISO, "UTC", false)).toBe("Thu");
    // 18:30 UTC Thursday is already Friday in Tokyo.
    expect(getDayShortLabel(ISO, "Asia/Tokyo", false)).toBe("Fri");
    expect(getDayShortLabel(ISO, "Not/AZone", false)).toBe("01-15");
  });

  test("formatHourShort and formatHourWithDay localise to the given timezone", () => {
    expect(formatHourShort(ISO, "America/Denver").replace(/\s/g, " ")).toBe("11 AM");
    expect(formatHourWithDay(ISO, "America/Denver").replace(/\s/g, " ")).toBe("Thu 11:30 AM");
  });

  test("an invalid timezone falls back to the UTC clock time", () => {
    expect(formatHourShort(ISO, "Not/AZone")).toBe("18:30");
    expect(formatHourShort(ISO, "auto")).toBe("18:30");
    expect(formatHourWithDay(ISO, "Not/AZone")).toBe("2026-01-15 18:30");
  });

  test("an invalid ISO timestamp never throws, with a valid or an invalid timezone", () => {
    expect(formatHourShort("not-a-date", "UTC")).toBe("—");
    expect(formatHourShort("not-a-date", "Not/AZone")).toBe("—");
    expect(formatHourShort("", "America/Denver")).toBe("—");
    expect(formatHourWithDay("not-a-date", "UTC")).toBe("—");
    expect(formatHourWithDay("not-a-date", "Not/AZone")).toBe("—");
  });
});

describe("deriveHourlyDays", () => {
  test("returns an empty list for empty input", () => {
    expect(deriveHourlyDays([], "UTC")).toEqual([]);
  });

  test("groups consecutive hours into local days with counts, start indexes, and snow sums", () => {
    // 20:00 UTC start: 4 points land on Jan 15 (UTC), then 24, then 2.
    const hourly = buildHourly("2026-01-15T20:00:00Z", 30, 1, 0.5);
    const days = deriveHourlyDays(hourly, "UTC");

    expect(days.map((d) => d.date)).toEqual(["2026-01-15", "2026-01-16", "2026-01-17"]);
    expect(days.map((d) => d.label)).toEqual(["Today", "Fri", "Sat"]);
    expect(days.map((d) => d.count)).toEqual([4, 24, 2]);
    expect(days.map((d) => d.startIndex)).toEqual([0, 4, 28]);
    expect(days.map((d) => d.totalSnowCm)).toEqual([2, 12, 1]);
  });

  test("day boundaries follow the timezone argument", () => {
    const hourly = buildHourly("2026-01-15T20:00:00Z", 30, 1);
    // 20:00 UTC is 13:00 in Denver, so the first local day holds 11 points.
    const days = deriveHourlyDays(hourly, "America/Denver");
    expect(days.map((d) => d.date)).toEqual(["2026-01-15", "2026-01-16"]);
    expect(days.map((d) => d.count)).toEqual([11, 19]);
  });

  test("caps the result at 7 days even when more are present", () => {
    const hourly = buildHourly("2026-01-01T00:00:00Z", 20, 12, 3);
    const days = deriveHourlyDays(hourly, "UTC");

    expect(days).toHaveLength(7);
    expect(days[0]?.date).toBe("2026-01-01");
    expect(days[6]?.date).toBe("2026-01-07");
    for (const day of days) {
      expect(day.count).toBe(2);
      expect(day.totalSnowCm).toBe(6);
    }
  });

  test("still groups (by ISO date prefix) when the timezone is invalid", () => {
    const hourly = buildHourly("2026-01-15T22:00:00Z", 4, 1);
    const days = deriveHourlyDays(hourly, "auto");
    expect(days.map((d) => [d.date, d.count, d.label])).toEqual([
      ["2026-01-15", 2, "Today"],
      ["2026-01-16", 2, "01-16"],
    ]);
  });
});

describe("sliceHourlyBySelection fallbacks", () => {
  const hourly = buildHourly("2026-01-15T00:00:00Z", 60, 1);

  test("an unknown selectedDate falls back to the horizon window", () => {
    const slice = sliceHourlyBySelection(hourly, "UTC", "24h", "1999-12-31");
    expect(slice).toHaveLength(24);
    expect(slice[0]).toBe(hourly[0] as HourlyPoint);
    expect(sliceHourlyBySelection(hourly, "UTC", "48h", "")).toHaveLength(48);
  });

  test("a known selectedDate wins over the horizon", () => {
    const slice = sliceHourlyBySelection(hourly, "UTC", "24h", "2026-01-17");
    expect(slice).toHaveLength(12);
    expect(slice[0]?.time).toBe("2026-01-17T00:00:00.000Z");
  });

  test("a horizon longer than the data returns what is available; empty input returns empty", () => {
    expect(sliceHourlyBySelection(hourly, "UTC", "7d", null)).toHaveLength(60);
    expect(sliceHourlyBySelection([], "UTC", "24h", null)).toEqual([]);
    expect(sliceHourlyBySelection([], "UTC", "24h", "2026-01-15")).toEqual([]);
  });

  test("getHorizonHours maps each horizon and defaults unknown values to 24", () => {
    expect(getHorizonHours("24h")).toBe(24);
    expect(getHorizonHours("48h")).toBe(48);
    expect(getHorizonHours("72h")).toBe(72);
    expect(getHorizonHours("7d")).toBe(168);
    expect(getHorizonHours("30d" as never)).toBe(24);
  });
});

describe("formatCompassDirection edge cases", () => {
  test("wraps negative and >= 360 bearings", () => {
    expect(formatCompassDirection(-45)).toBe("NW");
    expect(formatCompassDirection(-90)).toBe("W");
    expect(formatCompassDirection(-360)).toBe("N");
    expect(formatCompassDirection(360)).toBe("N");
    expect(formatCompassDirection(405)).toBe("NE");
    expect(formatCompassDirection(720)).toBe("N");
  });

  test("rounds to the nearest 45° sector, wrapping the top sector back to N", () => {
    expect(formatCompassDirection(22)).toBe("N");
    expect(formatCompassDirection(23)).toBe("NE");
    expect(formatCompassDirection(337)).toBe("NW");
    expect(formatCompassDirection(338)).toBe("N");
    expect(formatCompassDirection(359.9)).toBe("N");
  });

  test("a non-finite bearing degrades to N instead of undefined", () => {
    expect(formatCompassDirection(Number.NaN)).toBe("N");
  });
});

describe("formatResortTime memoization", () => {
  test("repeated formatting is stable and invalid input still falls back", () => {
    const t = "2026-12-26T09:00";
    expect(formatHourShort(t, "America/Denver")).toBe(formatHourShort(t, "America/Denver"));
    expect(formatHourShort(t, "America/Denver")).toBe("9 AM");
    expect(formatHourShort("not-a-date", "America/Denver")).toBe("—");
    expect(formatHourShort("not-a-date", "America/Denver")).toBe("—");
    expect(getLocalDateKey(t, "America/Denver")).toBe("2026-12-26");
  });
});
