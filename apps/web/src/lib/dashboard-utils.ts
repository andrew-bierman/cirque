import type { CompareResortItem } from "@cirque/contracts";

export type DashboardSortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";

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
