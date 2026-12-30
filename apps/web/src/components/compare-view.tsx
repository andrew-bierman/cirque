import { COMPARE_COLUMNS, type CompareTableMeta } from "@/components/compare-columns";
import { CompareControls, type QuickSortKey } from "@/components/compare-controls";
import { CompareHeadToHead } from "@/components/compare-head-to-head";
import { CompareDesktopTable, CompareMobileList } from "@/components/compare-table-views";
import { UnavailableResorts } from "@/components/unavailable-resorts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getCirqueCollections } from "@/lib/collections";
import {
  MAX_HEAD_TO_HEAD_RESORTS,
  type PowderThreshold,
  type RegionFilter,
  type WindHoldFilter,
  filterCompareItems,
  filterUnavailableResorts,
  togglePinnedCompareSlug,
} from "@/lib/compare-utils";
import { formatRankingAge } from "@/lib/data-source";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import type { SavedMountain } from "@/lib/store";
import { type UnitSystem } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import type { CompareResortItem, Resort } from "@cirque/contracts";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
import { type SortingState } from "@tanstack/react-table";
import {
  getCoreRowModel,
  getSortedRowModel,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { useCallback, useMemo, useState } from "react";

export interface CompareViewProps {
  items: CompareResortItem[];
  /** Resorts with no current forecast, listed after the ranked ones. */
  unavailableResorts: Resort[];
  now: number | null;
  isLoading: boolean;
  unit: UnitSystem;
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  savedMountains: SavedMountain[];
  onToggleSaveMountain: (mountain: SavedMountain) => void;
}

const RIGHT_ALIGNED_COLUMNS = new Set([
  "snow24h",
  "snow48h",
  "snow7d",
  "avgSlr24h",
  "currentTempC",
  "powderScore",
]);

function getColumnHeaderPadding(columnId: string): string {
  if (columnId === "name") return "py-3 pr-2 pl-6";
  if (columnId === "powderScore") return "py-3 pr-6 pl-3 text-right";
  if (RIGHT_ALIGNED_COLUMNS.has(columnId)) return "px-3 py-3 text-right";
  return "px-3 py-3";
}

function getColumnCellPadding(columnId: string): string {
  if (columnId === "name") return "py-3.5 pr-2 pl-6";
  if (columnId === "powderScore") return "py-3.5 pr-6 pl-3 text-right tabular-nums";
  if (RIGHT_ALIGNED_COLUMNS.has(columnId)) return "px-3 py-3.5 text-right tabular-nums";
  return "px-3 py-3.5";
}

export function CompareView({
  items,
  unavailableResorts,
  now,
  isLoading,
  unit,
  selectedSlug,
  onSelectResort,
  savedMountains,
  onToggleSaveMountain,
}: CompareViewProps) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: "powderScore", desc: true },
  ]);
  const [regionFilter, setRegionFilter] = useState<RegionFilter>("all");
  const [powderThreshold, setPowderThreshold] = useState<PowderThreshold>("all");
  const [windFilter, setWindFilter] = useState<WindHoldFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [pinnedSlugs, setPinnedSlugs] = useState<string[]>([]);

  const savedCuratedSlugs = useMemo(() => {
    const slugs = new Set<string>();
    for (const m of savedMountains) {
      if (m.kind === "curated") {
        slugs.add(m.slug);
      }
    }
    return slugs;
  }, [savedMountains]);

  const pinnedSlugSet = useMemo(() => new Set(pinnedSlugs), [pinnedSlugs]);

  const handleTogglePinCompare = useCallback((slug: string) => {
    setPinnedSlugs((prev) => togglePinnedCompareSlug(prev, slug));
  }, []);

  const handleClearPinned = useCallback(() => {
    setPinnedSlugs([]);
  }, []);

  const prefetchResort = usePrefetchResort();
  const isHydrated = useIsHydrated();
  const queryClient = useQueryClient();
  const collections = useMemo(() => getCirqueCollections(queryClient), [queryClient]);
  const liveCompareQuery = useLiveQuery((q) =>
    q.from({ resort: collections.compareResorts }),
  );
  const sourceItems =
    isHydrated && liveCompareQuery.data && liveCompareQuery.data.length > 0
      ? liveCompareQuery.data
      : items;

  const sourceBySlug = useMemo(() => {
    const map = new Map<string, CompareResortItem>();
    for (let i = 0; i < sourceItems.length; i++) {
      const item = sourceItems[i]!;
      map.set(item.slug, item);
    }
    return map;
  }, [sourceItems]);

  const filteredItems = useMemo(
    () =>
      filterCompareItems(sourceItems, regionFilter, powderThreshold, savedCuratedSlugs, {
        query: searchQuery,
        windFilter,
      }),
    [sourceItems, powderThreshold, regionFilter, savedCuratedSlugs, searchQuery, windFilter],
  );

  const pinnedItems = useMemo(() => {
    if (pinnedSlugs.length === 0) return [];
    const out: CompareResortItem[] = [];
    for (let i = 0; i < pinnedSlugs.length; i++) {
      const item = sourceBySlug.get(pinnedSlugs[i]!);
      if (item) out.push(item);
    }
    return out;
  }, [pinnedSlugs, sourceBySlug]);

  // A snowfall or wind threshold cannot be checked without a forecast.
  const filteredUnavailable = useMemo(
    () =>
      filterUnavailableResorts(
        unavailableResorts,
        regionFilter,
        powderThreshold,
        windFilter,
        savedCuratedSlugs,
        searchQuery,
      ),
    [unavailableResorts, regionFilter, powderThreshold, windFilter, savedCuratedSlugs, searchQuery],
  );
  const forecastAge = formatRankingAge(filteredItems, now);

  const tableMeta: CompareTableMeta = useMemo(
    () => ({
      savedCuratedSlugs,
      pinnedSlugs: pinnedSlugSet,
      unit,
      now,
      onToggleSaveMountain,
      onTogglePinCompare: handleTogglePinCompare,
      onPrefetchResort: prefetchResort,
    }),
    [
      savedCuratedSlugs,
      pinnedSlugSet,
      unit,
      now,
      onToggleSaveMountain,
      handleTogglePinCompare,
      prefetchResort,
    ],
  );

  const table = useLegacyTable({
    data: filteredItems,
    columns: COMPARE_COLUMNS,
    meta: tableMeta,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const activeQuickSort = sorting[0]?.id as QuickSortKey | undefined;
  const hasActiveFilters =
    regionFilter !== "all" ||
    powderThreshold !== "all" ||
    windFilter !== "all" ||
    searchQuery.trim().length > 0;

  const handleResetFilters = useCallback(() => {
    setRegionFilter("all");
    setPowderThreshold("all");
    setWindFilter("all");
    setSearchQuery("");
  }, []);

  const handleSelectQuickSort = useCallback((key: QuickSortKey) => {
    setSorting([{ id: key, desc: true }]);
  }, []);

  if (isLoading) {
    return (
      <Card role="status" aria-busy="true" aria-label="Loading resort comparison">
        <CardHeader>
          <Skeleton className="h-6 w-56 max-w-full" />
          <Skeleton className="h-4 w-full max-w-80" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </CardContent>
      </Card>
    );
  }

  const rows = table.getRowModel().rows;
  const canCompareTop = rows.length >= 2 && pinnedItems.length < 2;
  const handleCompareTop = () => {
    setPinnedSlugs(
      rows.slice(0, MAX_HEAD_TO_HEAD_RESORTS).map((row) => row.original.slug),
    );
  };

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Powder Chase Comparison
          </h1>
          <p className="text-xs text-ink-muted sm:text-sm">
            Mid-mountain consensus snowfall, crystal density, and wind-hold risk across resorts and
            backcountry peaks worldwide.
          </p>
        </div>

        <Tabs
          value={regionFilter}
          onValueChange={(v) => setRegionFilter(v as RegionFilter)}
          className="shrink-0"
        >
          <TabsList className="flex-wrap sm:flex-nowrap">
            <TabsTrigger
              value="all"
              className="whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              All ({sourceItems.length + unavailableResorts.length})
            </TabsTrigger>
            {CONTINENT_OPTIONS.map(({ key, label }) => (
              <TabsTrigger
                key={key}
                value={key}
                className="whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
              >
                {label}
              </TabsTrigger>
            ))}
            <TabsTrigger
              value="saved"
              className="whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              Saved ({savedCuratedSlugs.size})
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <CompareHeadToHead
        items={pinnedItems}
        unit={unit}
        onRemoveSlug={handleTogglePinCompare}
        onClearAll={handleClearPinned}
      />

      <Card>
        <CardHeader className="pb-3">
          <div className="min-w-0 flex-1">
            <CardTitle>Ranked Resorts</CardTitle>
            <CardDescription>
              {regionFilter === "saved"
                ? "Saved locally on this device. Select any mountain to open its forecast or pin up to 3 side-by-side."
                : "Click any column header to sort, pin up to 3 resorts head-to-head, or open a forecast."}
            </CardDescription>
            {forecastAge && (
              <p data-testid="forecast-made" className="mt-1 text-xs text-ink-muted tabular-nums">
                {forecastAge}
              </p>
            )}
          </div>
        </CardHeader>

        <CompareControls
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          powderThreshold={powderThreshold}
          onPowderThresholdChange={setPowderThreshold}
          windFilter={windFilter}
          onWindFilterChange={setWindFilter}
          activeQuickSort={activeQuickSort}
          onSelectQuickSort={handleSelectQuickSort}
          unit={unit}
          visibleCount={rows.length}
          totalCount={sourceItems.length}
          hasActiveFilters={hasActiveFilters}
          onResetFilters={handleResetFilters}
          canCompareTop={canCompareTop}
          onCompareTop={handleCompareTop}
        />

        <CardContent className="px-0 pb-2">
          {(rows.length > 0 || filteredUnavailable.length === 0) && (
            <>
              <CompareMobileList
                rows={rows}
                regionFilter={regionFilter}
                powderThreshold={powderThreshold}
                windFilter={windFilter}
                searchQuery={searchQuery}
                savedCuratedSlugs={savedCuratedSlugs}
                pinnedSlugs={pinnedSlugSet}
                selectedSlug={selectedSlug}
                unit={unit}
                now={now}
                onSelectResort={onSelectResort}
                onToggleSaveMountain={onToggleSaveMountain}
                onTogglePinCompare={handleTogglePinCompare}
                onPrefetchResort={prefetchResort}
              />

              <CompareDesktopTable
                table={table}
                rows={rows}
                columnCount={COMPARE_COLUMNS.length}
                rightAlignedColumns={RIGHT_ALIGNED_COLUMNS}
                getColumnHeaderPadding={getColumnHeaderPadding}
                getColumnCellPadding={getColumnCellPadding}
                regionFilter={regionFilter}
                powderThreshold={powderThreshold}
                windFilter={windFilter}
                searchQuery={searchQuery}
                savedCount={savedCuratedSlugs.size}
                selectedSlug={selectedSlug}
              />
            </>
          )}
          <UnavailableResorts resorts={filteredUnavailable} />
        </CardContent>
      </Card>
    </section>
  );
}
