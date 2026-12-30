import { Button } from "@/components/ui/button";
import {
  POWDER_THRESHOLD_OPTIONS,
  type PowderThreshold,
  WIND_HOLD_FILTER_OPTIONS,
  type WindHoldFilter,
  getPowderThresholdLabel,
} from "@/lib/compare-utils";
import type { UnitSystem } from "@/lib/units";
import { cn } from "@/lib/utils";
import { ArrowDownUp, Columns3, Search, X } from "lucide-react";
import { memo } from "react";

export type QuickSortKey = "snow24h" | "snow48h" | "snow7d" | "powderScore";

const QUICK_SORT_OPTIONS: ReadonlyArray<readonly [QuickSortKey, string]> = [
  ["powderScore", "Powder Score"],
  ["snow24h", "24h Snow"],
  ["snow48h", "48h Snow"],
  ["snow7d", "7d Snow"],
];

export interface CompareControlsProps {
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  powderThreshold: PowderThreshold;
  onPowderThresholdChange: (next: PowderThreshold) => void;
  windFilter: WindHoldFilter;
  onWindFilterChange: (next: WindHoldFilter) => void;
  activeQuickSort: QuickSortKey | undefined;
  onSelectQuickSort: (key: QuickSortKey) => void;
  unit: UnitSystem;
  visibleCount: number;
  totalCount: number;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  canCompareTop: boolean;
  onCompareTop: () => void;
}

export const CompareControls = memo(function CompareControls({
  searchQuery,
  onSearchQueryChange,
  powderThreshold,
  onPowderThresholdChange,
  windFilter,
  onWindFilterChange,
  activeQuickSort,
  onSelectQuickSort,
  unit,
  visibleCount,
  totalCount,
  hasActiveFilters,
  onResetFilters,
  canCompareTop,
  onCompareTop,
}: CompareControlsProps) {
  return (
    <div className="space-y-3 border-b border-border/60 px-6 pb-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Filter resorts, regions, countries…"
            aria-label="Filter resorts by name, region, or country"
            data-testid="compare-search-input"
            className="h-9 w-full rounded-xl border border-border/80 bg-surface-subtle/50 pr-8 pl-8 text-xs text-ink placeholder:text-ink-muted focus-visible:border-glacier focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier/40"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchQueryChange("")}
              aria-label="Clear resort filter"
              className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-elevated hover:text-ink"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted tabular-nums">
          <span>
            Showing <strong className="font-semibold text-ink">{visibleCount}</strong> of{" "}
            {totalCount}
          </span>
          {hasActiveFilters && (
            <Button size="sm" variant="ghost" onClick={onResetFilters}>
              Reset filters
            </Button>
          )}
          {canCompareTop && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onCompareTop}
              data-testid="compare-top-3-btn"
              className="inline-flex items-center gap-1.5"
            >
              <Columns3 className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
              Compare top 3
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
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
                    onClick={() => onPowderThresholdChange(option.key)}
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

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-ink-muted">Wind Hold:</span>
            <fieldset
              aria-label="Wind hold filter"
              className="cirque-glass-pill m-0 inline-flex items-center p-0.5"
            >
              {WIND_HOLD_FILTER_OPTIONS.map((option) => {
                const active = windFilter === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => onWindFilterChange(option.key)}
                    aria-pressed={active}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-xs font-medium transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                      active
                        ? "bg-surface text-ink shadow-xs dark:bg-surface-elevated"
                        : "text-ink-muted hover:text-ink",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
            <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
            Sort:
          </span>
          {QUICK_SORT_OPTIONS.map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant={activeQuickSort === key ? "primary" : "secondary"}
              aria-pressed={activeQuickSort === key}
              onClick={() => onSelectQuickSort(key)}
              className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
});
