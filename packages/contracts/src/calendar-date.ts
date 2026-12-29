import { z } from "zod";

/** The shape of a resort-local calendar day, `YYYY-MM-DD`. */
export const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The earliest day the apps agree on.
 *
 * The Gregorian reform of October 1582 left the days before it ambiguous: the
 * Gregorian calendar reads them with the Julian leap-year rules and skips
 * October 5 to 14, 1582, while the proleptic calendar the API and the web use
 * counts them as ordinary days. A day from 1583 on is read the same way
 * everywhere, so earlier days are refused rather than shown differently on
 * each app.
 */
export const CALENDAR_DATE_MIN_YEAR = 1583;

/**
 * True when `value` is a day that really exists on the Gregorian calendar.
 * `2026-02-30` and `2026-13-45` have the right shape but are not days, and
 * JavaScript's `Date` quietly rolls them over to another month (`2026-02-30`
 * reads back as March 2) rather than refusing them.
 */
export function isCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE_PATTERN.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < CALENDAR_DATE_MIN_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  // `setUTCFullYear` takes the year as-is, so the year is not read as 1900.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * A resort-local calendar day. Like every other number on the wire, a day that
 * is not a real day is refused here rather than carried to a client that would
 * have to guess what it meant.
 */
export const CalendarDateSchema = z
  .string()
  .regex(CALENDAR_DATE_PATTERN, "Expected a date as YYYY-MM-DD")
  .refine(isCalendarDate, "Expected a date that exists on the calendar");
