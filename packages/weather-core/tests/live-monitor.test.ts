import { describe, expect, it } from "bun:test";
import {
  type LedgerRow,
  type MatchedDay,
  type SnowObservation,
  findAlerts,
  matchDays,
} from "../evals/live-monitor/monitor";

const row = (end: string, overrides: Partial<LedgerRow> = {}): LedgerRow => ({
  targetWindowEnd: end,
  horizonHours: 24,
  cirqueP10Cm: 4,
  cirqueP50Cm: 8,
  cirqueP90Cm: 12,
  ...overrides,
});

const observation = (date: string, observedCm = 5): SnowObservation => ({ date, observedCm });

const day = (overrides: Partial<MatchedDay> = {}): MatchedDay => ({
  resort: "alta",
  date: "2026-01-01",
  observedCm: 0,
  cirqueP10Cm: 0,
  cirqueP50Cm: 0,
  cirqueP90Cm: 0,
  targetWindowEnd: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const days = (count: number, overrides: Partial<MatchedDay> = {}) =>
  Array.from({ length: count }, () => day(overrides));

describe("matchDays", () => {
  it("matches the closest 24h row within 90 minutes of local observation time", () => {
    const entries = [
      row("2026-03-07T14:00:00.000Z"),
      row("2026-03-07T15:00:00.000Z"),
      row("2026-03-07T16:30:00.000Z"),
    ];
    const matched = matchDays([observation("2026-03-07")], entries, 8, "America/Denver");
    expect(matched).toHaveLength(1);
    expect(matched[0]!.targetWindowEnd).toBe("2026-03-07T15:00:00.000Z");

    const edge = matchDays(
      [observation("2026-03-07")],
      [row("2026-03-07T16:30:00.000Z")],
      8,
      "America/Denver",
    );
    expect(edge).toHaveLength(1);

    const tooFar = matchDays(
      [observation("2026-03-07")],
      [row("2026-03-07T16:31:00.000Z")],
      8,
      "America/Denver",
    );
    expect(tooFar).toEqual([]);
  });

  it("uses the daylight-saving offset for the observation date", () => {
    const before = matchDays(
      [observation("2026-03-07")],
      [row("2026-03-07T14:00:00.000Z"), row("2026-03-07T15:00:00.000Z")],
      8,
      "America/Denver",
    );
    expect(before[0]!.targetWindowEnd).toBe("2026-03-07T15:00:00.000Z");

    const after = matchDays(
      [observation("2026-03-08")],
      [row("2026-03-08T14:00:00.000Z"), row("2026-03-08T15:00:00.000Z")],
      8,
      "America/Denver",
    );
    expect(after[0]!.targetWindowEnd).toBe("2026-03-08T14:00:00.000Z");
  });

  it("ignores 48h ledger rows", () => {
    const matched = matchDays(
      [observation("2026-03-07")],
      [row("2026-03-07T15:00:00.000Z", { horizonHours: 48 })],
      8,
      "America/Denver",
    );
    expect(matched).toEqual([]);
  });
});

describe("findAlerts", () => {
  it("alerts when coverage is under half or zero", () => {
    expect(findAlerts([day()], 4).some((alert) => alert.includes("blind"))).toBe(true);
    expect(findAlerts([], 0).some((alert) => alert.includes("blind"))).toBe(true);
    expect(findAlerts(days(5), 10)).toEqual([]);
  });

  it("alerts when observed big days are underforecast", () => {
    const fired = findAlerts(days(3, { observedCm: 20, cirqueP50Cm: 5 }), 3);
    expect(fired.some((alert) => alert.includes("observed >= 15"))).toBe(true);

    const boundary = findAlerts(days(3, { observedCm: 20, cirqueP50Cm: 10 }), 3);
    expect(boundary).toEqual([]);
    const tooFew = findAlerts(days(2, { observedCm: 20, cirqueP50Cm: 1 }), 2);
    expect(tooFew).toEqual([]);
  });

  it("alerts when forecast big days are too low or too high", () => {
    const high = findAlerts(days(5, { observedCm: 10, cirqueP50Cm: 20 }), 5);
    expect(high.some((alert) => alert.includes("forecast >= 15"))).toBe(true);

    const low = findAlerts(days(5, { observedCm: 30, cirqueP50Cm: 15 }), 5);
    expect(low.some((alert) => alert.includes("forecast >= 15"))).toBe(true);

    const ok = findAlerts(days(5, { observedCm: 15, cirqueP50Cm: 15 }), 5);
    expect(ok).toEqual([]);
    const tooFew = findAlerts(days(4, { observedCm: 10, cirqueP50Cm: 20 }), 4);
    expect(tooFew).toEqual([]);
  });

  it("alerts when fewer than half of active days fall inside p10-p90", () => {
    const fired = findAlerts(
      Array.from({ length: 20 }, () =>
        day({ observedCm: 10, cirqueP10Cm: 0, cirqueP50Cm: 5, cirqueP90Cm: 1 }),
      ),
      20,
    );
    expect(fired.some((alert) => alert.includes("p10-p90"))).toBe(true);

    const ok = findAlerts(
      Array.from({ length: 20 }, () =>
        day({ observedCm: 5, cirqueP10Cm: 4, cirqueP50Cm: 5, cirqueP90Cm: 6 }),
      ),
      20,
    );
    expect(ok).toEqual([]);

    const outside = day({ observedCm: 10, cirqueP10Cm: 0, cirqueP50Cm: 5, cirqueP90Cm: 1 });
    const inside = day({ observedCm: 5, cirqueP10Cm: 4, cirqueP50Cm: 5, cirqueP90Cm: 6 });
    const boundary = findAlerts([...days(10, outside), ...days(10, inside)], 20);
    expect(boundary).toEqual([]);
  });

  it("alerts on a single huge observed day far above p50", () => {
    const fired = findAlerts(
      [day({ resort: "alta", date: "2026-02-14", observedCm: 30, cirqueP50Cm: 10 })],
      1,
    );
    expect(fired).toHaveLength(1);
    expect(fired[0]).toContain("alta");
    expect(fired[0]).toContain("2026-02-14");

    const boundary = findAlerts(
      [day({ observedCm: 30, cirqueP50Cm: 10.5 })],
      1,
    );
    expect(boundary).toEqual([]);
  });
});
