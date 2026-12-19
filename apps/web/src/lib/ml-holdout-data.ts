import type { BadgeVariant } from "@/components/ui/badge";
import { CIRQUE_BENCHMARKS } from "@cirque/contracts";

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
  bestMetric: "mae" | "crps" | "both" | "coverage" | null;
}

export const ML_HOLDOUT_LEADERBOARD: ReadonlyArray<MlHoldoutEntry> = [
  {
    id: "pytorch-quantile-mlp",
    modelName: `${CIRQUE_BENCHMARKS.conus2026Unseen.model} (Mondrian, ${CIRQUE_BENCHMARKS.conus2026Unseen.stations}-Stn 2025–26)`,
    tag: "Best MAE & CRPS",
    tagVariant: "glacier",
    maeCm: CIRQUE_BENCHMARKS.conus2026Unseen.maeCm,
    crpsCm: CIRQUE_BENCHMARKS.conus2026Unseen.crpsCm,
    coverage80Pct: Number((CIRQUE_BENCHMARKS.conus2026Unseen.coverage80pct * 100).toFixed(1)),
    brier12In: 0.0214,
    bestMetric: "both",
  },
  {
    id: "catboost-multiquantile",
    modelName: "Cirque CatBoost MultiQuantile (18-feat)",
    tag: "Tree Ensemble",
    tagVariant: "secondary",
    maeCm: 4.43,
    crpsCm: 3.33,
    coverage80Pct: 97.3,
    brier12In: 0.0256,
    bestMetric: null,
  },
  {
    id: "global-quantile-mlp",
    modelName: `${CIRQUE_BENCHMARKS.globalV4.model} (ARCO-ERA5, ${CIRQUE_BENCHMARKS.globalV4.stations}-Stn)`,
    tag: "Global 5-Region",
    tagVariant: "glacier",
    maeCm: CIRQUE_BENCHMARKS.globalV4.maeCm,
    crpsCm: CIRQUE_BENCHMARKS.globalV4.crpsCm,
    coverage80Pct: Number((CIRQUE_BENCHMARKS.globalV4.coverage80pct * 100).toFixed(1)),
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
