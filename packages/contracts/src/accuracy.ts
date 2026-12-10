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
