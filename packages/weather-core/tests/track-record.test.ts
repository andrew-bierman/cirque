import { describe, expect, test } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import fixture from "../../contracts/fixtures/track-record-alta.json";
import { type TrackRecordRow, buildTrackRecord } from "../src/index";

const alta = getResortBySlug("alta")!;
const HOUR_MS = 3_600_000;
/** 5 AM in Utah, the run nearest 6 AM. */
const FIRST_RUN = Date.UTC(2026, 11, 27, 12);

const row = (
  hours: number,
  [p10Cm, p50Cm, p90Cm]: [number, number, number],
  observedCm: number | null,
): TrackRecordRow => ({
  issuedAt: new Date(FIRST_RUN + hours * HOUR_MS).toISOString(),
  p10Cm,
  p50Cm,
  p90Cm,
  observedCm,
});

const DRY: [number, number, number] = [0, 0.2, 1];
/** Forecast and measured snow on the four snow days, by day number. The third was a miss. */
const SNOW_DAYS: Record<number, { forecast: [number, number, number]; observedCm: number }> = {
  2: { forecast: [8, 14, 22], observedCm: 17 },
  3: { forecast: [3, 6, 11], observedCm: 4 },
  8: { forecast: [2, 5, 9], observedCm: 15 },
  12: { forecast: [18, 28, 41], observedCm: 33 },
};
const fourteenDays = Array.from({ length: 14 }, (_, day) => {
  const snow = SNOW_DAYS[day];
  return row(day * 24, snow?.forecast ?? DRY, snow?.observedCm ?? 0);
});

describe("buildTrackRecord", () => {
  test("counts how many snow days landed in range, and matches the shared fixture", () => {
    const record = buildTrackRecord(alta, fourteenDays);
    expect(record.headline).toBe("3 of 4 snow days landed in the forecast range.");
    expect(record.score).toEqual({ snowDays: 4, inRange: 3 });
    expect(record.days).toHaveLength(14);
    expect(record.days[0]!.date).toBe("2027-01-09");
    expect(record).toEqual(fixture as typeof record);
  });

  test("gives no score under five checked days", () => {
    const snowy = [0, 1, 2, 3].map((day) => row(day * 24, [5, 10, 20], 12));
    for (const count of [0, 3, 4]) {
      const record = buildTrackRecord(alta, snowy.slice(0, count));
      expect(record.headline).toBe("Not enough checked forecasts yet.");
      expect(record.score).toBeNull();
      expect(record.days).toHaveLength(count);
    }
  });

  test("gives no score for a dry fortnight", () => {
    const record = buildTrackRecord(alta, Array.from({ length: 14 }, (_, day) => row(day * 24, DRY, 0)));
    expect(record.headline).toBe("No snow days in the last 14 checked days.");
    expect(record.score).toBeNull();
    expect(record.days).toHaveLength(14);
  });

  test("a storm nobody forecast is a snow day too", () => {
    const days = [0, 1, 2, 3, 4].map((day) => row(day * 24, DRY, day === 2 ? 12 : 0));
    expect(buildTrackRecord(alta, days).headline).toBe(
      "0 of 1 snow day landed in the forecast range.",
    );
  });

  test("eight forecasts in a day give one row, the one made nearest 6 AM", () => {
    // Midnight to 9 PM UTC: 5 AM local is the closest
    const runs = Array.from({ length: 8 }, (_, run) => row(run * 3 - 12, [run, run, run], run));
    const { days } = buildTrackRecord(alta, runs);
    expect(days.map(({ date, p50Cm }) => ({ date, p50Cm }))).toEqual([
      { date: "2026-12-27", p50Cm: 4 },
    ]);
  });

  test("waits for that forecast instead of using one that happens to be checked", () => {
    const { days } = buildTrackRecord(alta, [row(0, [1, 2, 3], null), row(3, [1, 2, 3], 2)]);
    expect(days).toEqual([]);
  });

  test("a day with no forecast made near 6 AM is left out", () => {
    expect(buildTrackRecord(alta, [row(5, [1, 2, 3], 2), row(-4, [1, 2, 3], 2)]).days).toEqual([]);
  });

  test("the day the clocks change is one day like any other", () => {
    // 14 March 2027: noon UTC is 5 AM the day before and 6 AM from then on
    const start = (Date.UTC(2027, 2, 13, 12) - FIRST_RUN) / HOUR_MS;
    const runs = Array.from({ length: 24 }, (_, run) => row(start - 12 + run * 3, [1, 4, 8], 5));
    const { days } = buildTrackRecord(alta, runs);
    expect(days.map(({ date, issuedAt }) => [date, issuedAt])).toEqual([
      ["2027-03-15", "2027-03-15T12:00:00.000Z"],
      ["2027-03-14", "2027-03-14T12:00:00.000Z"],
      ["2027-03-13", "2027-03-13T12:00:00.000Z"],
    ]);
  });

  test("ignores forecasts archived while some were still invented", () => {
    const { days } = buildTrackRecord(alta, [-1, 0, 1].map((day) => row((day - 1) * 24, DRY, 0)));
    expect(days.map(({ date }) => date)).toEqual(["2026-12-27", "2026-12-26"]);
  });

  test("uses the resort's own day, and never calls a model estimate measured", () => {
    const niseko = getResortBySlug("niseko")!;
    // 21:00 UTC is 6 AM the next day in Japan
    const record = buildTrackRecord(niseko, [row(9, [5, 10, 20], 12)]);
    expect(record.days[0]!.date).toBe("2026-12-28");
    expect(record.truth).toBe("model_analysis");
    expect(record.truthNote).toContain("It is not a measurement.");
    const station = buildTrackRecord(alta, []);
    expect(station.truth).toBe("station");
    expect(station.truthNote).toContain("Settling and wind can lower it.");
  });
});

describe("buildTrackRecord truth", () => {
  test("leaves out days scored before a resort had a station", () => {
    const days = [
      { ...row(0, [1, 2, 3], 2), observedSweMm: null },
      { ...row(24, [1, 2, 3], 2), observedSweMm: 120 },
    ];
    expect(buildTrackRecord(alta, days).days.map((day) => day.date)).toEqual(["2026-12-28"]);
    const aspen = getResortBySlug("aspen-snowmass")!;
    expect(buildTrackRecord(aspen, days).days).toHaveLength(2);
  });
});
