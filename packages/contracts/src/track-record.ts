import { z } from "zod";
import { CalendarDateSchema } from "./calendar-date";

/**
 * What a forecast is compared with. `station`: the change in snow depth at a SNOTEL station.
 * `model_analysis`: Open-Meteo's own estimate of past snowfall, which is not a measurement.
 */
export const TrackRecordTruthSchema = z.enum(["station", "model_analysis"]);
export type TrackRecordTruth = z.infer<typeof TrackRecordTruthSchema>;

/** One 24-hour forecast made near 6 AM resort time, beside the snow that then fell. */
export const TrackRecordDaySchema = z.object({
  /** Resort-local day the forecast was made, `YYYY-MM-DD`. */
  date: CalendarDateSchema,
  issuedAt: z.string(),
  p10Cm: z.number(),
  p50Cm: z.number(),
  p90Cm: z.number(),
  observedCm: z.number(),
  isInRange: z.boolean(),
  /** 2.5 cm or more, forecast or fallen. */
  isSnowDay: z.boolean(),
});
export type TrackRecordDay = z.infer<typeof TrackRecordDaySchema>;

export const TrackRecordResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  timezone: z.string(),
  truth: TrackRecordTruthSchema,
  /** Says in plain words what the forecasts are compared with. Always show it with the numbers. */
  truthNote: z.string(),
  /** The result in one sentence. */
  headline: z.string(),
  /** Null until enough days are checked, or when none of them was a snow day. */
  score: z
    .object({ snowDays: z.number().int().min(1), inRange: z.number().int().min(0) })
    .nullable(),
  /** Up to 14 checked days, newest first. */
  days: z.array(TrackRecordDaySchema).max(14),
});
export type TrackRecordResponse = z.infer<typeof TrackRecordResponseSchema>;

/** Body of the 503 sent when the record cannot be read, which says nothing about past forecasts. */
export const TrackRecordUnavailableResponseSchema = z.object({
  error: z.literal("track_record_unavailable"),
  message: z.string(),
});
export type TrackRecordUnavailableResponse = z.infer<typeof TrackRecordUnavailableResponseSchema>;
