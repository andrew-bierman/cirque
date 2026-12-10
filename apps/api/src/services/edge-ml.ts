import { z } from "zod";
import { clamp, computeSnowFraction, computeWetBulbTempC, roundTo } from "../pipeline/physics";

export const EDGE_MODEL_V3_R2_KEY = "models/edge_model_v3.json";

const QUANTILE_Z90 = 1.2816;
const SLR_REL_UNCERTAINTY = 0.12;

export const EdgeModelV3WeightsSchema = z.object({
  version: z.string().min(1),
  sweBiasSlope: z.number().finite().positive(),
  sweSpreadScale: z.number().finite().positive(),
  slrBase: z.number().finite().positive(),
  slrDgzBoost: z.number().finite().min(0),
  slrWindPenalty: z.number().finite().min(0),
  slrLakeEffectBoost: z.number().finite().min(0),
  windwardOrographicGain: z.number().finite().min(0),
});

/**
 * Portable JSON-serializable weights matching `apps/engine`'s `EdgeModelV3`.
 */
export interface EdgeModelV3Weights {
  version: string;
  sweBiasSlope: number;
  sweSpreadScale: number;
  slrBase: number;
  slrDgzBoost: number;
  slrWindPenalty: number;
  slrLakeEffectBoost: number;
  windwardOrographicGain: number;
}

export const DEFAULT_EDGE_MODEL_V3: EdgeModelV3Weights = {
  version: "edge-ml-v3",
  sweBiasSlope: 1.04,
  sweSpreadScale: 1.15,
  slrBase: 9.2,
  slrDgzBoost: 5.8,
  slrWindPenalty: 0.09,
  slrLakeEffectBoost: 2.4,
  windwardOrographicGain: 0.18,
};

/**
 * Runtime type guard validating an unknown payload against `EdgeModelV3Weights`.
 */
export function isEdgeModelV3Weights(value: unknown): value is EdgeModelV3Weights {
  return EdgeModelV3WeightsSchema.safeParse(value).success;
}

export interface EdgeModelV3Input {
  precipMm: number;
  precipSpreadMm?: number;
  tempC: number;
  rhPct?: number;
  windKph?: number;
  windDirDeg?: number;
  aspectDeg?: number;
  elevationM?: number;
  horizonHours?: number;
  dgzProximity?: number;
  lakeEffectIndex?: number | boolean;
  snowFraction?: number;
}

export interface EdgeModelV3Output {
  sweP10Mm: number;
  sweP50Mm: number;
  sweP90Mm: number;
  slrP50: number;
  snowP10Cm: number;
  snowP50Cm: number;
  snowP90Cm: number;
}

/**
 * Loads `EdgeModelV3Weights` from R2 (`models/edge_model_v3.json`) with safe fallback
 * to `DEFAULT_EDGE_MODEL_V3` when R2 is unbound, missing the artifact, or invalid.
 */
export async function loadEdgeModelV3(bucket?: R2Bucket): Promise<EdgeModelV3Weights> {
  if (!bucket) {
    return DEFAULT_EDGE_MODEL_V3;
  }

  try {
    const obj = await bucket.get(EDGE_MODEL_V3_R2_KEY);
    if (!obj) {
      return DEFAULT_EDGE_MODEL_V3;
    }

    const raw: unknown = await obj.json();
    const parsed = EdgeModelV3WeightsSchema.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_EDGE_MODEL_V3;
  } catch {
    return DEFAULT_EDGE_MODEL_V3;
  }
}

/**
 * Evaluates calibrated SWE quantiles, snow-to-liquid ratio, and monotonic snow quantiles
 * in pure TypeScript for sub-5ms Cloudflare Worker execution.
 */
export function evaluateEdgeModelV3(
  input: EdgeModelV3Input,
  weights: EdgeModelV3Weights = DEFAULT_EDGE_MODEL_V3,
): EdgeModelV3Output {
  const rawPrecipMm = Number.isFinite(input.precipMm) ? Math.max(0, input.precipMm) : 0;
  const rhPct = clamp(input.rhPct ?? 80, 10, 100);
  const windKph = Math.max(0, input.windKph ?? 15);
  const elevationM = input.elevationM ?? 2500;
  const horizonHours = Math.max(1, input.horizonHours ?? 24);

  let windwardFactor = 1.0;
  if (
    input.windDirDeg !== undefined &&
    input.aspectDeg !== undefined &&
    Number.isFinite(input.windDirDeg) &&
    Number.isFinite(input.aspectDeg)
  ) {
    const alignment = Math.cos(((input.windDirDeg - input.aspectDeg) * Math.PI) / 180);
    windwardFactor = 1 + weights.windwardOrographicGain * Math.max(0, alignment);
  }

  const sweP50Mm = roundTo(Math.max(0, rawPrecipMm * weights.sweBiasSlope * windwardFactor), 3);

  let sweP10Mm = 0;
  let sweP90Mm = 0;
  if (sweP50Mm > 0) {
    const horizonInflation = 1 + 0.1 * Math.min(5, Math.max(0, (horizonHours - 24) / 24));
    const minRelSigma = sweP50Mm * 0.18;
    const modelSigma =
      Math.max(0, input.precipSpreadMm ?? 0) * weights.sweSpreadScale * horizonInflation;
    const sigmaMm = Math.max(minRelSigma, modelSigma);

    sweP10Mm = roundTo(Math.max(0, Math.min(sweP50Mm, sweP50Mm - QUANTILE_Z90 * sigmaMm)), 3);
    sweP90Mm = roundTo(Math.max(sweP50Mm, sweP50Mm + QUANTILE_Z90 * sigmaMm), 3);
  }

  const snowFraction =
    input.snowFraction !== undefined
      ? clamp(input.snowFraction, 0, 1)
      : computeSnowFraction(computeWetBulbTempC(input.tempC, rhPct));

  if (sweP50Mm <= 0 || snowFraction <= 0.05) {
    return {
      sweP10Mm,
      sweP50Mm,
      sweP90Mm,
      slrP50: 0,
      snowP10Cm: 0,
      snowP50Cm: 0,
      snowP90Cm: 0,
    };
  }

  const moistureFactor = clamp((rhPct - 55) / 35, 0.2, 1.0);
  const dgzProximity =
    input.dgzProximity !== undefined
      ? clamp(input.dgzProximity, 0, 1)
      : Math.exp(-(((input.tempC + 14.0) / 4.5) ** 2)) * moistureFactor;

  const lakeFactor =
    typeof input.lakeEffectIndex === "boolean"
      ? input.lakeEffectIndex
        ? 1
        : 0
      : clamp(input.lakeEffectIndex ?? 0, 0, 1);

  const windCompaction = Math.max(0, windKph - 18.0) * (1 + Math.max(0, -input.tempC) / 20);
  const coldAdj = -0.1 * Math.min(0, Math.max(-18, input.tempC));
  const elevAdj = 0.45 * (elevationM / 1000 - 2.0);

  const rawSlr =
    weights.slrBase +
    weights.slrDgzBoost * dgzProximity +
    weights.slrLakeEffectBoost * lakeFactor +
    coldAdj +
    elevAdj -
    weights.slrWindPenalty * windCompaction;

  const slrP50 = roundTo(clamp(rawSlr * (0.45 + 0.55 * snowFraction), 4.0, 24.0), 2);

  // 1 mm SWE = 0.1 cm liquid depth * SLR * snowFraction
  const snowP50Cm = roundTo(Math.max(0, (sweP50Mm * slrP50 * snowFraction) / 10), 2);
  const snowP10Raw = (sweP10Mm * slrP50 * (1 - SLR_REL_UNCERTAINTY) * snowFraction) / 10;
  const snowP90Raw = (sweP90Mm * slrP50 * (1 + SLR_REL_UNCERTAINTY) * snowFraction) / 10;

  const snowP10Cm = roundTo(Math.max(0, Math.min(snowP50Cm, snowP10Raw)), 2);
  const snowP90Cm = roundTo(Math.max(snowP50Cm, snowP90Raw), 2);

  return {
    sweP10Mm,
    sweP50Mm,
    sweP90Mm,
    slrP50,
    snowP10Cm,
    snowP50Cm,
    snowP90Cm,
  };
}
