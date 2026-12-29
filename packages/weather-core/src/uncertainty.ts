import type { ModelBreakdown, SnowRange } from "@cirque/contracts";
import { estimateExceedanceProbability } from "./backtest";
import { roundTo } from "./physics";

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

/**
 * Classifies calibrated `p10–p90` interval spread and multi-model agreement into an
 * actionable confidence tier, plus exceedance probabilities for 6" and 12" powder days.
 */
export function summarizeSnowUncertainty(
  range: SnowRange,
  modelAgreementPct: number,
  models?: readonly ModelBreakdown[],
): SnowUncertaintySummary {
  const p50Cm = Number.isFinite(range.p50Cm) ? Math.max(0, range.p50Cm) : 0;
  const p10Cm = Number.isFinite(range.p10Cm) ? Math.max(0, Math.min(range.p10Cm, p50Cm)) : p50Cm;
  const p90Cm = Number.isFinite(range.p90Cm) ? Math.max(p50Cm, range.p90Cm) : p50Cm;
  const spreadCm = roundTo(Math.max(0, p90Cm - p10Cm), 1);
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

  const prob6InPct = Math.round(estimateExceedanceProbability(SIX_INCHES_CM, p10Cm, p50Cm, p90Cm) * 100);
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
      modelDivergenceNote = `${maxModel.displayName} ${roundTo(maxModel.snow24hCm, 0)} cm vs ${minModel.displayName} ${roundTo(minModel.snow24hCm, 0)} cm`;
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
