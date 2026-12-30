import { DashboardFilterBar } from "@/components/dashboard-filter-bar";
import {
  DashboardHeaderBar,
  DashboardQuickJumpStrip,
  DashboardRankingsList,
  DashboardTelemetrySidebar,
} from "@/components/dashboard-rankings-list";
import { StaleDataRetryBanner } from "@/components/query-error-card";
import { UnavailableResorts } from "@/components/unavailable-resorts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getCirqueCollections } from "@/lib/collections";
import { formatRankingAge } from "@/lib/data-source";
import {
  type DashboardContinentFilter,
  type DashboardSortKey,
  countActiveStormResorts,
  filterDashboardResorts,
  hasActiveDashboardFilters,
  mergeDashboardResorts,
  sortDashboardResorts,
} from "@/lib/dashboard-utils";
import { type SavedMountain, defaultToDashboardAtom } from "@/lib/store";
import { type UnitSystem } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import type { CompareResortItem, DashboardResponse, Resort } from "@cirque/contracts";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

export type DashboardScope = "featured" | "all" | "saved";

export interface DashboardViewProps {
  resorts: Resort[];
  dashboard?: DashboardResponse;
  compareItems: CompareResortItem[];
  /** Resorts with no current forecast, listed after the ranked ones. */
  unavailableResorts: Resort[];
  now: number | null;
  isLoading: boolean;
  isError?: boolean;
  isRefreshError?: boolean;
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
const EMPTY_UNAVAILABLE_RESORTS: Resort[] = [];

function DashboardRankingsErrorCard({
  errorMessage,
  onRetry,
}: {
  errorMessage?: string;
  onRetry?: () => void;
}) {
  return (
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
  );
}

function DashboardRankingsPanel({
  isError,
  isRefreshError,
  errorMessage,
  onRetry,
  isLoading,
  scope,
  onScopeChange,
  sortBy,
  onSortByChange,
  filterQuery,
  onFilterQueryChange,
  continentFilter,
  onContinentFilterChange,
  stormsOnly,
  onToggleStormsOnly,
  activeStormCount,
  scopedTotalCount,
  hasActiveFilters,
  onResetFilters,
  featuredCount,
  allCount,
  savedCount,
  rankedItems,
  unavailableResorts,
  now,
  savedCuratedSlugs,
  selectedSlug,
  unit,
  onToggleSaveMountain,
}: {
  isError: boolean;
  isRefreshError: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  isLoading: boolean;
  scope: DashboardScope;
  onScopeChange: (scope: DashboardScope) => void;
  sortBy: DashboardSortKey;
  onSortByChange: (sortBy: DashboardSortKey) => void;
  filterQuery: string;
  onFilterQueryChange: (value: string) => void;
  continentFilter: DashboardContinentFilter;
  onContinentFilterChange: (value: DashboardContinentFilter) => void;
  stormsOnly: boolean;
  onToggleStormsOnly: () => void;
  activeStormCount: number;
  scopedTotalCount: number;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  featuredCount: number;
  allCount: number;
  savedCount: number;
  rankedItems: CompareResortItem[];
  unavailableResorts: Resort[];
  now: number | null;
  savedCuratedSlugs: Set<string>;
  selectedSlug: string;
  unit: UnitSystem;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
}) {
  const forecastAge = formatRankingAge(rankedItems, now);
  if (isError && allCount === 0) {
    return <DashboardRankingsErrorCard errorMessage={errorMessage} onRetry={onRetry} />;
  }

  return (
    <>
      {isRefreshError && allCount > 0 && (
        <StaleDataRetryBanner
          message={
            errorMessage
              ? `Showing cached rankings — ${errorMessage}`
              : "Showing cached rankings — live refresh failed."
          }
          onRetry={onRetry ?? (() => {})}
        />
      )}
      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <CardTitle>Live Resort Snowfall Rankings</CardTitle>
            <CardDescription>
              Mid-mountain consensus snowfall and snow density. Select any resort for hourly bands.
            </CardDescription>
            {forecastAge && (
              <p data-testid="forecast-made" className="text-xs text-ink-muted tabular-nums">
                {forecastAge}
              </p>
            )}
          </div>

          <div className="flex flex-col items-start gap-2 sm:shrink-0 sm:items-end">
            <fieldset
              aria-label="Resort ranking scope"
              className="cirque-glass-pill m-0 inline-flex items-center p-0.5"
            >
              {(
                [
                  { key: "featured", label: `Featured (${featuredCount})` },
                  { key: "all", label: `All (${allCount})` },
                  { key: "saved", label: `Saved (${savedCount})` },
                ] as const
              ).map((opt) => {
                const active = scope === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => onScopeChange(opt.key)}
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
                    onClick={() => onSortByChange(opt.key)}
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

        {allCount > 0 && (
          <DashboardFilterBar
            query={filterQuery}
            onQueryChange={onFilterQueryChange}
            continent={continentFilter}
            onContinentChange={onContinentFilterChange}
            stormsOnly={stormsOnly}
            onToggleStormsOnly={onToggleStormsOnly}
            activeStormCount={activeStormCount}
            filteredCount={rankedItems.length}
            scopedTotalCount={scopedTotalCount}
            hasActiveFilters={hasActiveFilters}
            onResetFilters={onResetFilters}
            unit={unit}
          />
        )}

        <CardContent className="px-0 pb-2">
          {isLoading && allCount === 0 ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading snowfall rankings"
              className="space-y-2.5 px-6 py-3"
            >
              {[0, 1, 2, 3, 4, 5].map((idx) => (
                <Skeleton key={idx} className="h-12 w-full" />
              ))}
            </div>
          ) : rankedItems.length + unavailableResorts.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-ink-muted">
              {scope === "saved"
                ? "No curated resorts saved on this device yet. Click the bookmark icon on any row to save it."
                : "No resorts match this filter."}
            </div>
          ) : (
            <>
              {rankedItems.length > 0 && (
                <DashboardRankingsList
                  rankedItems={rankedItems}
                  now={now}
                  savedCuratedSlugs={savedCuratedSlugs}
                  selectedSlug={selectedSlug}
                  unit={unit}
                  onToggleSaveMountain={onToggleSaveMountain}
                />
              )}
              <UnavailableResorts resorts={unavailableResorts} />
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}

export function DashboardView({
  resorts,
  dashboard,
  compareItems,
  unavailableResorts,
  now,
  isLoading,
  isError = false,
  isRefreshError,
  errorMessage,
  onRetry,
  unit,
  selectedSlug,
  savedMountains,
  onToggleSaveMountain,
}: DashboardViewProps) {
  const [scope, setScope] = useState<DashboardScope>("featured");
  const [sortBy, setSortBy] = useState<DashboardSortKey>("snow48h");
  const [filterQuery, setFilterQuery] = useState("");
  const [continentFilter, setContinentFilter] = useState<DashboardContinentFilter>("all");
  const [stormsOnly, setStormsOnly] = useState(false);
  const isHydrated = useIsHydrated();
  const [defaultToDashboard, setDefaultToDashboard] = useAtom(defaultToDashboardAtom);

  const queryClient = useQueryClient();
  const collections = useMemo(() => getCirqueCollections(queryClient), [queryClient]);
  const liveCompareQuery = useLiveQuery((q) =>
    q.from({ resort: collections.compareResorts }),
  );
  const liveLeadersQuery = useLiveQuery((q) =>
    q.from({ leader: collections.dashboardLeaders }),
  );

  const effectiveCompareItems = useMemo(() => {
    const leaderItems =
      isHydrated && liveLeadersQuery.data && liveLeadersQuery.data.length > 0
        ? liveLeadersQuery.data
        : (dashboard?.leaders ?? []);
    const compareSource =
      isHydrated && liveCompareQuery.data && liveCompareQuery.data.length > 0
        ? liveCompareQuery.data
        : compareItems;
    return mergeDashboardResorts(leaderItems, compareSource);
  }, [compareItems, dashboard?.leaders, isHydrated, liveCompareQuery.data, liveLeadersQuery.data]);

  const effectiveDefaultToDashboard = isHydrated ? defaultToDashboard : false;

  const handleToggleDefaultToDashboard = useCallback(() => {
    setDefaultToDashboard((prev) => !prev);
  }, [setDefaultToDashboard]);

  const handleToggleStormsOnly = useCallback(() => {
    setStormsOnly((prev) => !prev);
  }, []);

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

  const isInScope = useCallback(
    ({ slug }: { slug: string }) => {
      if (scope === "featured") return featuredSlugs.has(slug);
      if (scope === "saved") return savedCuratedSlugs.has(slug);
      return true;
    },
    [featuredSlugs, savedCuratedSlugs, scope],
  );

  const scopedItems = useMemo(() => {
    const sourceItems =
      scope === "featured" &&
      isHydrated &&
      liveLeadersQuery.data &&
      liveLeadersQuery.data.length > 0 &&
      effectiveCompareItems.length === 0
        ? liveLeadersQuery.data
        : effectiveCompareItems;
    return sourceItems.filter(isInScope);
  }, [effectiveCompareItems, isHydrated, isInScope, liveLeadersQuery.data, scope]);

  const filterCriteria = useMemo(
    () => ({ query: filterQuery, continent: continentFilter, stormsOnly }),
    [continentFilter, filterQuery, stormsOnly],
  );
  const activeFilters = hasActiveDashboardFilters(filterCriteria);
  const activeStormCount = useMemo(() => countActiveStormResorts(scopedItems), [scopedItems]);
  const rankedItems = useMemo(
    () => sortDashboardResorts(filterDashboardResorts(scopedItems, filterCriteria), sortBy),
    [filterCriteria, scopedItems, sortBy],
  );
  const scopedUnavailableResorts = useMemo(
    () => (activeFilters ? EMPTY_UNAVAILABLE_RESORTS : unavailableResorts.filter(isInScope)),
    [activeFilters, isInScope, unavailableResorts],
  );

  const handleResetFilters = useCallback(() => {
    setFilterQuery("");
    setContinentFilter("all");
    setStormsOnly(false);
  }, []);

  return (
    <div className="space-y-6">
      <DashboardHeaderBar
        dashboard={dashboard}
        featuredCount={featuredSlugs.size}
        resortsCount={resorts.length}
        effectiveDefaultToDashboard={effectiveDefaultToDashboard}
        onToggleDefaultToDashboard={handleToggleDefaultToDashboard}
      />

      <DashboardQuickJumpStrip
        quickJumpResorts={quickJumpResorts}
        compareBySlug={compareBySlug}
        selectedSlug={selectedSlug}
        unit={unit}
      />

      {/* Main High-Density Grid */}
      <div className="grid items-start gap-6 lg:grid-cols-12">
        {/* Left: Live Featured Resort Snowfall Rankings */}
        <div className="min-w-0 space-y-3 lg:col-span-7">
          <DashboardRankingsPanel
            isError={isError}
            isRefreshError={isRefreshError ?? isError}
            errorMessage={errorMessage}
            onRetry={onRetry}
            isLoading={isLoading}
            scope={scope}
            onScopeChange={setScope}
            sortBy={sortBy}
            onSortByChange={setSortBy}
            filterQuery={filterQuery}
            onFilterQueryChange={setFilterQuery}
            continentFilter={continentFilter}
            onContinentFilterChange={setContinentFilter}
            stormsOnly={stormsOnly}
            onToggleStormsOnly={handleToggleStormsOnly}
            activeStormCount={activeStormCount}
            scopedTotalCount={scopedItems.length}
            hasActiveFilters={activeFilters}
            onResetFilters={handleResetFilters}
            featuredCount={featuredSlugs.size}
            allCount={effectiveCompareItems.length + unavailableResorts.length}
            savedCount={savedCuratedSlugs.size}
            rankedItems={rankedItems}
            unavailableResorts={scopedUnavailableResorts}
            now={now}
            savedCuratedSlugs={savedCuratedSlugs}
            selectedSlug={selectedSlug}
            unit={unit}
            onToggleSaveMountain={onToggleSaveMountain}
          />
        </div>

        <DashboardTelemetrySidebar
          resorts={resorts}
          items={effectiveCompareItems}
          unavailableResorts={unavailableResorts}
          unit={unit}
        />
      </div>
    </div>
  );
}
