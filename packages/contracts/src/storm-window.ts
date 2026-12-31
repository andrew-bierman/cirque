import { z } from "zod";
import { TripScoreSchema, WindLoadingIndicatorSchema } from "./wind-loading";

/**
 * A contiguous run of snowing hours long and deep enough to count as a storm.
 * Produced by `findStormWindows` in `@cirque/weather-core`; kept here so every
 * client decodes the same shape. `endTime` is the last snowing hour in the
 * window (not the hour after it), so `durationHours` is the hour count.
 */
export const StormWindowSchema = z.object({
  startTime: z.string(),
  endTime: z.string(),
  durationHours: z.number().int().min(1),
  /** Distinct date parts (the part of `time` before `T`) touched by the window. */
  dayCount: z.number().int().min(1),
  isMultiDay: z.boolean(),
  totalSnowCm: z.number().finite().min(0),
  peakHourlySnowCm: z.number().finite().min(0),
  meanSlr: z.number().finite().min(0),
  peakWindKph: z.number().finite().min(0),
  peakWindGustKph: z.number().finite().min(0),
});
export type StormWindow = z.infer<typeof StormWindowSchema>;

export const StormAnalysisSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  /** Elevation band the analysis was computed from. */
  band: z.literal("mid"),
  stormWindows: z.array(StormWindowSchema),
  windLoading: z.array(WindLoadingIndicatorSchema),
  tripScore: TripScoreSchema,
});
export type StormAnalysis = z.infer<typeof StormAnalysisSchema>;
