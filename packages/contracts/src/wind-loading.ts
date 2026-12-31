import { z } from "zod";

export const WindLoadingRiskSchema = z.enum(["low", "moderate", "high"]);
export type WindLoadingRisk = z.infer<typeof WindLoadingRiskSchema>;

/**
 * A run of snowing hours with sustained wind strong enough to load slopes.
 * Produced by `assessWindLoading` in `@cirque/weather-core`.
 */
export const WindLoadingIndicatorSchema = z.object({
  startTime: z.string(),
  endTime: z.string(),
  durationHours: z.number().int().min(1),
  /** Snowfall (cm) that fell while the wind was at/above the loading threshold. */
  loadingSnowCm: z.number().finite().min(0),
  peakWindKph: z.number().finite().min(0),
  peakWindGustKph: z.number().finite().min(0),
  meanSlr: z.number().finite().min(0),
  risk: WindLoadingRiskSchema,
});
export type WindLoadingIndicator = z.infer<typeof WindLoadingIndicatorSchema>;

/**
 * A 0–10 score for a trip over an hourly series, built from the deepest
 * storm window, its SLR, peak gusts, and wind-loading risk. Produced by
 * `scoreTrip` in `@cirque/weather-core`.
 */
export const TripScoreSchema = z.object({
  score: z.number().finite().min(0).max(10),
  windowStartTime: z.string().nullable(),
  windowEndTime: z.string().nullable(),
  isMultiDay: z.boolean(),
  totalSnowCm: z.number().finite().min(0),
  meanSlr: z.number().finite().min(0),
  /** Mean `scoreSnowQuality` over the window's hours (0 when there is no window). */
  snowQualityScore: z.number().finite().min(0).max(10),
  peakWindGustKph: z.number().finite().min(0),
  avalancheRisk: WindLoadingRiskSchema,
});
export type TripScore = z.infer<typeof TripScoreSchema>;
