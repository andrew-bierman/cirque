import { z } from "zod";
import { ElevationBandKeySchema } from "./resort";

// Every number on the wire is `.finite()`: JSON cannot carry NaN or ±Infinity, so one would reach
// clients as `null` in a field they decode as a number. A forecast that breaks this is rejected
// here and answered as unavailable instead of being served with holes in it.

export const SeasonModeSchema = z.enum(["winter", "summer"]);
export type SeasonMode = z.infer<typeof SeasonModeSchema>;

export const LightningRiskSchema = z.enum(["low", "moderate", "high"]);
export type LightningRisk = z.infer<typeof LightningRiskSchema>;

export const TrailConditionSchema = z.enum([
  "Dry Alpine",
  "Wet / Muddy",
  "High-Alpine Snowpack",
  "Stormy",
]);
export type TrailCondition = z.infer<typeof TrailConditionSchema>;

export const SummerMetricsSchema = z.object({
  trailScore: z.number().finite().min(0).max(10),
  lightningRisk: LightningRiskSchema,
  convectiveWindow: z.string(),
  trailCondition: TrailConditionSchema,
  precip24hMm: z.number().finite().min(0),
  peakGust24hKph: z.number().finite().min(0),
});
export type SummerMetrics = z.infer<typeof SummerMetricsSchema>;

export const SnowQualitySchema = z.enum([
  "blower",
  "dry_powder",
  "packed_powder",
  "wet_heavy",
  "wind_affected",
  "mixed_rain_snow",
  "dry",
]);
export type SnowQuality = z.infer<typeof SnowQualitySchema>;

export const SnowRangeSchema = z.object({
  p10Cm: z.number().finite().min(0),
  p50Cm: z.number().finite().min(0),
  p90Cm: z.number().finite().min(0),
});
export type SnowRange = z.infer<typeof SnowRangeSchema>;

export const HourlyPointSchema = z.object({
  time: z.string(),
  tempC: z.number().finite(),
  apparentTempC: z.number().finite(),
  precipMm: z.number().finite().min(0),
  snowfallCm: z.number().finite().min(0),
  snowP10Cm: z.number().finite().min(0),
  snowP90Cm: z.number().finite().min(0),
  slr: z.number().finite().min(0),
  windKph: z.number().finite().min(0),
  windGustKph: z.number().finite().min(0),
  windDirDeg: z.number().finite().min(0).max(360),
  freezingLevelM: z.number().finite(),
  snowLineM: z.number().finite(),
  precipProbPct: z.number().finite().min(0).max(100),
  cloudCoverPct: z.number().finite().min(0).max(100),
  visibilityM: z.number().finite().min(0),
  snowQuality: SnowQualitySchema,
});
export type HourlyPoint = z.infer<typeof HourlyPointSchema>;

export const DailySummarySchema = z.object({
  date: z.string(),
  dayName: z.string(),
  snow: SnowRangeSchema,
  overnightSnowCm: z.number().finite().min(0),
  daytimeSnowCm: z.number().finite().min(0),
  precipMm: z.number().finite().min(0),
  tempMinC: z.number().finite(),
  tempMaxC: z.number().finite(),
  windMaxKph: z.number().finite().min(0),
  gustMaxKph: z.number().finite().min(0),
  avgSlr: z.number().finite().min(0),
  snowLineMinM: z.number().finite(),
  snowLineMaxM: z.number().finite(),
  snowQuality: SnowQualitySchema,
  confidencePct: z.number().finite().min(0).max(100),
  powderScore: z.number().finite().min(0).max(10),
  summary: z.string(),
});
export type DailySummary = z.infer<typeof DailySummarySchema>;

export const ModelBreakdownSchema = z.object({
  modelId: z.string(),
  displayName: z.string(),
  provider: z.string(),
  resolutionKm: z.number().finite(),
  weight: z.number().finite().min(0).max(1),
  snow24hCm: z.number().finite().min(0),
  snow48hCm: z.number().finite().min(0),
  snow7dCm: z.number().finite().min(0),
  initializedAt: z.string(),
});
export type ModelBreakdown = z.infer<typeof ModelBreakdownSchema>;

export const StormBriefingSchema = z.object({
  headline: z.string(),
  powderDayAlert: z.boolean(),
  bestWindow: z.string(),
  snowQualityNote: z.string(),
  windHoldRisk: z.enum(["low", "moderate", "high"]),
  modelAgreementPct: z.number().finite().min(0).max(100),
});
export type StormBriefing = z.infer<typeof StormBriefingSchema>;

/**
 * How a forecast reached the caller. `live` and `hit` are current, `stale` is the last real
 * forecast served while models cannot be reached. `fallback` marks made-up weather that older
 * versions stored; it is never served and readers must treat it as missing.
 */
export const ForecastCacheStatusSchema = z.enum(["live", "hit", "stale", "fallback"]);
export type ForecastCacheStatus = z.infer<typeof ForecastCacheStatusSchema>;

export const ProvenanceSchema = z.object({
  generatedAt: z.string(),
  engineVersion: z.string(),
  mlModelVersion: z.string(),
  modelsUsed: z.array(z.string()),
  dataSources: z.array(z.string()),
  cacheStatus: ForecastCacheStatusSchema,
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const HourlyHighlightsSchema = z.object({
  peakSnowHour: z
    .object({
      time: z.string(),
      snowfallCm: z.number().finite().min(0),
      slr: z.number().finite().min(0),
    })
    .nullable(),
  peakGustHour: z
    .object({
      time: z.string(),
      windGustKph: z.number().finite().min(0),
      windKph: z.number().finite().min(0),
    })
    .nullable(),
  minTempC: z.number().finite(),
  maxTempC: z.number().finite(),
  minSnowLineM: z.number().finite().nullable(),
  maxSnowLineM: z.number().finite().nullable(),
  total24hSnowCm: z.number().finite().min(0),
  total72hSnowCm: z.number().finite().min(0),
  total7dSnowCm: z.number().finite().min(0),
});
export type HourlyHighlights = z.infer<typeof HourlyHighlightsSchema>;

export const PowderScoreFactorSchema = z.object({
  key: z.enum(["snowfall", "overnight", "density", "quality", "wind"]),
  label: z.string(),
  /** Points this factor adds, or takes away when negative. */
  points: z.number().finite(),
  /** Most points this factor can add. 0 for factors that only take points away. */
  maxPoints: z.number().finite().min(0),
});
export type PowderScoreFactor = z.infer<typeof PowderScoreFactorSchema>;

/** Why a powder score is what it is. `summary` has no units, so clients can show it as is. */
export const PowderScoreBreakdownSchema = z.object({
  summary: z.string(),
  factors: z.array(PowderScoreFactorSchema),
});
export type PowderScoreBreakdown = z.infer<typeof PowderScoreBreakdownSchema>;

export const BandForecastSchema = z.object({
  band: ElevationBandKeySchema,
  elevationM: z.number().finite(),
  elevationFt: z.number().finite(),
  snowOvernightCm: z.number().finite().min(0),
  snow24h: SnowRangeSchema,
  snow48h: SnowRangeSchema,
  snow7d: SnowRangeSchema,
  currentTempC: z.number().finite(),
  currentWindKph: z.number().finite().min(0),
  avgSlr24h: z.number().finite().min(0),
  snowQuality: SnowQualitySchema,
  powderScore: z.number().finite().min(0).max(10),
  /** Absent from forecasts made by older API versions. */
  powderScoreBreakdown: PowderScoreBreakdownSchema.optional(),
  hourly: z.array(HourlyPointSchema),
  daily: z.array(DailySummarySchema),
  hourlyHighlights: HourlyHighlightsSchema.optional(),
  microclimateNote: z.string().optional(),
  summerMetrics: SummerMetricsSchema.optional(),
});
export type BandForecast = z.infer<typeof BandForecastSchema>;

export const ForecastResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  region: z.string(),
  timezone: z.string(),
  briefing: StormBriefingSchema,
  bands: z.object({
    base: BandForecastSchema,
    mid: BandForecastSchema,
    summit: BandForecastSchema,
  }),
  models: z.array(ModelBreakdownSchema),
  provenance: ProvenanceSchema,
});
export type ForecastResponse = z.infer<typeof ForecastResponseSchema>;

export const CompareResortItemSchema = z.object({
  slug: z.string(),
  name: z.string(),
  region: z.string(),
  country: z.string(),
  midElevationM: z.number().finite(),
  snow24h: SnowRangeSchema,
  snow48h: SnowRangeSchema,
  snow7d: SnowRangeSchema,
  avgSlr24h: z.number().finite(),
  snowQuality: SnowQualitySchema,
  powderScore: z.number().finite(),
  confidencePct: z.number().finite(),
  currentTempC: z.number().finite(),
  windHoldRisk: z.enum(["low", "moderate", "high"]),
  /** When this resort's forecast was made. Absent from older API versions. */
  generatedAt: z.string().optional(),
  /** True when the models could not be reached and this is the last real forecast. */
  stale: z.boolean().optional(),
});
export type CompareResortItem = z.infer<typeof CompareResortItemSchema>;

export const DashboardResponseSchema = z.object({
  generatedAt: z.string(),
  engineVersion: z.string(),
  mlModelVersion: z.string(),
  leaders: z.array(CompareResortItemSchema),
  totalResortsTracked: z.number().int().min(0),
  activeStormCount: z.number().int().min(0),
  maxSnow7dCm: z.number().finite().min(0),
  topResortSlug: z.string().nullable(),
  summaryHeadline: z.string(),
  /**
   * Requested resorts with no current forecast, and requested slugs that match no tracked resort.
   * They are left out of `leaders` and all totals.
   */
  unavailableSlugs: z.array(z.string()).optional(),
});
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

/**
 * Response header on `/v1/compare` naming requested resorts with no current forecast and
 * requested slugs that match no tracked resort.
 */
export const UNAVAILABLE_SLUGS_HEADER = "X-Cirque-Unavailable-Slugs";

/** Body of the 503 sent when there is no real forecast to show. */
export const ForecastUnavailableResponseSchema = z.object({
  error: z.literal("forecast_unavailable"),
  message: z.string(),
  retryAfterSeconds: z.number().int().min(1),
});
export type ForecastUnavailableResponse = z.infer<typeof ForecastUnavailableResponseSchema>;
