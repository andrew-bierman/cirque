import type { ModelBreakdown } from "@cirque/contracts";

export type ModelHorizonKey = "24h" | "48h" | "7d";
export type ModelSortOrder = "default" | "snow-desc" | "weight-desc";
export type ConsensusTightness = "tight" | "moderate" | "wide";

export interface ModelSpreadSummaryData {
  minCm: number;
  maxCm: number;
  spreadCm: number;
  consensusCm: number;
  tightness: ConsensusTightness;
  bullishModelId: string | null;
  conservativeModelId: string | null;
  bullishModel: { displayName: string; shortName: string; valueCm: number; deltaCm: number } | null;
  conservativeModel: {
    displayName: string;
    shortName: string;
    valueCm: number;
    deltaCm: number;
  } | null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function isConsensusModel(model: ModelBreakdown): boolean {
  return model.modelId.includes("cirque");
}

export function shortenModelName(model: ModelBreakdown): string {
  if (isConsensusModel(model)) {
    return "Cirque ML";
  }
  return model.displayName.replace(/^NOAA\s+/i, "");
}

export function getModelHorizonCm(model: ModelBreakdown, horizon: ModelHorizonKey): number {
  if (horizon === "24h") return model.snow24hCm;
  if (horizon === "48h") return model.snow48hCm;
  return model.snow7dCm;
}

export function classifyConsensusTightness(
  spreadCm: number,
  maxCm: number,
): ConsensusTightness {
  if (maxCm < 2 || spreadCm <= 3) return "tight";
  const ratio = spreadCm / Math.max(1, maxCm);
  if (ratio <= 0.3) return "tight";
  if (ratio <= 0.6) return "moderate";
  return "wide";
}

/**
 * Summarizes ensemble spread, agreement tightness, and bullish/conservative NWP outliers.
 */
export function summarizeModelSpread(
  models: readonly ModelBreakdown[],
  horizon: ModelHorizonKey,
): ModelSpreadSummaryData {
  if (models.length === 0) {
    return {
      minCm: 0,
      maxCm: 0,
      spreadCm: 0,
      consensusCm: 0,
      tightness: "tight",
      bullishModelId: null,
      conservativeModelId: null,
      bullishModel: null,
      conservativeModel: null,
    };
  }

  const consensus = models.find(isConsensusModel) ?? models[0]!;
  const consensusCm = getModelHorizonCm(consensus, horizon);

  let minCm = Number.POSITIVE_INFINITY;
  let maxCm = Number.NEGATIVE_INFINITY;
  let bullish: ModelBreakdown | null = null;
  let bullishCm = Number.NEGATIVE_INFINITY;
  let conservative: ModelBreakdown | null = null;
  let conservativeCm = Number.POSITIVE_INFINITY;

  for (const model of models) {
    const val = getModelHorizonCm(model, horizon);
    if (val < minCm) minCm = val;
    if (val > maxCm) maxCm = val;

    if (!isConsensusModel(model)) {
      if (val > bullishCm) {
        bullishCm = val;
        bullish = model;
      }
      if (val < conservativeCm) {
        conservativeCm = val;
        conservative = model;
      }
    }
  }

  const spreadCm = Math.max(0, maxCm - minCm);
  const hasDistinctOutliers =
    bullish !== null &&
    conservative !== null &&
    bullish.modelId !== conservative.modelId &&
    bullishCm - conservativeCm > 0.2;

  return {
    minCm: round1(minCm),
    maxCm: round1(maxCm),
    spreadCm: round1(spreadCm),
    consensusCm: round1(consensusCm),
    tightness: classifyConsensusTightness(spreadCm, maxCm),
    bullishModelId: hasDistinctOutliers && bullish ? bullish.modelId : null,
    conservativeModelId: hasDistinctOutliers && conservative ? conservative.modelId : null,
    bullishModel: hasDistinctOutliers && bullish
      ? {
          displayName: bullish.displayName,
          shortName: shortenModelName(bullish),
          valueCm: round1(bullishCm),
          deltaCm: round1(bullishCm - consensusCm),
        }
      : null,
    conservativeModel: hasDistinctOutliers && conservative
      ? {
          displayName: conservative.displayName,
          shortName: shortenModelName(conservative),
          valueCm: round1(conservativeCm),
          deltaCm: round1(conservativeCm - consensusCm),
        }
      : null,
  };
}

/**
 * Sorts model breakdown rows while keeping the Cirque ML ensemble anchored first.
 */
export function sortModelBreakdown(
  models: readonly ModelBreakdown[],
  horizon: ModelHorizonKey,
  order: ModelSortOrder,
): ModelBreakdown[] {
  if (order === "default" || models.length <= 1) {
    return [...models];
  }
  return [...models].sort((a, b) => {
    const aCons = isConsensusModel(a) ? 0 : 1;
    const bCons = isConsensusModel(b) ? 0 : 1;
    if (aCons !== bCons) return aCons - bCons;
    if (order === "snow-desc") {
      const diff = getModelHorizonCm(b, horizon) - getModelHorizonCm(a, horizon);
      if (Math.abs(diff) > 0.01) return diff;
    }
    return b.weight - a.weight;
  });
}
