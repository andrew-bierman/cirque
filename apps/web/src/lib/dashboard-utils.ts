import { type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { CompareResortItem } from "@cirque/contracts";

export type DashboardSortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";
export type DashboardContinentFilter = "all" | ContinentKey;

export const DASHBOARD_STORM_THRESHOLD_CM = 15;

export interface DashboardFilterCriteria {
  query: string;
  continent: DashboardContinentFilter;
  stormsOnly: boolean;
}

export function hasActiveDashboardFilters(criteria: DashboardFilterCriteria): boolean {
  return (
    criteria.query.trim().length > 0 ||
    criteria.continent !== "all" ||
    criteria.stormsOnly
  );
}

export function countActiveStormResorts(items: readonly CompareResortItem[]): number {
  let count = 0;
  for (const item of items) {
    if (Number.isFinite(item.snow48h.p50Cm) && item.snow48h.p50Cm >= DASHBOARD_STORM_THRESHOLD_CM) {
      count += 1;
    }
  }
  return count;
}

export function filterDashboardResorts(
  items: readonly CompareResortItem[],
  criteria: DashboardFilterCriteria,
): CompareResortItem[] {
  const needle = criteria.query.trim().toLowerCase();
  if (!needle && criteria.continent === "all" && !criteria.stormsOnly) {
    return [...items];
  }

  return items.filter((item) => {
    if (criteria.stormsOnly && item.snow48h.p50Cm < DASHBOARD_STORM_THRESHOLD_CM) {
      return false;
    }
    if (
      criteria.continent !== "all" &&
      getContinentForResort({ country: item.country }) !== criteria.continent
    ) {
      return false;
    }
    if (needle) {
      const hay = `${item.name} ${item.region} ${item.country} ${item.slug}`.toLowerCase();
      if (!hay.includes(needle)) {
        return false;
      }
    }
    return true;
  });
}

export function sortDashboardResorts(
  items: CompareResortItem[],
  sortBy: DashboardSortKey,
): CompareResortItem[] {
  return [...items].sort((a, b) => {
    if (sortBy === "snow24h") {
      return b.snow24h.p50Cm - a.snow24h.p50Cm || b.powderScore - a.powderScore;
    }
    if (sortBy === "snow7d") {
      return b.snow7d.p50Cm - a.snow7d.p50Cm || b.powderScore - a.powderScore;
    }
    if (sortBy === "powderScore") {
      return b.powderScore - a.powderScore || b.snow48h.p50Cm - a.snow48h.p50Cm;
    }
    return b.snow48h.p50Cm - a.snow48h.p50Cm || b.powderScore - a.powderScore;
  });
}

export function mergeDashboardResorts(
  leaders: readonly CompareResortItem[],
  compareItems: readonly CompareResortItem[],
): CompareResortItem[] {
  const bySlug = new Map<string, CompareResortItem>();
  for (const item of leaders) {
    bySlug.set(item.slug, item);
  }
  for (const item of compareItems) {
    bySlug.set(item.slug, item);
  }
  return Array.from(bySlug.values());
}
