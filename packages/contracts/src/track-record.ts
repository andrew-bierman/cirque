import { z } from "zod";
import { CalendarDateSchema } from "./calendar-date";

/**
 * What a forecast is compared with. `station`: new snow measured at a SNOTEL station.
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
  /** What `observedCm` was read from: the station's depth gain, or its water gain at 10:1. */
  observedSource: z.enum(["station_depth", "station_water"]).optional(),
  isInRange: z.boolean(),
  /** 2.5 cm or more, forecast or fallen. */
  isSnowDay: z.boolean(),
});
export type TrackRecordDay = z.infer<typeof TrackRecordDaySchema>;

/** A past forecast with no trustworthy observation. It is neither a hit nor a miss. */
export const TrackRecordUngradedDaySchema = z.object({
  date: CalendarDateSchema,
  issuedAt: z.string(),
  p10Cm: z.number(),
  p50Cm: z.number(),
  p90Cm: z.number(),
  /** `station_no_new_snow`: stations often read zero while snow falls. */
  reason: z.enum(["station_no_new_snow", "model_estimate_only"]),
  /** Open-Meteo's estimate, sent only for `model_estimate_only`. Not a measurement. */
  modelEstimateCm: z.number().nullable(),
});
export type TrackRecordUngradedDay = z.infer<typeof TrackRecordUngradedDaySchema>;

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
  /** Days with a measurement to grade against, newest first. */
  days: z.array(TrackRecordDaySchema).max(14),
  /** Checked days without one, newest first. Together with `days`, at most 14. */
  ungradedDays: z.array(TrackRecordUngradedDaySchema).max(14).optional(),
});
export type TrackRecordResponse = z.infer<typeof TrackRecordResponseSchema>;

/** Body of the 503 sent when the record cannot be read, which says nothing about past forecasts. */
export const TrackRecordUnavailableResponseSchema = z.object({
  error: z.literal("track_record_unavailable"),
  message: z.string(),
});
export type TrackRecordUnavailableResponse = z.infer<typeof TrackRecordUnavailableResponseSchema>;
