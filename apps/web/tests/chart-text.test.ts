import { describe, expect, test } from "bun:test";
import {
  describeAtmosphere,
  describeBands,
  describeDensity,
  describeModels,
  describeSnowfall,
  describeTrackRecord,
  formatTrackRecordDay,
} from "../src/lib/chart-text";
import type { TrackRecordResponse } from "@cirque/contracts";
import fixture from "../../../packages/contracts/fixtures/track-record-alta.json";

const hours = Array.from({ length: 24 }, (_, index) => ({
  label: `H${index}`,
  p10: index === 5 ? 0.4 : 0,
  p50: index === 5 ? 0.9 : 0.1,
  p90: index === 5 ? 1.6 : 0.2,
  cumulative: Number(((index + 1) * 0.1 + (index >= 5 ? 0.8 : 0)).toFixed(2)),
  snowLine: 5000 + index * 10,
}));
const IMPERIAL = { snow: "in", elevation: "ft" };

describe("snowfall chart text", () => {
  test("gives the total, the likely range, the peak hour and the snow line", () => {
    const { summary } = describeSnowfall(hours, "24h", IMPERIAL, { low: 1.2, high: 5 });
    expect(summary).toBe(
      "Snowfall over the next 24 hours: 3.2 in expected, likely 1.2 to 5 in. Most in one hour: 0.9 in (0.4 to 1.6), H5. Snow line 5,000 to 5,230 ft.",
    );
  });

  test("names every horizon and unit, and has a row per point drawn", () => {
    const names = { "48h": "48 hours", "72h": "72 hours", "7d": "7 days" } as const;
    for (const [window, name] of Object.entries(names)) {
      const text = describeSnowfall(hours, window as keyof typeof names, {
        snow: "cm",
        elevation: "m",
      });
      expect(text.summary).toContain(`over the next ${name}: 3.2 cm expected. Most`);
      expect(text.rows).toHaveLength(hours.length);
    }
    const daily = describeSnowfall(hours.slice(0, 7), "daily", IMPERIAL);
    expect(daily.summary).toContain("over the next 7 days");
    expect(daily.summary).toContain("Most in one day");
    expect(daily.columns[0]).toBe("Day");
    expect(daily.rows[5]).toEqual(["H5", "0.9", "0.4", "1.6", "1.4", "5,050"]);
  });

  test("a dry window names no peak, and an empty one makes no claim", () => {
    const dry = hours.map((hour) => ({ ...hour, p10: 0, p50: 0, p90: 0, cumulative: 0 }));
    expect(describeSnowfall(dry, "24h", IMPERIAL).summary).toContain(
      "0 in expected. No single hour brings measurable snow.",
    );
    expect(describeSnowfall([], "24h", IMPERIAL).summary).toBe("No forecast hours to show.");
  });
});

describe("temperature and wind chart text", () => {
  const point = { rawApparentTempC: -12, rawWindGustKph: 40, freezingLevelM: 1500, snowLineM: 1200 };
  const points = [
    { ...point, label: "Sat 6 AM", rawTempC: -8, rawWindKph: 10 },
    { ...point, label: "Sat 7 AM", rawTempC: 2, rawWindKph: 30, rawWindGustKph: 80 },
  ];

  test("temperature, in both units", () => {
    expect(describeAtmosphere(points, "temp", "metric").summary).toBe(
      "Air temperature over the next 2 hours: -8°C to 2°C, coldest Sat 6 AM. Lowest wind chill -12°C.",
    );
    const imperial = describeAtmosphere(points, "temp", "imperial");
    expect(imperial.summary).toContain("18°F to 36°F");
    expect(imperial.rows[0]).toEqual(["Sat 6 AM", "18°F", "10°F", "4,921 ft"]);
  });

  test("wind, in both units", () => {
    expect(describeAtmosphere(points, "wind", "imperial").summary).toBe(
      "Sustained wind over the next 2 hours: 6 mph to 19 mph. Strongest ridge gust 50 mph, Sat 7 AM.",
    );
    expect(describeAtmosphere(points, "wind", "metric").rows[1]).toEqual([
      "Sat 7 AM",
      "30 kph",
      "80 kph",
      "1,200 m",
    ]);
  });
});

test("elevation text covers each band and window, and spells inches", () => {
  const bands = [
    { bandLabel: "Base", elevationLabel: "8,530 ft", raw24hCm: 2.54, raw48hCm: 5.08, raw7dCm: 25.4 },
    { bandLabel: "Summit", elevationLabel: "11,068 ft", raw24hCm: 5.08, raw48hCm: 7.62, raw7dCm: 50.8 },
  ];
  const text = describeBands(bands, "imperial");
  expect(text.summary).toBe(
    "Expected snow by elevation. Base: 24 hours 1 in, 48 hours 2 in, 7 days 10 in. Summit: 24 hours 2 in, 48 hours 3 in, 7 days 20 in.",
  );
  expect(text.rows[0]).toEqual(["Base (8,530 ft)", '1"', '2"', '10"']);
  expect(describeBands(bands, "metric").rows[1]).toEqual([
    "Summit (11,068 ft)",
    "5 cm",
    "8 cm",
    "51 cm",
  ]);
});

test("density text ignores hours without snow", () => {
  const text = describeDensity(
    [
      { label: "Sat 6 AM", slr: null, rawPrecipMm: 0, rawSnowCm: 0 },
      { label: "Sat 7 AM", slr: 12, rawPrecipMm: 2, rawSnowCm: 2.4 },
      { label: "Sat 8 AM", slr: 15.5, rawPrecipMm: 1, rawSnowCm: 1.5 },
    ],
    "metric",
  );
  expect(text.summary).toContain("Water over the next 3 hours: 3");
  expect(text.summary).toContain("most Sat 7 AM");
  expect(text.summary).toContain("Snow-to-liquid ratio 12:1 to 15.5:1.");
  expect(text.rows[0]?.[2]).toBe("—");

  const dry = describeDensity([{ label: "a", slr: null, rawPrecipMm: 0, rawSnowCm: 0 }], "metric");
  expect(dry.summary).toContain("No snow to measure a ratio for.");
});

test("model text names the lowest and highest model for each window", () => {
  const models = [
    { displayName: "Cirque", raw24hCm: 10, raw48hCm: 20 },
    { displayName: "GFS", raw24hCm: 4, raw48hCm: 30 },
  ];
  expect(describeModels(models, "metric").summary).toBe(
    "Snowfall from 2 models. 24 hours: 4 cm (GFS) to 10 cm (Cirque). 48 hours: 20 cm (Cirque) to 30 cm (GFS).",
  );
  expect(describeModels([], "metric").summary).toBe("No model results to show.");
});

describe("track record text", () => {
  const record = fixture as TrackRecordResponse;

  test("gives the result, the days checked and the snowiest day", () => {
    const { summary, columns, rows } = describeTrackRecord(record, "metric");
    expect(summary).toBe(
      "3 of 4 snow days landed in the forecast range. 14 graded days. Snowiest: Fri, Jan 8, measured 33 cm, forecast 18 cm to 41 cm.",
    );
    expect(columns).toEqual(["Day", "Low", "Expected", "High", "Measured", "Source", "In range"]);
    expect(rows).toHaveLength(14);
  });

  test("calls a model's own past snowfall an estimate", () => {
    const estimated = describeTrackRecord({ ...record, truth: "model_analysis" }, "metric");
    expect(estimated.columns).toContain("Estimated");
    expect(JSON.stringify(estimated)).not.toMatch(/measured/i);
  });

  test("with nothing checked, says only that", () => {
    const headline = "Not enough checked forecasts yet.";
    expect(describeTrackRecord({ ...record, days: [], score: null, headline }, "metric")).toMatchObject({
      summary: headline,
      rows: [],
    });
  });
});

describe("track record day labels", () => {
  test("names a real day with its weekday", () => {
    expect(formatTrackRecordDay("2027-01-09")).toBe("Sat, Jan 9");
    expect(formatTrackRecordDay("2024-02-29")).toBe("Thu, Feb 29");
  });

  test("shows a day that does not exist as it arrived, never as another day", () => {
    // A Date would read "2026-02-30" as March 2 and show the wrong day.
    expect(formatTrackRecordDay("2026-02-30")).toBe("2026-02-30");
    expect(formatTrackRecordDay("2026-13-45")).toBe("2026-13-45");
    expect(formatTrackRecordDay("2026-1-1")).toBe("2026-1-1");
    expect(formatTrackRecordDay("")).toBe("");
    expect(formatTrackRecordDay("Thu")).toBe("Thu");
  });

  test("shows a day before every app reads the calendar the same way as it arrived", () => {
    // The Gregorian reform of October 1582 left earlier days ambiguous, so the
    // contract refuses them and every app shows them as they arrived.
    expect(formatTrackRecordDay("1582-12-31")).toBe("1582-12-31");
    expect(formatTrackRecordDay("1500-02-29")).toBe("1500-02-29");
  });

  test("a day that does not exist does not break the table or the summary", () => {
    const record = fixture as TrackRecordResponse;
    const broken = {
      ...record,
      days: [{ ...record.days[0]!, date: "2026-02-30" }],
    };
    const text = describeTrackRecord(broken, "metric");
    expect(text.rows[0]?.[0]).toBe("2026-02-30");
    expect(text.summary).toContain("2026-02-30");
  });

  test("single-pass chart descriptions preserve first-occurrence tie-breaking and cached day labels", () => {
    const tiedSnow = [
      { label: "H1", p10: 1, p50: 4, p90: 6, cumulative: 4, snowLine: 6000 },
      { label: "H2", p10: 2, p50: 4, p90: 7, cumulative: 8, snowLine: 5500 },
    ];
    expect(describeSnowfall(tiedSnow, "24h", IMPERIAL).summary).toContain(
      "Most in one hour: 4 in (1 to 6), H1. Snow line 5,500 to 6,000 ft.",
    );

    const tiedModels = [
      { displayName: "Model A", raw24hCm: 10, raw48hCm: 20 },
      { displayName: "Model B", raw24hCm: 10, raw48hCm: 20 },
    ];
    expect(describeModels(tiedModels, "metric").summary).toBe(
      "Snowfall from 2 models. 24 hours: 10 cm (Model A) to 10 cm (Model A). 48 hours: 20 cm (Model A) to 20 cm (Model A).",
    );

    expect(describeAtmosphere([], "temp", "metric").summary).toBe("No forecast hours to show.");
    expect(describeDensity([], "metric").summary).toBe("No forecast hours to show.");
    expect(formatTrackRecordDay("2027-01-09")).toBe("Sat, Jan 9");
    expect(formatTrackRecordDay("2027-01-09")).toBe("Sat, Jan 9");
  });
});
