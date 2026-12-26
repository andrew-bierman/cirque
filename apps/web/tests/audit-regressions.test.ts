import { describe, expect, test } from "bun:test";
import { formatHourShort, formatResortTime, getLocalDateKey } from "../src/lib/hourly";
import { terrainElevationM } from "../src/lib/map-helpers";
import {
  type ForecastSearchParams,
  pointLocationFromForecastSearch,
  validateForecastSearch,
} from "../src/lib/search-params";

describe("offset-less forecast times are resort wall-clock times", () => {
  // Run the formatters in a subprocess per zone so the viewer timezone really differs
  test.each(["UTC", "America/New_York", "Europe/Zurich", "Asia/Tokyo"])(
    "viewer in %s sees the resort hour and date",
    (viewerZone) => {
      const script = `
        import { formatHourShort, getLocalDateKey } from "${import.meta.dir}/../src/lib/hourly";
        console.log(formatHourShort("2026-12-26T09:00", "America/Denver"));
        console.log(getLocalDateKey("2026-12-26T00:00", "America/Denver"));
      `;
      const run = Bun.spawnSync([process.execPath, "-e", script], {
        env: { ...process.env, TZ: viewerZone },
      });
      expect(run.stdout.toString().trim().split("\n")).toEqual(["9 AM", "2026-12-26"]);
    },
  );

  test("zoned timestamps are still converted to the resort timezone", () => {
    expect(formatHourShort("2026-12-26T16:00:00Z", "America/Denver")).toBe("9 AM");
    expect(getLocalDateKey("2026-12-26T03:00:00Z", "America/Denver")).toBe("2026-12-25");
    expect(formatResortTime("2026-12-26T09:00", "auto", { hour: "numeric" })).toBe("9 AM");
  });
});

describe("rejected point-forecast search params", () => {
  test.each([
    { lat: "abc", lon: 1 },
    { lat: 999, lon: 0 },
    { lat: 46, name: 123 },
  ])("override the raw URL values for %o", (raw) => {
    // TanStack Router exposes { ...rawSearch, ...validated }
    const merged = { ...raw, ...validateForecastSearch(raw) } as ForecastSearchParams;
    expect(pointLocationFromForecastSearch(merged)).toBeNull();
    expect(merged.name).toBeUndefined();
  });

  test("drops a non-string name on an otherwise valid point", () => {
    const raw = { lat: 1, lon: 1, name: 123 };
    const merged = { ...raw, ...validateForecastSearch(raw) } as ForecastSearchParams;
    expect(merged.name).toBeUndefined();
    expect(pointLocationFromForecastSearch(merged)?.name).toBe("1.00°, 1.00°");
  });
});

test("terrain samples are corrected for 3D exaggeration", () => {
  expect(terrainElevationM(4050, 1.35)).toBe(3000);
  expect(terrainElevationM(3000, undefined)).toBe(3000);
  expect(terrainElevationM(null, 1.35)).toBe(2600);
});
