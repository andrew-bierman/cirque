import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { SortableHeaderButton } from "@/components/ui/sortable-header";
import { getOldRankingLabel } from "@/lib/data-source";
import type { PowderThreshold, RegionFilter, WindHoldFilter } from "@/lib/compare-utils";
import type { SavedMountain } from "@/lib/store";
import { getAriaSort } from "@/lib/table-sort";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem } from "@cirque/contracts";
import { flexRender } from "@tanstack/react-table";
import type { LegacyRow, LegacyTable } from "@tanstack/react-table/legacy";
import { Bookmark, Check, Columns3 } from "lucide-react";
import { memo } from "react";

function getEmptyMessage(
  regionFilter: RegionFilter,
  powderThreshold: PowderThreshold,
  windFilter: WindHoldFilter,
  searchQuery: string,
  savedCount: number,
): string {
  if (regionFilter === "saved" && savedCount === 0) {
    return "No mountains saved on this device yet. Use the bookmark button on any forecast or row to save it locally.";
  }
  if (searchQuery.trim().length > 0 || windFilter !== "all") {
    return "No mountains match your current search and filter criteria.";
  }
  if (powderThreshold !== "all") {
    return "No mountains match the selected region and 48h snowfall threshold.";
  }
  return "No resorts match the selected region filter.";
}

// Memoized so pinning or saving one mountain only re-renders that card instead of all ~70 rows.
const CompareMobileCard = memo(function CompareMobileCard({
  item,
  isSelected,
  isSaved,
  isPinned,
  oldLabel,
  unit,
  onSelectResort,
  onToggleSaveMountain,
  onTogglePinCompare,
  onPrefetchResort,
}: {
  item: CompareResortItem;
  isSelected: boolean;
  isSaved: boolean;
  isPinned: boolean;
  oldLabel: string | null;
  unit: UnitSystem;
  onSelectResort: (slug: string) => void;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
  onTogglePinCompare: (slug: string) => void;
  onPrefetchResort: (slug: string) => void;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 px-4 py-3.5 transition-colors hover:bg-surface-subtle/60 md:rounded-xl md:border md:border-border/70 md:bg-surface/50",
        isSelected && "bg-glacier-soft/35",
      )}
    >
      <div className="mt-0.5 flex flex-col gap-1">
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
        <button
          type="button"
          aria-label={`Compare ${item.name} side-by-side`}
          aria-pressed={isPinned}
          onClick={() => onTogglePinCompare(item.slug)}
          className={cn(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier",
            isPinned
              ? "border-glacier/45 bg-glacier-soft text-glacier"
              : "border-transparent text-ink-muted hover:border-border-strong hover:bg-surface-subtle hover:text-ink",
          )}
        >
          {isPinned ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      <button
        type="button"
        onClick={() => onSelectResort(item.slug)}
        onMouseEnter={() => onPrefetchResort(item.slug)}
        onFocus={() => onPrefetchResort(item.slug)}
        className="min-w-0 flex-1 cursor-pointer space-y-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-semibold text-ink">{item.name}</p>
            <p className="truncate text-xs text-ink-secondary tabular-nums">
              {item.region} • Mid {formatElevation(item.midElevationM, unit)}
              {oldLabel && ` • ${oldLabel}`}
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
            <dd className="font-semibold text-ink">{formatSnow(item.snow24h.p50Cm, unit)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-muted">48h</dt>
            <dd className="font-semibold text-ink">{formatSnow(item.snow48h.p50Cm, unit)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-muted">7d</dt>
            <dd className="font-medium text-ink">{formatSnow(item.snow7d.p50Cm, unit)}</dd>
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
});

export const CompareMobileList = memo(function CompareMobileList({
  rows,
  regionFilter,
  powderThreshold,
  windFilter,
  searchQuery,
  savedCuratedSlugs,
  pinnedSlugs,
  selectedSlug,
  unit,
  now,
  onSelectResort,
  onToggleSaveMountain,
  onTogglePinCompare,
  onPrefetchResort,
}: {
  rows: LegacyRow<CompareResortItem>[];
  regionFilter: RegionFilter;
  powderThreshold: PowderThreshold;
  windFilter: WindHoldFilter;
  searchQuery: string;
  savedCuratedSlugs: ReadonlySet<string>;
  pinnedSlugs: ReadonlySet<string>;
  selectedSlug: string;
  unit: UnitSystem;
  now: number | null;
  onSelectResort: (slug: string) => void;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
  onTogglePinCompare: (slug: string) => void;
  onPrefetchResort: (slug: string) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="divide-y divide-border border-t border-border lg:hidden">
        <div className="px-6 py-10 text-center text-sm text-ink-muted">
          {getEmptyMessage(
            regionFilter,
            powderThreshold,
            windFilter,
            searchQuery,
            savedCuratedSlugs.size,
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="divide-y divide-border border-t border-border md:grid md:grid-cols-2 md:gap-3 md:divide-y-0 md:p-4 lg:hidden">
      {rows.map((row) => {
        const item = row.original;
        return (
          <CompareMobileCard
            key={row.id}
            item={item}
            isSelected={item.slug === selectedSlug}
            isSaved={savedCuratedSlugs.has(item.slug)}
            isPinned={pinnedSlugs.has(item.slug)}
            oldLabel={getOldRankingLabel(item, now)}
            unit={unit}
            onSelectResort={onSelectResort}
            onToggleSaveMountain={onToggleSaveMountain}
            onTogglePinCompare={onTogglePinCompare}
            onPrefetchResort={onPrefetchResort}
          />
        );
      })}
    </div>
  );
});

export const CompareDesktopTable = memo(function CompareDesktopTable({
  table,
  rows,
  columnCount,
  rightAlignedColumns,
  getColumnHeaderPadding,
  getColumnCellPadding,
  regionFilter,
  powderThreshold,
  windFilter,
  searchQuery,
  savedCount,
  selectedSlug,
}: {
  table: LegacyTable<CompareResortItem>;
  rows: LegacyRow<CompareResortItem>[];
  columnCount: number;
  rightAlignedColumns: ReadonlySet<string>;
  getColumnHeaderPadding: (id: string) => string;
  getColumnCellPadding: (id: string) => string;
  regionFilter: RegionFilter;
  powderThreshold: PowderThreshold;
  windFilter: WindHoldFilter;
  searchQuery: string;
  savedCount: number;
  selectedSlug: string;
}) {
  return (
    <div className="hidden overflow-x-auto lg:block">
      <table className="w-full min-w-[780px] border-collapse text-left text-sm">
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr
              key={headerGroup.id}
              className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary"
            >
              {headerGroup.headers.map((header) => {
                const isRight = rightAlignedColumns.has(header.column.id);
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={getAriaSort(header.column.getIsSorted())}
                    className={getColumnHeaderPadding(header.column.id)}
                  >
                    <SortableHeaderButton header={header} align={isRight ? "right" : "left"}>
                      {flexRender(header.column.columnDef.header, header.getContext())}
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
              <td colSpan={columnCount} className="px-6 py-10 text-center text-sm text-ink-muted">
                {getEmptyMessage(
                  regionFilter,
                  powderThreshold,
                  windFilter,
                  searchQuery,
                  savedCount,
                )}
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const item = row.original;
              const isSelected = item.slug === selectedSlug;
              return (
                <tr
                  key={row.id}
                  className={cn(
                    "transition-colors hover:bg-surface-subtle/60",
                    isSelected && "bg-glacier-soft/35",
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className={getColumnCellPadding(cell.column.id)}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
});
