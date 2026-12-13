import { type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { UnitSystem } from "@/lib/units";
import { type CompareResortItem, getResortBySlug } from "@cirque/contracts";

export type RegionFilter = "all" | ContinentKey | "saved";
export type PowderThreshold = "all" | "6in" | "12in";

export const POWDER_THRESHOLD_OPTIONS: ReadonlyArray<{
  key: PowderThreshold;
  minSnow48hCm: number;
  imperialLabel: string;
  metricLabel: string;
}> = [
  { key: "all", minSnow48hCm: 0, imperialLabel: "All", metricLabel: "All" },
  { key: "6in", minSnow48hCm: 15, imperialLabel: '6"+', metricLabel: "15cm+" },
  { key: "12in", minSnow48hCm: 30, imperialLabel: '12"+', metricLabel: "30cm+" },
];

export function getPowderThresholdLabel(
  option: (typeof POWDER_THRESHOLD_OPTIONS)[number],
  unit: UnitSystem,
): string {
  return unit === "imperial" ? option.imperialLabel : option.metricLabel;
}

export function filterCompareItems(
  items: CompareResortItem[],
  regionFilter: RegionFilter,
  powderThreshold: PowderThreshold,
  savedCuratedSlugs: ReadonlySet<string>,
): CompareResortItem[] {
  const minSnow48hCm =
    POWDER_THRESHOLD_OPTIONS.find((opt) => opt.key === powderThreshold)?.minSnow48hCm ?? 0;

  return items.filter((item) => {
    if (minSnow48hCm > 0 && item.snow48h.p50Cm < minSnow48hCm) {
      return false;
    }
    if (regionFilter === "all") {
      return true;
    }
    if (regionFilter === "saved") {
      return savedCuratedSlugs.has(item.slug);
    }
    const latitude = getResortBySlug(item.slug)?.latitude ?? 0;
    return getContinentForResort({ country: item.country, latitude }) === regionFilter;
  });
}
