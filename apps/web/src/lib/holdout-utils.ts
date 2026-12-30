import type { MlHoldoutEntry } from "@/lib/ml-holdout-data";

export type HoldoutSortKey = "crps" | "mae" | "coverage";

export const HOLDOUT_SORT_OPTIONS: ReadonlyArray<{ key: HoldoutSortKey; label: string }> = [
  { key: "crps", label: "Best CRPS" },
  { key: "mae", label: "Best MAE" },
  { key: "coverage", label: "Closest to 80% Cov" },
];

/** Sorts holdout leaderboard entries cleanly without mutating the source array. */
export function sortHoldoutLeaderboard(
  entries: readonly MlHoldoutEntry[],
  sortBy: HoldoutSortKey,
): MlHoldoutEntry[] {
  return [...entries].sort((a, b) => {
    if (sortBy === "mae") {
      return a.maeCm - b.maeCm || a.crpsCm - b.crpsCm || a.modelName.localeCompare(b.modelName);
    }
    if (sortBy === "coverage") {
      const distA =
        a.coverage80Pct !== undefined ? Math.abs(a.coverage80Pct - 80) : Number.POSITIVE_INFINITY;
      const distB =
        b.coverage80Pct !== undefined ? Math.abs(b.coverage80Pct - 80) : Number.POSITIVE_INFINITY;
      return distA - distB || a.crpsCm - b.crpsCm || a.modelName.localeCompare(b.modelName);
    }
    return a.crpsCm - b.crpsCm || a.maeCm - b.maeCm || a.modelName.localeCompare(b.modelName);
  });
}

/** Computes a bounded proportional bar width (0–100) relative to the worst error in the table. */
export function computeHoldoutBarWidthPct(valueCm: number, maxCm: number): number {
  if (!Number.isFinite(valueCm) || !Number.isFinite(maxCm) || maxCm <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((valueCm / maxCm) * 100)));
}

/** Computes percentage error reduction relative to the raw NWP baseline (positive = better). */
export function computeBaselineImprovementPct(entryCm: number, baselineCm: number): number | null {
  if (
    !Number.isFinite(entryCm) ||
    !Number.isFinite(baselineCm) ||
    baselineCm <= 0
  ) {
    return null;
  }
  return Math.round(((baselineCm - entryCm) / baselineCm) * 100);
}
