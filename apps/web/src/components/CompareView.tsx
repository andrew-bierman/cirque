import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem } from "@cirque/contracts";
import { ArrowDownUp, Star } from "lucide-react";
import { useMemo, useState } from "react";

export interface CompareViewProps {
  items: CompareResortItem[];
  isLoading: boolean;
  unit: UnitSystem;
  favorites: string[];
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  onToggleFavorite: (slug: string) => void;
}

type SortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";
type RegionFilter = "all" | "wasatch" | "global" | "favorites";

export function CompareView({
  items,
  isLoading,
  unit,
  favorites,
  selectedSlug,
  onSelectResort,
  onToggleFavorite,
}: CompareViewProps) {
  const [sortBy, setSortBy] = useState<SortKey>("powderScore");
  const [regionFilter, setRegionFilter] = useState<RegionFilter>("all");

  const sortedItems = useMemo(() => {
    const filtered = items.filter((item) => {
      if (regionFilter === "wasatch") return item.region === "Utah Wasatch";
      if (regionFilter === "global") return item.region !== "Utah Wasatch";
      if (regionFilter === "favorites") return favorites.includes(item.slug);
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "snow24h") return b.snow24h.p50Cm - a.snow24h.p50Cm;
      if (sortBy === "snow48h") return b.snow48h.p50Cm - a.snow48h.p50Cm;
      if (sortBy === "snow7d") return b.snow7d.p50Cm - a.snow7d.p50Cm;
      return b.powderScore - a.powderScore;
    });
  }, [favorites, items, regionFilter, sortBy]);

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-80" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </CardContent>
      </Card>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Powder Chase Comparison
          </h1>
          <p className="text-sm text-ink-muted">
            Mid-mountain consensus snowfall, crystal density, and wind-hold risk across Utah Wasatch
            &amp; Global mountains
          </p>
        </div>

        <Tabs value={regionFilter} onValueChange={(v) => setRegionFilter(v as RegionFilter)}>
          <TabsList>
            <TabsTrigger
              value="all"
              className="tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              All ({items.length})
            </TabsTrigger>
            <TabsTrigger
              value="wasatch"
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              Wasatch
            </TabsTrigger>
            <TabsTrigger
              value="global"
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              Global
            </TabsTrigger>
            <TabsTrigger
              value="favorites"
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              Favorites
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
          <div>
            <CardTitle>Ranked Resorts</CardTitle>
            <CardDescription>
              Click any mountain to open its full elevation-banded forecast
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
              <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
              Sort:
            </span>
            {(
              [
                ["powderScore", "Powder Score"],
                ["snow24h", "24h Snow"],
                ["snow48h", "48h Snow"],
                ["snow7d", "7d Snow"],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={sortBy === key ? "primary" : "secondary"}
                onClick={() => setSortBy(key)}
                className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
              >
                {label}
              </Button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="px-0 pb-2">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary uppercase tracking-wider">
                  <th className="py-3 pr-2 pl-6">Mountain</th>
                  <th className="px-3 py-3 text-right">24h</th>
                  <th className="px-3 py-3 text-right">48h</th>
                  <th className="px-3 py-3 text-right">7d</th>
                  <th className="px-3 py-3">Quality</th>
                  <th className="px-3 py-3 text-right">SLR</th>
                  <th className="px-3 py-3 text-right">Mid Temp</th>
                  <th className="px-3 py-3 text-right pr-6">Powder Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sortedItems.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-10 text-center text-sm text-ink-muted">
                      No favorite resorts selected yet. Star a resort to track it here.
                    </td>
                  </tr>
                ) : (
                  sortedItems.map((item) => {
                    const isFav = favorites.includes(item.slug);
                    const isSelected = item.slug === selectedSlug;
                    return (
                      <tr
                        key={item.slug}
                        tabIndex={0}
                        onClick={() => onSelectResort(item.slug)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectResort(item.slug);
                          }
                        }}
                        className={cn(
                          "cursor-pointer transition-colors hover:bg-surface-subtle/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-glacier",
                          isSelected && "bg-glacier-soft/35",
                        )}
                      >
                        <td className="py-3.5 pr-2 pl-6">
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              aria-label={
                                isFav ? `Unfavorite ${item.name}` : `Favorite ${item.name}`
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleFavorite(item.slug);
                              }}
                              className="cursor-pointer rounded-lg p-1 text-ink-muted transition-colors hover:bg-surface-subtle hover:text-amber focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
                            >
                              <Star className={cn("h-4 w-4", isFav && "fill-amber text-amber")} />
                            </button>
                            <div>
                              <p className="font-semibold text-ink">{item.name}</p>
                              <p className="text-xs text-ink-secondary tabular-nums">
                                {item.region} • Mid {formatElevation(item.midElevationM, unit)}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right tabular-nums">
                          <p className="font-semibold text-ink">
                            {formatSnow(item.snow24h.p50Cm, unit)}
                          </p>
                          <p className="text-[11px] text-ink-secondary">
                            {formatSnowInterval(item.snow24h, unit)}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 text-right tabular-nums">
                          <p className="font-semibold text-ink">
                            {formatSnow(item.snow48h.p50Cm, unit)}
                          </p>
                          <p className="text-[11px] text-ink-secondary">
                            {formatSnowInterval(item.snow48h, unit)}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 text-right tabular-nums">
                          <p className="font-semibold text-ink">
                            {formatSnow(item.snow7d.p50Cm, unit)}
                          </p>
                          <p className="text-[11px] text-ink-secondary">
                            {formatSnowInterval(item.snow7d, unit)}
                          </p>
                        </td>
                        <td className="px-3 py-3.5">
                          <SnowQualityBadge quality={item.snowQuality} compact />
                        </td>
                        <td className="px-3 py-3.5 text-right text-xs font-medium text-ink tabular-nums">
                          {formatSlr(item.avgSlr24h)}
                        </td>
                        <td className="px-3 py-3.5 text-right text-xs font-medium text-ink tabular-nums">
                          {formatTemp(item.currentTempC, unit)}
                        </td>
                        <td className="py-3.5 pr-6 pl-3 text-right tabular-nums">
                          <Badge
                            variant={item.powderScore >= 8 ? "glacier" : "secondary"}
                            className="tabular-nums"
                          >
                            {item.powderScore.toFixed(1)}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
