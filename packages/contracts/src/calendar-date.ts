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

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function parseAsciiInt(value: string, start: number, len: number): number {
  let out = 0;
  for (let i = start; i < start + len; i++) {
    const d = value.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    out = out * 10 + d;
  }
  return out;
}

/**
 * True when `value` is a day that really exists on the Gregorian calendar.
 * `2026-02-30` and `2026-13-45` have the right shape but are not days, and
 * JavaScript's `Date` quietly rolls them over to another month (`2026-02-30`
 * reads back as March 2) rather than refusing them.
 */
export function isCalendarDate(value: string): boolean {
  if (
    value.length !== 10 ||
    value.charCodeAt(4) !== 45 ||
    value.charCodeAt(7) !== 45
  ) {
    return false;
  }
  const year = parseAsciiInt(value, 0, 4);
  if (year < CALENDAR_DATE_MIN_YEAR) {
    return false;
  }
  const month = parseAsciiInt(value, 5, 2);
  if (month < 1 || month > 12) {
    return false;
  }
  const day = parseAsciiInt(value, 8, 2);
  if (day < 1) {
    return false;
  }
  let maxDay: number = DAYS_IN_MONTH[month]!;
  if (month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) {
    maxDay = 29;
  }
  return day <= maxDay;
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
