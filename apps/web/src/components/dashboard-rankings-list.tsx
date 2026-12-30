import { MlHoldoutLeaderboard } from "@/components/ml-holdout-leaderboard";
import { PowderAlertsCard } from "@/components/powder-alerts-card";
import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { getOldRankingLabel } from "@/lib/data-source";
import { isTypingTarget } from "@/lib/keyboard-shortcuts";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { nextRankingIndex } from "@/lib/ranking-nav";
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
import { Link } from "@tanstack/react-router";
import { memo, useCallback, useEffect, useRef } from "react";
import {
  ArrowRight,
  Bookmark,
  Compass,
  ShieldCheck,
  TableProperties,
} from "lucide-react";

export const DashboardHeaderBar = memo(function DashboardHeaderBar({
  dashboard,
  featuredCount,
  resortsCount,
  effectiveDefaultToDashboard,
  onToggleDefaultToDashboard,
}: {
  dashboard: DashboardResponse | undefined;
  featuredCount: number;
  resortsCount: number;
  effectiveDefaultToDashboard: boolean;
  onToggleDefaultToDashboard: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
          Mountain Forecast Dashboard
        </h1>
        <p className="text-xs text-ink-muted tabular-nums sm:text-sm">
          {dashboard
            ? `${featuredCount} featured resorts · ${dashboard.totalResortsTracked} tracked · ${dashboard.activeStormCount} active ${dashboard.activeStormCount === 1 ? "storm" : "storms"}`
            : `${featuredCount} featured resorts · ${resortsCount} tracked peaks · Elevation-calibrated consensus`}
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
        <button
          type="button"
          role="switch"
          aria-checked={effectiveDefaultToDashboard}
          onClick={onToggleDefaultToDashboard}
          className={cn(
            "cirque-glass-pill inline-flex h-9 items-center gap-2.5 px-3.5 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
            effectiveDefaultToDashboard
              ? "border-glacier/40 bg-glacier-soft/75 text-ink"
              : "text-ink-secondary hover:text-ink",
          )}
        >
          <span>Default to Dashboard</span>
          <span
            aria-hidden="true"
            className={cn(
              "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors",
              effectiveDefaultToDashboard
                ? "border-glacier bg-glacier"
                : "border-border-strong bg-surface-subtle",
            )}
          >
            <span
              className={cn(
                "inline-block h-3 w-3 rounded-full bg-surface shadow-2xs transition-transform",
                effectiveDefaultToDashboard ? "translate-x-4" : "translate-x-0.5",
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
  );
});

export const DashboardQuickJumpStrip = memo(function DashboardQuickJumpStrip({
  quickJumpResorts,
  compareBySlug,
  selectedSlug,
  unit,
}: {
  quickJumpResorts: Resort[];
  compareBySlug: Map<string, CompareResortItem>;
  selectedSlug: string;
  unit: UnitSystem;
}) {
  const prefetchResort = usePrefetchResort();

  return (
    <nav aria-label="Quick resort jump links" className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-medium text-ink-muted">Jump:</span>
      {quickJumpResorts.map((resort) => {
        const live = compareBySlug.get(resort.slug);
        const isSelected = resort.slug === selectedSlug;
        return (
          <Link
            key={resort.slug}
            to="/forecast/$slug"
            params={{ slug: resort.slug }}
            onMouseEnter={() => prefetchResort(resort.slug)}
            onFocus={() => prefetchResort(resort.slug)}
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
  );
});

export const DashboardTelemetrySidebar = memo(function DashboardTelemetrySidebar({
  resorts,
  items,
  unavailableResorts,
  unit,
}: {
  resorts: Resort[];
  items: CompareResortItem[];
  unavailableResorts: Resort[];
  unit: UnitSystem;
}) {
  return (
    <div className="min-w-0 space-y-5 lg:col-span-5">
      <PowderAlertsCard
        resorts={resorts}
        items={items}
        unavailableResorts={unavailableResorts}
        unit={unit}
      />

      <MlHoldoutLeaderboard variant="compact" showAccuracyLink unit={unit} />

      <div className="rounded-2xl border border-border bg-surface/90 shadow-xs">
        <div className="p-6 pb-2">
          <h2 className="text-lg font-semibold tracking-tight text-ink">Telemetry Workspaces</h2>
          <p className="text-xs text-ink-muted">
            Direct views across terrain, storm matrix, and SNOTEL verification
          </p>
        </div>
        <div className="px-0 pb-2">
          <div className="divide-y divide-border border-t border-border">
            <Link
              to="/map"
              className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glacier sm:text-sm"
            >
              <span className="flex items-center gap-2.5 font-medium text-ink">
                <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />
                3D Terrain &amp; Avalanche Slope Map
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            </Link>
            <Link
              to="/compare"
              className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glacier sm:text-sm"
            >
              <span className="flex items-center gap-2.5 font-medium text-ink">
                <TableProperties className="h-4 w-4 text-glacier" aria-hidden="true" />
                Multi-Resort Storm Comparison Matrix
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            </Link>
            <Link
              to="/accuracy"
              className="flex items-center justify-between gap-3 px-6 py-3 text-xs transition-colors hover:bg-surface-subtle/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glacier sm:text-sm"
            >
              <span className="flex items-center gap-2.5 font-medium text-ink">
                <ShieldCheck className="h-4 w-4 text-glacier" aria-hidden="true" />
                SNOTEL Verification &amp; Storm Replay
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
});

interface RankingRowProps {
  item: CompareResortItem;
  rank: number;
  isSaved: boolean;
  isSelected: boolean;
  oldLabel: string | null;
  unit: UnitSystem;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
  onPrefetchResort: (slug: string) => void;
}

// Rows are memoized so a `now` tick or a single save toggle re-renders one row instead of ~100.
const MobileRankingRow = memo(function MobileRankingRow({
  item,
  rank,
  isSaved,
  isSelected,
  oldLabel,
  unit,
  onToggleSaveMountain,
  onPrefetchResort,
}: RankingRowProps) {
  const idx = rank - 1;
  return (
    <div
      data-ranking-row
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
            data-ranking-link
            to="/forecast/$slug"
            params={{ slug: item.slug }}
            onMouseEnter={() => onPrefetchResort(item.slug)}
            onFocus={() => onPrefetchResort(item.slug)}
            className="block truncate text-sm font-semibold text-ink hover:text-glacier"
          >
            {item.name}
          </Link>
          <p className="truncate text-[11px] text-ink-muted tabular-nums">
            {item.region} · {formatElevation(item.midElevationM, unit)} ·{" "}
            {formatSlr(item.avgSlr24h)}
            {oldLabel && ` · ${oldLabel}`}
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
});

const DesktopRankingRow = memo(function DesktopRankingRow({
  item,
  rank,
  isSaved,
  isSelected,
  oldLabel,
  unit,
  onToggleSaveMountain,
  onPrefetchResort,
}: RankingRowProps) {
  const idx = rank - 1;
  return (
    <tr
      data-ranking-row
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
              data-ranking-link
              to="/forecast/$slug"
              params={{ slug: item.slug }}
              onMouseEnter={() => onPrefetchResort(item.slug)}
              onFocus={() => onPrefetchResort(item.slug)}
              className="font-semibold text-ink transition-colors hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              {item.name}
            </Link>
            <p className="truncate text-[11px] text-ink-muted tabular-nums">
              {item.region} · {formatElevation(item.midElevationM, unit)} ·{" "}
              {formatSlr(item.avgSlr24h)}
        {oldLabel && ` · ${oldLabel}`}
            </p>
          </div>
        </div>
      </td>
      <td className="px-2.5 py-3 text-right font-medium text-ink tabular-nums">
        {formatSnow(item.snow24h.p50Cm, unit)}
      </td>
      <td className="px-2.5 py-3 text-right tabular-nums">
        <p className="font-semibold text-ink">{formatSnow(item.snow48h.p50Cm, unit)}</p>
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
        <div className="flex flex-col items-end gap-0.5">
          <Badge variant={item.powderScore >= 8 ? "glacier" : "secondary"}>
            {item.powderScore.toFixed(1)}
          </Badge>
          <span className="text-[10px] text-ink-muted">
            {Math.round(item.confidencePct)}% conf
          </span>
        </div>
      </td>
    </tr>
  );
});

export const DashboardRankingsList = memo(function DashboardRankingsList({
  rankedItems,
  now,
  savedCuratedSlugs,
  selectedSlug,
  unit,
  onToggleSaveMountain,
}: {
  rankedItems: CompareResortItem[];
  now: number | null;
  savedCuratedSlugs: ReadonlySet<string>;
  selectedSlug: string;
  unit: UnitSystem;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prefetchResort = usePrefetchResort();
  const toggleRef = useRef(onToggleSaveMountain);
  useEffect(() => {
    toggleRef.current = onToggleSaveMountain;
  }, [onToggleSaveMountain]);
  const stableToggle = useCallback((mountain: SavedMountain) => toggleRef.current(mountain), []);

  // j/k (and arrows) move focus between visible rows, from anywhere on the page when not typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const container = containerRef.current;
      if (!container) return;
      const el = event.target instanceof HTMLElement ? event.target : null;
      if (
        isTypingTarget(
          el && {
            tagName: el.tagName,
            isContentEditable: el.isContentEditable,
            role: el.getAttribute("role"),
          },
        )
      ) {
        return;
      }
      const links = Array.from(
        container.querySelectorAll<HTMLElement>("[data-ranking-link]"),
      ).filter((link) => link.getClientRects().length > 0);
      if (links.length === 0) return;
      const row = el?.closest("[data-ranking-row]") ?? null;
      const inList = row !== null && container.contains(row);
      const current = inList
        ? links.findIndex((link) => link.closest("[data-ranking-row]") === row)
        : -1;
      if (event.key === "s" && inList) {
        row?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.click();
        event.preventDefault();
        return;
      }
      // Arrow keys only steer once focus is already in the list; j/k can enter it.
      const next = nextRankingIndex(current, event.key, links.length, inList);
      if (next === null) return;
      event.preventDefault();
      const target = links[next];
      target?.focus();
      target?.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div ref={containerRef}>
      {/* Mobile Compact Rankings */}
      <div className="divide-y divide-border border-t border-border sm:hidden">
        {rankedItems.map((item, idx) => (
          <MobileRankingRow
            key={item.slug}
            item={item}
            rank={idx + 1}
            isSaved={savedCuratedSlugs.has(item.slug)}
            isSelected={item.slug === selectedSlug}
            oldLabel={getOldRankingLabel(item, now)}
            unit={unit}
            onToggleSaveMountain={stableToggle}
            onPrefetchResort={prefetchResort}
          />
        ))}
      </div>

      {/* Desktop / Tablet Rankings Table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[540px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary">
              <th scope="col" className="w-10 py-2.5 pr-2 pl-6">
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
            {rankedItems.map((item, idx) => (
              <DesktopRankingRow
                key={item.slug}
                item={item}
                rank={idx + 1}
                isSaved={savedCuratedSlugs.has(item.slug)}
                isSelected={item.slug === selectedSlug}
                oldLabel={getOldRankingLabel(item, now)}
                unit={unit}
                onToggleSaveMountain={stableToggle}
                onPrefetchResort={prefetchResort}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
});
