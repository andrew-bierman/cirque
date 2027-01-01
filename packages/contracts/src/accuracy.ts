import { z } from "zod";

export const ModelMetricSchema = z.object({
  modelId: z.string(),
  displayName: z.string(),
  category: z.enum(["cirque_ml", "nwp_global", "nwp_regional", "nws_blend", "baseline"]),
  maeCm: z.number().min(0),
  rmseCm: z.number().min(0),
  biasCm: z.number(),
  slrMae: z.number().min(0),
  brierScore15cm: z.number().min(0).max(1),
  skillScoreVsRaw: z.number(),
  sampleCount: z.number().int().min(0),
});
export type ModelMetric = z.infer<typeof ModelMetricSchema>;

export const HorizonAccuracySchema = z.object({
  horizonHours: z.number().int().positive(),
  cirqueMaeCm: z.number().min(0),
  rawNwpMaeCm: z.number().min(0),
  nwsMaeCm: z.number().min(0),
  improvementPct: z.number(),
});
export type HorizonAccuracy = z.infer<typeof HorizonAccuracySchema>;

export const AccuracyScorecardSchema = z.object({
  benchmarkName: z.string(),
  powderBenchCompatible: z.boolean(),
  evaluationPeriod: z.string(),
  referenceStation: z.string(),
  region: z.string(),
  updatedAt: z.string(),
  models: z.array(ModelMetricSchema),
  horizons: z.array(HorizonAccuracySchema),
  notes: z.array(z.string()),
});
export type AccuracyScorecard = z.infer<typeof AccuracyScorecardSchema>;

export const LiveModelVerificationSchema = z.object({
  modelId: z.string(),
  displayName: z.string(),
  sampleCount: z.number().int().min(0),
  maeCm: z.number().min(0),
  crpsCm: z.number().min(0),
  /** Share of `coverageSampleCount` windows that landed in range. */
  coverage80pct: z.number().min(0).max(1).nullable(),
  /** Windows where a station measured new snow; a zero or model-estimate reading grades nothing. */
  coverageSampleCount: z.number().int().min(0).optional(),
  brier12in: z.number().min(0).max(1),
});
export type LiveModelVerification = z.infer<typeof LiveModelVerificationSchema>;

export const LiveVerificationBreakdownSchema = z.object({
  key: z.string(),
  label: z.string(),
  sampleCount: z.number().int().min(0),
  maeCm: z.number().min(0),
  crpsCm: z.number().min(0),
  coverage80pct: z.number().min(0).max(1).nullable(),
  brier12in: z.number().min(0).max(1),
});
export type LiveVerificationBreakdown = z.infer<typeof LiveVerificationBreakdownSchema>;

export const CIRQUE_MODEL_ID = "cirque-3.0";
export const CIRQUE_MODEL_DISPLAY_NAME = "Cirque-3.0";
export const CIRQUE_CONUS_MODEL_ID = "cirque-3.0-conus";
export const CIRQUE_GLOBAL_MODEL_ID = "cirque-3.0-global";
export const CIRQUE_HEALTH_MODEL_VERSION = `${CIRQUE_CONUS_MODEL_ID} / ${CIRQUE_GLOBAL_MODEL_ID}`;

export const LiveVerificationSummarySchema = z.object({
  sampleCount: z.number().int().min(0),
  lastVerifiedAt: z.string().nullable(),
  source: z.enum(["d1", "empty"]),
  models: z.array(LiveModelVerificationSchema),
  regions: z.array(LiveVerificationBreakdownSchema).optional(),
  edgeModels: z.array(LiveVerificationBreakdownSchema).optional(),
});
export type LiveVerificationSummary = z.infer<typeof LiveVerificationSummarySchema>;
