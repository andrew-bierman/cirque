import {
  DASHBOARD_STORM_THRESHOLD_CM,
  type DashboardContinentFilter,
} from "@/lib/dashboard-utils";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { Search, Snowflake, X } from "lucide-react";

export interface DashboardFilterBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  continent: DashboardContinentFilter;
  onContinentChange: (value: DashboardContinentFilter) => void;
  stormsOnly: boolean;
  onToggleStormsOnly: () => void;
  activeStormCount: number;
  filteredCount: number;
  scopedTotalCount: number;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  unit: UnitSystem;
}

const REGION_OPTIONS: ReadonlyArray<{ key: DashboardContinentFilter; label: string }> = [
  { key: "all", label: "All Regions" },
  ...CONTINENT_OPTIONS.map((option) => ({ key: option.key, label: option.label })),
];

export function DashboardFilterBar({
  query,
  onQueryChange,
  continent,
  onContinentChange,
  stormsOnly,
  onToggleStormsOnly,
  activeStormCount,
  filteredCount,
  scopedTotalCount,
  hasActiveFilters,
  onResetFilters,
  unit,
}: DashboardFilterBarProps) {
  return (
    <div
      data-testid="dashboard-filter-bar"
      className="space-y-2.5 border-t border-border/70 bg-surface-subtle/30 px-4 py-3 sm:px-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            aria-label="Filter dashboard rankings"
            placeholder="Filter resort or region…"
            className="h-8 w-full rounded-full border border-border-strong/75 bg-surface pr-8 pl-8 text-xs text-ink placeholder:text-ink-muted focus:border-glacier focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label="Clear dashboard filter"
              className="absolute top-1/2 right-2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="button"
          aria-pressed={stormsOnly}
          onClick={onToggleStormsOnly}
          className={cn(
            "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
            stormsOnly
              ? "border-glacier bg-glacier-soft text-ink"
              : "border-border-strong/75 bg-surface text-ink-secondary hover:border-border-strong hover:text-ink",
          )}
        >
          <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
          <span>
            Storms ≥{formatSnow(DASHBOARD_STORM_THRESHOLD_CM, unit)} ({activeStormCount})
          </span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Filter rankings by region"
          className="flex flex-wrap items-center gap-1"
        >
          {REGION_OPTIONS.map((option) => {
            const active = continent === option.key;
            return (
              <button
                key={option.key}
                type="button"
                aria-pressed={active}
                onClick={() => onContinentChange(option.key)}
                className={cn(
                  "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                  active
                    ? "border-glacier/50 bg-glacier-soft text-ink"
                    : "border-border/70 bg-surface text-ink-muted hover:border-border-strong hover:text-ink",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        {hasActiveFilters && (
          <div className="flex items-center gap-2 text-xs text-ink-muted tabular-nums">
            <span>
              Showing {filteredCount} of {scopedTotalCount}
            </span>
            <button
              type="button"
              onClick={onResetFilters}
              aria-label="Reset dashboard filters"
              className="cursor-pointer font-medium text-glacier underline-offset-2 hover:underline"
            >
              Reset
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
