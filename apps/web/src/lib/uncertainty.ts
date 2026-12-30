import { type UnitSystem, formatSnow } from "@/lib/units";
import type { ModelBreakdown, SnowRange } from "@cirque/contracts";

export type ConfidenceTier = "high" | "moderate" | "low";

export interface SnowUncertaintySummary {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  spreadCm: number;
  confidenceTier: ConfidenceTier;
  confidenceLabel: string;
  prob6InPct: number;
  prob12InPct: number;
  modelDivergenceNote: string | null;
}

const SIX_INCHES_CM = 15.24;
const TWELVE_INCHES_CM = 30.48;
const MODEL_DIVERGENCE_THRESHOLD_CM = 8;

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function estimateExceedanceProbability(
  threshold: number,
  p10: number,
  p50: number,
  p90: number,
): number {
  if (!Number.isFinite(threshold) || !Number.isFinite(p50)) return 0;
  const safeP50 = Math.max(0, p50);
  const safeP10 = Number.isFinite(p10) ? clamp(p10, 0, safeP50) : safeP50;
  const safeP90 = Number.isFinite(p90) ? Math.max(safeP50, p90) : safeP50;

  if (threshold <= 0) return 1;
  if (safeP90 <= 0) return 0;

  if (threshold <= safeP10) {
    if (threshold === safeP10) return 0.9;
    const lowerScale = Math.max(2, safeP50 - safeP10);
    return clamp(1 - 0.1 * Math.exp(-(safeP10 - threshold) / lowerScale), 0.9, 1);
  }
  if (threshold <= safeP50) {
    const span = safeP50 - safeP10;
    if (span <= 1e-9) return 0.5;
    return clamp(0.9 - 0.4 * ((threshold - safeP10) / span), 0.5, 0.9);
  }
  if (threshold <= safeP90) {
    const span = safeP90 - safeP50;
    if (span <= 1e-9) return 0.1;
    return clamp(0.5 - 0.4 * ((threshold - safeP50) / span), 0.1, 0.5);
  }
  const upperScale = Math.max(2, safeP90 - safeP50);
  return clamp(0.1 * Math.exp(-(threshold - safeP90) / upperScale), 0, 0.1);
}

export function summarizeSnowUncertainty(
  range: SnowRange,
  modelAgreementPct: number,
  models?: readonly ModelBreakdown[],
  unit: UnitSystem = "metric",
): SnowUncertaintySummary {
  const p50Cm = Number.isFinite(range.p50Cm) ? Math.max(0, range.p50Cm) : 0;
  const p10Cm = Number.isFinite(range.p10Cm) ? clamp(range.p10Cm, 0, p50Cm) : p50Cm;
  const p90Cm = Number.isFinite(range.p90Cm) ? Math.max(p50Cm, range.p90Cm) : p50Cm;
  const spreadCm = Math.round(Math.max(0, p90Cm - p10Cm) * 10) / 10;
  const agreement = Number.isFinite(modelAgreementPct) ? modelAgreementPct : 0;

  let confidenceTier: ConfidenceTier;
  if ((agreement >= 75 && spreadCm <= 12) || (p50Cm < 2 && spreadCm <= 5 && agreement >= 60)) {
    confidenceTier = "high";
  } else if (agreement >= 55 && spreadCm <= 25) {
    confidenceTier = "moderate";
  } else {
    confidenceTier = "low";
  }

  const confidenceLabel =
    confidenceTier === "high"
      ? "High confidence"
      : confidenceTier === "moderate"
        ? "Moderate spread"
        : "Wide spread";

  const prob6InPct = Math.round(
    estimateExceedanceProbability(SIX_INCHES_CM, p10Cm, p50Cm, p90Cm) * 100,
  );
  const prob12InPct = Math.round(
    estimateExceedanceProbability(TWELVE_INCHES_CM, p10Cm, p50Cm, p90Cm) * 100,
  );

  let modelDivergenceNote: string | null = null;
  if (models && models.length >= 2) {
    let minModel = models[0]!;
    let maxModel = models[0]!;
    for (const model of models) {
      if (model.snow24hCm < minModel.snow24hCm) minModel = model;
      if (model.snow24hCm > maxModel.snow24hCm) maxModel = model;
    }
    if (maxModel.snow24hCm - minModel.snow24hCm >= MODEL_DIVERGENCE_THRESHOLD_CM) {
      modelDivergenceNote = `${maxModel.displayName} ${formatSnow(maxModel.snow24hCm, unit)} vs ${minModel.displayName} ${formatSnow(minModel.snow24hCm, unit)}`;
    }
  }

  return {
    p10Cm,
    p50Cm,
    p90Cm,
    spreadCm,
    confidenceTier,
    confidenceLabel,
    prob6InPct,
    prob12InPct,
    modelDivergenceNote,
  };
}
