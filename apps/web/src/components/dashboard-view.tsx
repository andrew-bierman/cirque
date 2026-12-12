import { MlHoldoutLeaderboard } from "@/components/ml-holdout-leaderboard";
import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getCirqueCollections } from "@/lib/collections";
import { loadDefaultToDashboard, saveDefaultToDashboard } from "@/lib/preferences";
import type { SavedMountain } from "@/lib/store";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem, DashboardResponse, Resort } from "@cirque/contracts";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  Compass,
  RefreshCw,
  ShieldCheck,
  TableProperties,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export type DashboardScope = "featured" | "all" | "saved";
export type DashboardSortKey = "snow48h" | "snow24h" | "snow7d" | "powderScore";

export interface DashboardViewProps {
  resorts: Resort[];
  dashboard?: DashboardResponse;
  compareItems: CompareResortItem[];
  isLoading: boolean;
  isError?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  unit: UnitSystem;
  selectedSlug: string;
  savedMountains: SavedMountain[];
  onToggleSaveMountain: (mountain: SavedMountain) => void;
}

const SORT_OPTIONS: ReadonlyArray<{ key: DashboardSortKey; label: string }> = [
  { key: "snow48h", label: "48h" },
  { key: "snow24h", label: "24h" },
  { key: "snow7d", label: "7d" },
  { key: "powderScore", label: "Score" },
];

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

export function DashboardView({
  resorts,
  dashboard,
  compareItems,
  isLoading,
  isError = false,
  errorMessage,
  onRetry,
  unit,
  selectedSlug,
  savedMountains,
  onToggleSaveMountain,
}: DashboardViewProps) {
  const [scope, setScope] = useState<DashboardScope>("featured");
  const [sortBy, setSortBy] = useState<DashboardSortKey>("snow48h");
  const [defaultToDashboard, setDefaultToDashboard] = useState(false);

  const queryClient = useQueryClient();
  const collections = useMemo(() => getCirqueCollections(queryClient), [queryClient]);
  const liveCompareQuery = useLiveQuery((q) =>
    q.from({ resort: collections.compareResorts }),
  );
  const liveLeadersQuery = useLiveQuery((q) =>
    q.from({ leader: collections.dashboardLeaders }),
  );

  const effectiveCompareItems = useMemo(() => {
    if (liveCompareQuery.data && liveCompareQuery.data.length > 0) {
      return liveCompareQuery.data;
    }
    if (compareItems.length > 0) {
      return compareItems;
    }
    if (liveLeadersQuery.data && liveLeadersQuery.data.length > 0) {
      return liveLeadersQuery.data;
    }
    return dashboard?.leaders ?? [];
  }, [compareItems, dashboard?.leaders, liveCompareQuery.data, liveLeadersQuery.data]);

  useEffect(() => {
    setDefaultToDashboard(loadDefaultToDashboard());
  }, []);

  const handleToggleDefaultToDashboard = () => {
    setDefaultToDashboard((prev) => {
      const next = !prev;
      saveDefaultToDashboard(next);
      return next;
    });
  };

  const featuredSlugs = useMemo(() => {
    return new Set(resorts.filter((r) => r.featured).map((r) => r.slug));
  }, [resorts]);

  const savedCuratedSlugs = useMemo(() => {
    const slugs = new Set<string>();
    for (const m of savedMountains) {
      if (m.kind === "curated") {
        slugs.add(m.slug);
      }
    }
    return slugs;
  }, [savedMountains]);

  const compareBySlug = useMemo(() => {
    const map = new Map<string, CompareResortItem>();
    for (const item of effectiveCompareItems) {
      map.set(item.slug, item);
    }
    return map;
  }, [effectiveCompareItems]);

  const quickJumpResorts = useMemo(() => {
    const featured = resorts.filter((r) => r.featured);
    return featured.length > 0 ? featured : resorts.slice(0, 10);
  }, [resorts]);

  const rankedItems = useMemo(() => {
    const sourceItems =
      scope === "featured" &&
      liveLeadersQuery.data &&
      liveLeadersQuery.data.length > 0 &&
      effectiveCompareItems.length === 0
        ? liveLeadersQuery.data
        : effectiveCompareItems;
    const scoped = sourceItems.filter((item) => {
      if (scope === "featured") {
        return featuredSlugs.has(item.slug);
      }
      if (scope === "saved") {
        return savedCuratedSlugs.has(item.slug);
      }
      return true;
    });
    return sortDashboardResorts(scoped, sortBy);
  }, [
    effectiveCompareItems,
    featuredSlugs,
    liveLeadersQuery.data,
    savedCuratedSlugs,
    scope,
    sortBy,
  ]);

  return (
    <div className="space-y-6">
      {/* Compact Power-User Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Mountain Forecast Dashboard
          </h1>
          <p className="text-xs text-ink-muted tabular-nums sm:text-sm">
            {dashboard
              ? `${featuredSlugs.size} featured resorts · ${dashboard.totalResortsTracked} tracked · ${dashboard.activeStormCount} active ${dashboard.activeStormCount === 1 ? "storm" : "storms"}`
              : `${featuredSlugs.size} featured resorts · ${resorts.length} tracked peaks · Elevation-calibrated consensus`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            role="switch"
            aria-checked={defaultToDashboard}
            onClick={handleToggleDefaultToDashboard}
            className={cn(
              "cirque-glass-pill inline-flex h-9 items-center gap-2.5 px-3.5 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
              defaultToDashboard
                ? "border-glacier/40 bg-glacier-soft/75 text-ink"
                : "text-ink-secondary hover:text-ink",
            )}
          >
            <span>Default to Dashboard</span>
            <span
              aria-hidden="true"
              className={cn(
                "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors",
                defaultToDashboard
                  ? "border-glacier bg-glacier"
                  : "border-border-strong bg-surface-subtle",
              )}
            >
              <span
                className={cn(
                  "inline-block h-3 w-3 rounded-full bg-surface shadow-2xs transition-transform",
                  defaultToDashboard ? "translate-x-4" : "translate-x-0.5",
                )}
              />
            </span>
          </button>

          <Link
            to="/compare"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3.5 text-xs font-medium text-ink shadow-2xs transition-colors hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <span>Full Matrix</span>
            <ArrowRight className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* Quick Resort Jump Strip */}
      <nav
        aria-label="Quick resort jump links"
        className="flex flex-wrap items-center gap-1.5"
      >
        <span className="mr-1 text-xs font-medium text-ink-muted">Jump:</span>
        {quickJumpResorts.map((resort) => {
          const live = compareBySlug.get(resort.slug);
          const isSelected = resort.slug === selectedSlug;
          return (
            <Link
              key={resort.slug}
              to="/forecast/$slug"
              params={{ slug: resort.slug }}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isSelected
                  ? "border-glacier/45 bg-glacier-soft text-ink"
                  : "border-border-strong/75 bg-surface/85 text-ink-secondary hover:border-glacier/40 hover:text-ink",
              )}
            >
              <span>{resort.name}</span>
              {live && (
                <span className="text-[11px] font-semibold text-glacier tabular-nums">
                  {formatSnow(live.snow48h.p50Cm, unit)}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Main High-Density Grid */}
      <div className="grid items-start gap-6 lg:grid-cols-12">
        {/* Left: Live Featured Resort Snowfall Rankings */}
        <div className="min-w-0 lg:col-span-7">
          {isError ? (
            <Card className="border-rose/30">
              <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      Unable to load live snowfall rankings
                    </p>
                    <p className="text-xs text-ink-muted">
                      {errorMessage || "Unexpected API error"}
                    </p>
                  </div>
                </div>
                {onRetry && (
                  <Button variant="outline" size="sm" onClick={onRetry}>
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <CardTitle>Live Resort Snowfall Rankings</CardTitle>
                  <CardDescription>
                    Mid-mountain consensus snowfall and SLR. Select any resort for hourly bands.
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <fieldset
                    aria-label="Resort ranking scope"
                    className="cirque-glass-pill m-0 inline-flex items-center p-0.5"
                  >
                    {(
                      [
                        { key: "featured", label: `Featured (${featuredSlugs.size})` },
                        { key: "all", label: `All (${effectiveCompareItems.length})` },
                        { key: "saved", label: `Saved (${savedCuratedSlugs.size})` },
                      ] as const
                    ).map((opt) => {
                      const active = scope === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setScope(opt.key)}
                          aria-pressed={active}
                          className={cn(
                            "rounded-full px-2.5 py-1 text-xs font-medium tabular-nums transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                            active
                              ? "bg-surface text-ink shadow-xs dark:bg-surface-elevated"
                              : "text-ink-muted hover:text-ink",
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </fieldset>

                  <fieldset
                    aria-label="Sort rankings by"
                    className="cirque-glass-pill m-0 inline-flex items-center p-0.5"
                  >
                    {SORT_OPTIONS.map((opt) => {
                      const active = sortBy === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setSortBy(opt.key)}
                          aria-pressed={active}
                          className={cn(
                            "rounded-full px-2 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                            active
                              ? "bg-surface text-ink shadow-xs dark:bg-surface-elevated"
                              : "text-ink-muted hover:text-ink",
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </fieldset>
                </div>
              </CardHeader>

              <CardContent className="px-0 pb-2">
                {isLoading ? (
                  <div className="space-y-2.5 px-6 py-3">
                    {[0, 1, 2, 3, 4, 5].map((idx) => (
                      <Skeleton key={idx} className="h-12 w-full" />
                    ))}
                  </div>
                ) : rankedItems.length === 0 ? (
                  <div className="px-6 py-10 text-center text-sm text-ink-muted">
                    {scope === "saved"
                      ? "No curated resorts saved on this device yet. Click the bookmark icon on any row to save it."
                      : "No resorts match this filter."}
                  </div>
                ) : (
                  <>
                    {/* Mobile Compact Rankings */}
                    <div className="divide-y divide-border border-t border-border sm:hidden">
                      {rankedItems.map((item, idx) => {
                        const isSaved = savedCuratedSlugs.has(item.slug);
                        const isSelected = item.slug === selectedSlug;
                        return (
                          <div
                            key={item.slug}
                            className={cn(
                              "flex items-center justify-between gap-3 px-4 py-3 transition-colors",
                              isSelected && "bg-glacier-soft/30",
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="w-4 shrink-0 text-xs font-medium text-ink-muted tabular-nums">
                                {idx + 1}
                              </span>
                              <button
                                type="button"
                                aria-label={`Save ${item.name} locally`}
                                aria-pressed={isSaved}
                                onClick={() =>
                                  onToggleSaveMountain({
                                    kind: "curated",
                                    slug: item.slug,
                                    name: item.name,
                                    region: item.region,
                                    country: item.country,
                                  })
                                }
                                className={cn(
                                  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer",
                                  isSaved
                                    ? "border-glacier/40 bg-glacier-soft text-glacier"
                                    : "border-transparent text-ink-muted hover:border-border-strong hover:bg-surface-subtle hover:text-ink",
                                )}
                              >
                                <Bookmark
                                  className={cn("h-3 w-3", isSaved && "fill-current")}
                                  aria-hidden="true"
                                />
                              </button>
                              <div className="min-w-0">
                                <Link
                                  to="/forecast/$slug"
                                  params={{ slug: item.slug }}
                                  className="block truncate text-sm font-semibold text-ink hover:text-glacier"
                                >
                                  {item.name}
                                </Link>
                                <p className="truncate text-[11px] text-ink-muted tabular-nums">
                                  {item.region} · {formatElevation(item.midElevationM, unit)} ·{" "}
                                  {formatSlr(item.avgSlr24h)}
                                </p>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2.5 tabular-nums">
                              <div className="text-right">
                                <p className="text-xs font-semibold text-ink">
                                  {formatSnow(item.snow48h.p50Cm, unit)}
                                </p>
                                <p className="text-[10px] text-ink-muted">
                                  24h {formatSnow(item.snow24h.p50Cm, unit)}
                                </p>
                              </div>
                              <Badge variant={item.powderScore >= 8 ? "glacier" : "secondary"}>
                                {item.powderScore.toFixed(1)}
                              </Badge>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Desktop / Tablet Rankings Table */}
                    <div className="hidden overflow-x-auto sm:block">
                      <table className="w-full min-w-[540px] border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary">
                          <th scope="col" className="py-2.5 pr-2 pl-6 w-10">
                            #
                          </th>
                          <th scope="col" className="px-2 py-2.5">
                            Mountain
                          </th>
                          <th scope="col" className="px-2.5 py-2.5 text-right">
                            24h
                          </th>
                          <th scope="col" className="px-2.5 py-2.5 text-right">
                            48h
                          </th>
                          <th scope="col" className="hidden px-2.5 py-2.5 text-right sm:table-cell">
                            7d
                          </th>
                          <th scope="col" className="hidden px-2.5 py-2.5 md:table-cell">
                            Quality
                          </th>
                          <th scope="col" className="py-2.5 pr-6 pl-2.5 text-right">
                            Score
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {rankedItems.map((item, idx) => {
                          const isSaved = savedCuratedSlugs.has(item.slug);
                          const isSelected = item.slug === selectedSlug;
                          return (
                            <tr
                              key={item.slug}
                              className={cn(
                                "transition-colors hover:bg-surface-subtle/50",
                                isSelected && "bg-glacier-soft/30",
                              )}
                            >
                              <td className="py-3 pr-2 pl-6 text-xs font-medium text-ink-muted tabular-nums">
                                {idx + 1}
                              </td>
                              <td className="px-2 py-3">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    aria-label={`Save ${item.name} locally`}
                                    aria-pressed={isSaved}
                                    onClick={() =>
                                      onToggleSaveMountain({
                                        kind: "curated",
                                        slug: item.slug,
                                        name: item.name,
                                        region: item.region,
                                        country: item.country,
                                      })
                                    }
                                    className={cn(
                                      "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                                      isSaved
                                        ? "border-glacier/40 bg-glacier-soft text-glacier"
                                        : "border-transparent text-ink-muted hover:border-border-strong hover:bg-surface-subtle hover:text-ink",
                                    )}
                                  >
                                    <Bookmark
                                      className={cn("h-3 w-3", isSaved && "fill-current")}
                                      aria-hidden="true"
                                    />
                                  </button>
                                  <div className="min-w-0">
                                    <Link
                                      to="/forecast/$slug"
                                      params={{ slug: item.slug }}
                                      className="font-semibold text-ink transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                                    >
                                      {item.name}
                                    </Link>
                                    <p className="truncate text-[11px] text-ink-muted tabular-nums">
                                      {item.region} · {formatElevation(item.midElevationM, unit)} ·{" "}
                                      {formatSlr(item.avgSlr24h)}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-2.5 py-3 text-right font-medium text-ink tabular-nums">
                                {formatSnow(item.snow24h.p50Cm, unit)}
                              </td>
                              <td className="px-2.5 py-3 text-right tabular-nums">
                                <p className="font-semibold text-ink">
                                  {formatSnow(item.snow48h.p50Cm, unit)}
                                </p>
                                <p className="text-[11px] text-ink-muted">
                                  {formatSnowInterval(item.snow48h, unit)}
                                </p>
                              </td>
                              <td className="hidden px-2.5 py-3 text-right text-ink-secondary tabular-nums sm:table-cell">
                                {formatSnow(item.snow7d.p50Cm, unit)}
                              </td>
                              <td className="hidden px-2.5 py-3 md:table-cell">
                                <SnowQualityBadge quality={item.snowQuality} compact />
                              </td>
                              <td className="py-3 pr-6 pl-2.5 text-right tabular-nums">
                                <Badge variant={item.powderScore >= 8 ? "glacier" : "secondary"}>
                                  {item.powderScore.toFixed(1)}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right: ML Holdout Leaderboard + Quick Telemetry Views */}
        <div className="min-w-0 space-y-5 lg:col-span-5">
          <MlHoldoutLeaderboard variant="compact" showAccuracyLink />

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Telemetry Workspaces</CardTitle>
              <CardDescription>
                Direct views across terrain, storm matrix, and SNOTEL verification
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 pb-2">
              <div className="divide-y divide-border border-t border-border">
                <Link
                  to="/map"
                  className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-glacier sm:text-sm"
                >
                  <span className="flex items-center gap-2.5 font-medium text-ink">
                    <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />
                    3D Terrain &amp; Avalanche Slope Map
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                </Link>
                <Link
                  to="/compare"
                  className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-glacier sm:text-sm"
                >
                  <span className="flex items-center gap-2.5 font-medium text-ink">
                    <TableProperties className="h-4 w-4 text-glacier" aria-hidden="true" />
                    Multi-Resort Storm Comparison Matrix
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                </Link>
                <Link
                  to="/accuracy"
                  className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-glacier sm:text-sm"
                >
                  <span className="flex items-center gap-2.5 font-medium text-ink">
                    <ShieldCheck className="h-4 w-4 text-alpine" aria-hidden="true" />
                    SNOTEL Verification &amp; Storm Replay
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                </Link>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
