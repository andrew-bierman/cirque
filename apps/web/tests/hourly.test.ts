import { describe, expect, test } from "bun:test";
import { getFixtureForecast } from "../src/lib/fixtures";
import {
  deriveHourlyDays,
  formatCompassDirection,
  getLocalDateKey,
  sliceHourlyBySelection,
} from "../src/lib/hourly";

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
