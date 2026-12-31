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

export function hasActiveDashboardFilters(
  criteria: DashboardFilterCriteria,
): boolean {
  return (
    criteria.query.trim().length > 0 ||
    criteria.continent !== "all" ||
    criteria.stormsOnly
  );
}

export function countActiveStormResorts(
  items: readonly CompareResortItem[],
): number {
  let count = 0;
  for (const item of items) {
    if (
      Number.isFinite(item.snow48h.p50Cm) &&
      item.snow48h.p50Cm >= DASHBOARD_STORM_THRESHOLD_CM
    ) {
      count += 1;
    }
  }
  return count;
}

const dashboardHaystackCache = new WeakMap<object, string>();
const continentByCountryCache = new Map<string, ContinentKey>();

function getCachedDashboardHaystack(item: CompareResortItem): string {
  let hay = dashboardHaystackCache.get(item);
  if (hay === undefined) {
    hay =
      `${item.name} ${item.region} ${item.country} ${item.slug}`.toLowerCase();
    dashboardHaystackCache.set(item, hay);
  }
  return hay;
}

function getCachedContinentByCountry(country: string): ContinentKey {
  let continent = continentByCountryCache.get(country);
  if (continent === undefined) {
    continent = getContinentForResort({ country });
    continentByCountryCache.set(country, continent);
  }
  return continent;
}

function matchesDashboardQuery(
  item: CompareResortItem,
  needle: string,
): boolean {
  return getCachedDashboardHaystack(item).indexOf(needle) !== -1;
}

export function filterDashboardResorts(
  items: readonly CompareResortItem[],
  criteria: DashboardFilterCriteria,
): CompareResortItem[] {
  const needle = criteria.query.trim().toLowerCase();
  if (!needle && criteria.continent === "all" && !criteria.stormsOnly) {
    return [...items];
  }

  const filtered: CompareResortItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      criteria.stormsOnly &&
      (!Number.isFinite(item.snow48h.p50Cm) ||
        item.snow48h.p50Cm < DASHBOARD_STORM_THRESHOLD_CM)
    ) {
      continue;
    }
    if (
      criteria.continent !== "all" &&
      getCachedContinentByCountry(item.country) !== criteria.continent
    ) {
      continue;
    }
    if (needle && !matchesDashboardQuery(item, needle)) {
      continue;
    }
    filtered.push(item);
  }
  return filtered;
}

export function sortDashboardResorts(
  items: CompareResortItem[],
  sortBy: DashboardSortKey,
): CompareResortItem[] {
  if (items.length <= 1) return [...items];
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
