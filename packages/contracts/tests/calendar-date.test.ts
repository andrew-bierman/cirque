import { describe, expect, it } from "bun:test";
import {
  CALENDAR_DATE_MIN_YEAR,
  CALENDAR_DATE_PATTERN,
  CalendarDateSchema,
  TrackRecordDaySchema,
  isCalendarDate,
} from "../src";

describe("isCalendarDate", () => {
  it("accepts real days, including leap days", () => {
    expect(isCalendarDate("2027-01-09")).toBe(true);
    expect(isCalendarDate("2026-12-31")).toBe(true);
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2000-02-29")).toBe(true);
  });

  it("rejects days that do not exist", () => {
    // A Date would roll these over to another month instead of refusing them.
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(isCalendarDate("2026-02-31")).toBe(false);
    expect(isCalendarDate("2026-13-45")).toBe(false);
    expect(isCalendarDate("2026-00-10")).toBe(false);
    expect(isCalendarDate("2026-01-00")).toBe(false);
    expect(isCalendarDate("2026-12-32")).toBe(false);
    // 2026 is not a leap year.
    expect(isCalendarDate("2026-02-29")).toBe(false);
  });

  it("rejects anything that is not a YYYY-MM-DD day", () => {
    expect(isCalendarDate("")).toBe(false);
    expect(isCalendarDate("2026-1-1")).toBe(false);
    expect(isCalendarDate("20260101")).toBe(false);
    expect(isCalendarDate("2026-01-01T00:00:00Z")).toBe(false);
    expect(isCalendarDate("Thu")).toBe(false);
    expect(isCalendarDate("2026-01-01 ")).toBe(false);
  });

  it("refuses days before the apps read the calendar the same way", () => {
    // The Gregorian reform of October 1582 left earlier days ambiguous: the
    // Gregorian calendar reads them with the Julian leap-year rules and skips
    // October 5 to 14, 1582, while the proleptic calendar counts them as
    // ordinary days. A day from 1583 on is read the same way everywhere.
    expect(CALENDAR_DATE_MIN_YEAR).toBe(1583);
    expect(isCalendarDate("1583-01-01")).toBe(true);
    expect(isCalendarDate("1582-12-31")).toBe(false);
    expect(isCalendarDate("1582-10-10")).toBe(false);
    expect(isCalendarDate("1500-02-29")).toBe(false);
    expect(isCalendarDate("1500-01-01")).toBe(false);
    expect(isCalendarDate("0000-01-01")).toBe(false);
    expect(isCalendarDate("0099-12-31")).toBe(false);
  });
});

describe("CalendarDateSchema", () => {
  it("keeps the same shape rule and adds the calendar rule", () => {
    expect(CalendarDateSchema.safeParse("2027-01-09").success).toBe(true);
    expect(CalendarDateSchema.safeParse("2026-1-1").success).toBe(false);
    expect(CalendarDateSchema.safeParse("2026-02-30").success).toBe(false);
    expect(CalendarDateSchema.safeParse("2026-13-45").success).toBe(false);
  });

  it("refuses a day before every app reads the calendar the same way", () => {
    expect(CalendarDateSchema.safeParse("1583-01-01").success).toBe(true);
    expect(CalendarDateSchema.safeParse("1582-12-31").success).toBe(false);
    expect(CalendarDateSchema.safeParse("0000-01-01").success).toBe(false);
  });

  it("explains why a day was refused", () => {
    const shape = CalendarDateSchema.safeParse("2026-1-1");
    expect(shape.success).toBe(false);
    expect(shape.error?.issues[0]?.message).toContain("YYYY-MM-DD");

    const calendar = CalendarDateSchema.safeParse("2026-02-30");
    expect(calendar.success).toBe(false);
    expect(calendar.error?.issues[0]?.message).toContain("exists on the calendar");
  });

  it("uses the shared shape pattern", () => {
    expect(CALENDAR_DATE_PATTERN.test("2026-12-31")).toBe(true);
    expect(CALENDAR_DATE_PATTERN.test("2026-12-3")).toBe(false);
  });
});

describe("TrackRecordDaySchema", () => {
  const day = {
    date: "2027-01-09",
    issuedAt: "2027-01-09T12:00:00.000Z",
    p10Cm: 18,
    p50Cm: 28,
    p90Cm: 41,
    observedCm: 33,
    isInRange: true,
    isSnowDay: true,
  };

  it("accepts a real day", () => {
    expect(TrackRecordDaySchema.safeParse(day).success).toBe(true);
  });

  it("refuses a day that does not exist", () => {
    expect(TrackRecordDaySchema.safeParse({ ...day, date: "2026-02-30" }).success).toBe(false);
    expect(TrackRecordDaySchema.safeParse({ ...day, date: "2026-13-45" }).success).toBe(false);
  });
});
