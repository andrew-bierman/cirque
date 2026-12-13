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
    modelName: "Cirque Distilled Quantile MLP v4 (CONUS 487-Stn)",
    tag: "Best CRPS",
    tagVariant: "glacier",
    maeCm: 4.13,
    crpsCm: 2.61,
    coverage80Pct: 80.8,
    brier12In: 0.0214,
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
    id: "global-quantile-mlp",
    modelName: "Cirque Global Quantile MLP v6 (24h, 5-Region)",
    tag: "Global 5-Region",
    tagVariant: "glacier",
    maeCm: 5.04,
    crpsCm: 3.46,
    coverage80Pct: 79.5,
    brier12In: 0.0328,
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
