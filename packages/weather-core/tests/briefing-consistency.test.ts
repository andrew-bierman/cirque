import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { type RawModelSeries, assembleForecastResponse, selectModelsForResort } from "../src/forecast";

const alta = getResortBySlug("alta")!;
const BANDS = ["base", "mid", "summit"] as const;

/**
 * Light, cold snow under a freezing level that climbs 50 m an hour, so the snow line now is not the
 * middle of today's range. `gapHours` are hours no model reported.
 */
function forecast(precipPerHourMm: number, gapHours: number[] = []) {
  const hours = 168;
  const at = (value: (hour: number) => number) =>
    Array.from({ length: hours }, (_, h) => (gapHours.includes(h) ? null : value(h)));
  const models: RawModelSeries[] = selectModelsForResort(alta).map((spec) => ({
    spec: { ...spec, baseWeight: 0.25 },
    tempC: at(() => -8),
    rhPct: at(() => 85),
    precipMm: at(() => precipPerHourMm),
    precipProbPct: at(() => 80),
    cloudCoverPct: at(() => 90),
    visibilityM: at(() => 3000),
    windKph: at(() => 15),
    windGustKph: at(() => 25),
    windDirDeg: at(() => 300),
    freezingLevelM: at((h) => 1500 + 50 * Math.min(h, 23)),
  }));
  return assembleForecastResponse({
    resort: alta,
    env: {},
    times: Array.from({ length: hours }, (_, h) =>
      new Date(Date.UTC(2027, 0, 5) + h * 3_600_000).toISOString().slice(0, 16),
    ),
    models,
    gridElevM: 2800,
    now: new Date("2027-01-05T00:00:00Z"),
    cacheStatus: "live",
    dataSources: ["Open-Meteo"],
  });
}

const numberBefore = (text: string, suffix: string) =>
  Number(new RegExp(`([\\d,.]+) ${suffix}`).exec(text)?.[1]?.replaceAll(",", ""));

describe("the briefing quotes the same numbers as the forecast", () => {
  it("writes the 24h total with the contract's precision", () => {
    const { bands, briefing } = forecast(0.16);
    const p50 = bands.mid.snow24h.p50Cm;
    // A total that whole centimetres would turn into a different number of inches
    expect(p50).toBeGreaterThanOrEqual(2);
    expect((Math.round(p50) / 2.54).toFixed(1)).not.toBe((p50 / 2.54).toFixed(1));
    expect(numberBefore(briefing.headline, "cm of")).toBe(p50);
  });

  it("writes the 7-day total of a dry day with the contract's precision", () => {
    const { bands, briefing } = forecast(0.012);
    const p50 = bands.mid.snow7d.p50Cm;
    expect(Number.isInteger(p50)).toBe(false);
    expect(briefing.headline).toStartWith("Dry alpine conditions");
    expect(numberBefore(briefing.headline, "cm in the 7-day")).toBe(p50);
  });

  it("writes each day's summary with the contract's precision", () => {
    const snowy = forecast(0.16).bands.mid.daily.filter((day) => day.snow.p50Cm >= 1);
    expect(snowy.some((day) => !Number.isInteger(day.snow.p50Cm))).toBe(true);
    for (const day of snowy) {
      expect(numberBefore(day.summary, "cm of")).toBe(day.snow.p50Cm);
    }
  });

  it("quotes the current hour's snow line, not the middle of the day's range", () => {
    const { bands, briefing } = forecast(0.16);
    const now = bands.mid.hourly[0]!.snowLineM;
    const [today] = bands.mid.daily;
    expect(Math.round((today!.snowLineMinM + today!.snowLineMaxM) / 2)).not.toBe(now);
    expect(numberBefore(briefing.snowQualityNote, "m with")).toBe(now);
  });

  it("gives all three bands the mid band's snow line for the same hour", () => {
    // Hours 3 and 30 are missing from every model, so position and source hour differ
    const { bands } = forecast(0.16, [3, 30]);
    expect(bands.mid.hourly).toHaveLength(166);
    const lines = (band: (typeof BANDS)[number]) => ({
      hourly: bands[band].hourly.map((h) => [h.time, h.snowLineM]),
      daily: bands[band].daily.map((d) => [d.date, d.snowLineMinM, d.snowLineMaxM]),
      highlights: [
        bands[band].hourlyHighlights?.minSnowLineM,
        bands[band].hourlyHighlights?.maxSnowLineM,
      ],
    });
    expect(lines("base")).toEqual(lines("mid"));
    expect(lines("summit")).toEqual(lines("mid"));
  });
});
