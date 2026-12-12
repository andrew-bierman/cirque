import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SortableHeaderButton, getAriaSort } from "@/components/ui/sortable-header";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getCirqueCollections } from "@/lib/collections";
import { CONTINENT_OPTIONS, type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { SavedMountain } from "@/lib/store";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import { type CompareResortItem, getResortBySlug } from "@cirque/contracts";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueryClient } from "@tanstack/react-query";
import { type SortingState, flexRender } from "@tanstack/react-table";
import {
  type LegacyColumnDef,
  getCoreRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { ArrowDownUp, Bookmark } from "lucide-react";
import { useMemo, useState } from "react";

export interface CompareViewProps {
  items: CompareResortItem[];
  isLoading: boolean;
  unit: UnitSystem;
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  savedMountains: SavedMountain[];
  onToggleSaveMountain: (mountain: SavedMountain) => void;
}

type QuickSortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";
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

const columnHelper = legacyCreateColumnHelper<CompareResortItem>();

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

  const queryClient = useQueryClient();
  const collections = useMemo(() => getCirqueCollections(queryClient), [queryClient]);
  const liveCompareQuery = useLiveQuery((q) =>
    q.from({ resort: collections.compareResorts }),
  );
  const sourceItems =
    liveCompareQuery.data && liveCompareQuery.data.length > 0
      ? liveCompareQuery.data
      : items;

  const filteredItems = useMemo(
    () => filterCompareItems(sourceItems, regionFilter, powderThreshold, savedCuratedSlugs),
    [sourceItems, powderThreshold, regionFilter, savedCuratedSlugs],
  );

  const columns = useMemo(
    () =>
      [
        columnHelper.accessor("name", {
          id: "name",
          header: "Mountain",
          cell: ({ row }) => {
            const item = row.original;
            const isSaved = savedCuratedSlugs.has(item.slug);
            return (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  aria-label={`Save ${item.name} locally`}
                  aria-pressed={isSaved}
                  title={
                    isSaved
                      ? "Saved locally on this device"
                      : "Save locally on this device"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSaveMountain({
                      kind: "curated",
                      slug: item.slug,
                      name: item.name,
                      region: item.region,
                      country: item.country,
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.stopPropagation();
                    }
                  }}
                  className={cn(
                    "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier",
                    isSaved
                      ? "border-glacier/40 bg-glacier-soft text-glacier"
                      : "border-transparent text-ink-muted hover:border-border-strong hover:bg-surface-subtle hover:text-ink",
                  )}
                >
                  <Bookmark
                    className={cn("h-3.5 w-3.5", isSaved && "fill-current")}
                    aria-hidden="true"
                  />
                </button>
                <div>
                  <p className="font-semibold text-ink">{item.name}</p>
                  <p className="text-xs text-ink-secondary tabular-nums">
                    {item.region} • Mid {formatElevation(item.midElevationM, unit)}
                  </p>
                </div>
              </div>
            );
          },
        }),
      columnHelper.accessor((row) => row.snow24h.p50Cm, {
        id: "snow24h",
        header: "24h",
        sortDescFirst: true,
        cell: ({ row }) => (
          <>
            <p className="font-semibold text-ink">
              {formatSnow(row.original.snow24h.p50Cm, unit)}
            </p>
            <p className="text-[11px] text-ink-secondary">
              {formatSnowInterval(row.original.snow24h, unit)}
            </p>
          </>
        ),
      }),
      columnHelper.accessor((row) => row.snow48h.p50Cm, {
        id: "snow48h",
        header: "48h",
        sortDescFirst: true,
        cell: ({ row }) => (
          <>
            <p className="font-semibold text-ink">
              {formatSnow(row.original.snow48h.p50Cm, unit)}
            </p>
            <p className="text-[11px] text-ink-secondary">
              {formatSnowInterval(row.original.snow48h, unit)}
            </p>
          </>
        ),
      }),
      columnHelper.accessor((row) => row.snow7d.p50Cm, {
        id: "snow7d",
        header: "7d",
        sortDescFirst: true,
        cell: ({ row }) => (
          <>
            <p className="font-semibold text-ink">
              {formatSnow(row.original.snow7d.p50Cm, unit)}
            </p>
            <p className="text-[11px] text-ink-secondary">
              {formatSnowInterval(row.original.snow7d, unit)}
            </p>
          </>
        ),
      }),
      columnHelper.accessor("snowQuality", {
        id: "snowQuality",
        header: "Quality",
        cell: ({ row }) => <SnowQualityBadge quality={row.original.snowQuality} compact />,
      }),
      columnHelper.accessor("avgSlr24h", {
        id: "avgSlr24h",
        header: "SLR",
        sortDescFirst: true,
        cell: ({ row }) => (
          <span className="text-xs font-medium text-ink">
            {formatSlr(row.original.avgSlr24h)}
          </span>
        ),
      }),
      columnHelper.accessor("currentTempC", {
        id: "currentTempC",
        header: "Mid Temp",
        cell: ({ row }) => (
          <span className="text-xs font-medium text-ink">
            {formatTemp(row.original.currentTempC, unit)}
          </span>
        ),
      }),
      columnHelper.accessor("powderScore", {
        id: "powderScore",
        header: "Powder Score",
        sortDescFirst: true,
        cell: ({ row }) => (
          <Badge
            variant={row.original.powderScore >= 8 ? "glacier" : "secondary"}
            className="tabular-nums"
          >
            {row.original.powderScore.toFixed(1)}
          </Badge>
        ),
      }),
    ] as LegacyColumnDef<CompareResortItem>[],
    [onToggleSaveMountain, savedCuratedSlugs, unit],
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

  const rows = table.getRowModel().rows;

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Powder Chase Comparison
          </h1>
          <p className="text-xs text-ink-muted sm:text-sm">
            Mid-mountain consensus snowfall, crystal density, and wind-hold risk across resorts and
            backcountry peaks worldwide.
          </p>
        </div>

        <Tabs value={regionFilter} onValueChange={(v) => setRegionFilter(v as RegionFilter)}>
          <TabsList className="flex-wrap sm:flex-nowrap">
            <TabsTrigger
              value="all"
              className="whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              All ({items.length})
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
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle>Ranked Resorts</CardTitle>
            <CardDescription>
              {regionFilter === "saved"
                ? "Saved locally on this device. Click any row to open its forecast."
                : "Click any column header to sort, or select a mountain to open its forecast"}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-3">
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
          {/* Mobile Compact Cards */}
          <div className="divide-y divide-border border-t border-border md:hidden">
            {rows.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-ink-muted">
                {regionFilter === "saved" && savedCuratedSlugs.size === 0
                  ? "No mountains saved on this device yet. Use the bookmark button on any forecast or row to save it locally."
                  : powderThreshold !== "all"
                    ? "No mountains match the selected region and 48h snowfall threshold."
                    : "No resorts match the selected region filter."}
              </div>
            ) : (
              rows.map((row) => {
                const item = row.original;
                const isSelected = item.slug === selectedSlug;
                const isSaved = savedCuratedSlugs.has(item.slug);
                return (
                  <div
                    key={row.id}
                    className={cn(
                      "flex items-start gap-2.5 px-4 py-3.5 transition-colors hover:bg-surface-subtle/60",
                      isSelected && "bg-glacier-soft/35",
                    )}
                  >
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
                        "mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier",
                        isSaved
                          ? "border-glacier/40 bg-glacier-soft text-glacier"
                          : "border-transparent text-ink-muted hover:border-border-strong hover:bg-surface-subtle hover:text-ink",
                      )}
                    >
                      <Bookmark
                        className={cn("h-3.5 w-3.5", isSaved && "fill-current")}
                        aria-hidden="true"
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectResort(item.slug)}
                      className="min-w-0 flex-1 cursor-pointer space-y-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier rounded-lg"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-ink">{item.name}</p>
                          <p className="truncate text-xs text-ink-secondary tabular-nums">
                            {item.region} • Mid {formatElevation(item.midElevationM, unit)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <SnowQualityBadge quality={item.snowQuality} compact />
                          <Badge variant={item.powderScore >= 8 ? "glacier" : "secondary"}>
                            {item.powderScore.toFixed(1)}
                          </Badge>
                        </div>
                      </div>

                      <dl className="grid grid-cols-4 gap-2 text-xs tabular-nums">
                        <div>
                          <dt className="text-[11px] text-ink-muted">24h</dt>
                          <dd className="font-semibold text-ink">
                            {formatSnow(item.snow24h.p50Cm, unit)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-ink-muted">48h</dt>
                          <dd className="font-semibold text-ink">
                            {formatSnow(item.snow48h.p50Cm, unit)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-ink-muted">7d</dt>
                          <dd className="font-medium text-ink">
                            {formatSnow(item.snow7d.p50Cm, unit)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-ink-muted">SLR / Temp</dt>
                          <dd className="font-medium text-ink-secondary">
                            {formatSlr(item.avgSlr24h)} · {formatTemp(item.currentTempC, unit)}
                          </dd>
                        </div>
                      </dl>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary"
                  >
                    {headerGroup.headers.map((header) => {
                      const isRight = RIGHT_ALIGNED_COLUMNS.has(header.column.id);
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          aria-sort={getAriaSort(header.column.getIsSorted())}
                          className={getColumnHeaderPadding(header.column.id)}
                        >
                          <SortableHeaderButton
                            header={header}
                            align={isRight ? "right" : "left"}
                          >
                            {flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                          </SortableHeaderButton>
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-border">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length} className="px-6 py-10 text-center text-sm text-ink-muted">
                      {regionFilter === "saved" && savedCuratedSlugs.size === 0
                        ? "No mountains saved on this device yet. Use the bookmark button on any forecast or row to save it locally."
                        : powderThreshold !== "all"
                          ? "No mountains match the selected region and 48h snowfall threshold."
                          : "No resorts match the selected region filter."}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const item = row.original;
                    const isSelected = item.slug === selectedSlug;
                    return (
                      <tr
                        key={row.id}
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
                        {row.getVisibleCells().map((cell) => (
                          <td
                            key={cell.id}
                            className={getColumnCellPadding(cell.column.id)}
                          >
                            {flexRender(
                              cell.column.columnDef.cell,
                              cell.getContext(),
                            )}
                          </td>
                        ))}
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
