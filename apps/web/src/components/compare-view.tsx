import { buildCompareColumns } from "@/components/compare-columns";
import { CompareDesktopTable, CompareMobileList } from "@/components/compare-table-views";
import { UnavailableResorts } from "@/components/unavailable-resorts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getCirqueCollections } from "@/lib/collections";
import {
  POWDER_THRESHOLD_OPTIONS,
  type PowderThreshold,
  type RegionFilter,
  filterCompareItems,
  getPowderThresholdLabel,
  matchesRegionFilter,
} from "@/lib/compare-utils";
import { formatRankingAge } from "@/lib/data-source";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import type { SavedMountain } from "@/lib/store";
import { type UnitSystem } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import type { CompareResortItem, Resort } from "@cirque/contracts";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
import { type SortingState } from "@tanstack/react-table";
import {
  getCoreRowModel,
  getSortedRowModel,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { ArrowDownUp } from "lucide-react";
import { useMemo, useState } from "react";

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

type QuickSortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";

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

  const savedCuratedSlugs = useMemo(() => {
    const slugs = new Set<string>();
    for (const m of savedMountains) {
      if (m.kind === "curated") {
        slugs.add(m.slug);
      }
    }
    return slugs;
  }, [savedMountains]);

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

  const filteredItems = useMemo(
    () => filterCompareItems(sourceItems, regionFilter, powderThreshold, savedCuratedSlugs),
    [sourceItems, powderThreshold, regionFilter, savedCuratedSlugs],
  );

  // A snowfall threshold cannot be checked without a forecast, so these only show without one
  const filteredUnavailable =
    powderThreshold === "all"
      ? unavailableResorts.filter((resort) =>
          matchesRegionFilter(resort, regionFilter, savedCuratedSlugs),
        )
      : [];
  const forecastAge = formatRankingAge(filteredItems, now);

  const columns = useMemo(
    () =>
      buildCompareColumns({
        savedCuratedSlugs,
        unit,
        onToggleSaveMountain,
        now,
      }),
    [now, onToggleSaveMountain, savedCuratedSlugs, unit],
  );

  const table = useLegacyTable({
    data: filteredItems,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const activeQuickSort = sorting[0]?.id as QuickSortKey | undefined;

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

      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <CardTitle>Ranked Resorts</CardTitle>
            <CardDescription>
              {regionFilter === "saved"
                ? "Saved locally on this device. Select any mountain to open its forecast."
                : "Click any column header to sort, or select a mountain to open its forecast"}
            </CardDescription>
            {forecastAge && (
              <p data-testid="forecast-made" className="mt-1 text-xs text-ink-muted tabular-nums">
                {forecastAge}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:justify-end">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-ink-muted">48h Snow:</span>
              <fieldset
                aria-label="48h snow threshold"
                className="cirque-glass-pill m-0 inline-flex items-center p-0.5"
              >
                {POWDER_THRESHOLD_OPTIONS.map((option) => {
                  const active = powderThreshold === option.key;
                  const label = getPowderThresholdLabel(option, unit);
                  return (
                    <button
                      key={option.key}
                      type="button"
                      onClick={() => setPowderThreshold(option.key)}
                      aria-pressed={active}
                      className={cn(
                        "rounded-full px-2.5 py-1 text-xs font-medium transition-all cursor-pointer tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                        active
                          ? "bg-surface text-ink shadow-xs dark:bg-surface-elevated"
                          : "text-ink-muted hover:text-ink",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </fieldset>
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
                  variant={activeQuickSort === key ? "primary" : "secondary"}
                  aria-pressed={activeQuickSort === key}
                  onClick={() => setSorting([{ id: key, desc: true }])}
                  className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent className="px-0 pb-2">
          {(rows.length > 0 || filteredUnavailable.length === 0) && (
            <>
            {/* Mobile Compact Cards */}
            <CompareMobileList
              rows={rows}
              regionFilter={regionFilter}
              powderThreshold={powderThreshold}
              savedCuratedSlugs={savedCuratedSlugs}
              selectedSlug={selectedSlug}
              unit={unit}
              now={now}
              onSelectResort={onSelectResort}
              onToggleSaveMountain={onToggleSaveMountain}
            />

            <CompareDesktopTable
              table={table}
              rows={rows}
              columnCount={columns.length}
              rightAlignedColumns={RIGHT_ALIGNED_COLUMNS}
              getColumnHeaderPadding={getColumnHeaderPadding}
              getColumnCellPadding={getColumnCellPadding}
              regionFilter={regionFilter}
              powderThreshold={powderThreshold}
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
