import type { BadgeVariant } from "@/components/ui/badge";

export interface MlHoldoutEntry {
  id: string;
  modelName: string;
  tag: string;
  tagVariant: BadgeVariant;
  isBaseline?: boolean;
  maeCm: number;
  crpsCm: number;
  coverage80Pct?: number;
  brier12In?: number;
  bestMetric: "mae" | "crps" | "coverage" | null;
}

export const ML_HOLDOUT_LEADERBOARD: ReadonlyArray<MlHoldoutEntry> = [
  {
    id: "pytorch-quantile-mlp",
    modelName: "Cirque PyTorch Quantile MLP (L4 GPU)",
    tag: "Best CRPS",
    tagVariant: "glacier",
    maeCm: 4.46,
    crpsCm: 2.85,
    coverage80Pct: 80.8,
    brier12In: 0.0266,
    bestMetric: "crps",
  },
  {
    id: "catboost-multiquantile",
    modelName: "Cirque CatBoost MultiQuantile (18-feat)",
    tag: "Best MAE",
    tagVariant: "alpine",
    maeCm: 4.43,
    crpsCm: 3.33,
    coverage80Pct: 97.3,
    brier12In: 0.0256,
    bestMetric: "mae",
  },
  {
    id: "edgemodel-v3",
    modelName: "Cirque EdgeModelV3 (LGBM+Conformal)",
    tag: "Calibrated 80%",
    tagVariant: "glacier",
    maeCm: 5.02,
    crpsCm: 3.52,
    coverage80Pct: 81.1,
    brier12In: 0.0317,
    bestMetric: "coverage",
  },
  {
    id: "hrrr-3km-raw",
    modelName: "NOAA HRRR 3km + Kuchera (raw)",
    tag: "Raw 3km Baseline",
    tagVariant: "outline",
    isBaseline: true,
    maeCm: 7.19,
    crpsCm: 5.76,
    coverage80Pct: 21.6,
    brier12In: 0.0607,
    bestMetric: null,
  },
];
