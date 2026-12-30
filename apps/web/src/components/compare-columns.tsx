import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { getOldRankingLabel } from "@/lib/data-source";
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
import type { CompareResortItem } from "@cirque/contracts";
import { type LegacyColumnDef, legacyCreateColumnHelper } from "@tanstack/react-table/legacy";
import { Link } from "@tanstack/react-router";
import { Bookmark, Check, Columns3 } from "lucide-react";

const columnHelper = legacyCreateColumnHelper<CompareResortItem>();

export function buildCompareColumns({
  savedCuratedSlugs,
  pinnedSlugs,
  unit,
  onToggleSaveMountain,
  onTogglePinCompare,
  now,
}: {
  savedCuratedSlugs: ReadonlySet<string>;
  pinnedSlugs: ReadonlySet<string>;
  unit: UnitSystem;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
  onTogglePinCompare: (slug: string) => void;
  now: number | null;
}): LegacyColumnDef<CompareResortItem>[] {
  return [
    columnHelper.accessor("name", {
      id: "name",
      header: "Mountain",
      cell: ({ row }) => {
        const item = row.original;
        const isSaved = savedCuratedSlugs.has(item.slug);
        const isPinned = pinnedSlugs.has(item.slug);
        const oldLabel = getOldRankingLabel(item, now);
        return (
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label={`Save ${item.name} locally`}
              aria-pressed={isSaved}
              title="Save locally on this device"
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
              title={
                isPinned
                  ? "Pinned in head-to-head comparison"
                  : "Pin to head-to-head comparison"
              }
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
            <Link
              to="/forecast/$slug"
              params={{ slug: item.slug }}
              className="group min-w-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
            >
              <p className="font-semibold text-ink transition-colors group-hover:text-glacier group-hover:underline">
                {item.name}
              </p>
              <p className="text-xs text-ink-secondary tabular-nums">
                {item.region} • Mid {formatElevation(item.midElevationM, unit)}
                {oldLabel && ` • ${oldLabel}`}
              </p>
            </Link>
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
          <p className="font-semibold text-ink">{formatSnow(row.original.snow24h.p50Cm, unit)}</p>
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
          <p className="font-semibold text-ink">{formatSnow(row.original.snow48h.p50Cm, unit)}</p>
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
          <p className="font-semibold text-ink">{formatSnow(row.original.snow7d.p50Cm, unit)}</p>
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
        <span className="text-xs font-medium text-ink">{formatSlr(row.original.avgSlr24h)}</span>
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
        <div className="flex flex-col items-end gap-0.5">
          <Badge
            variant={row.original.powderScore >= 8 ? "glacier" : "secondary"}
            className="tabular-nums"
          >
            {row.original.powderScore.toFixed(1)}
          </Badge>
          <span className="text-[10px] text-ink-muted tabular-nums">
            {Math.round(row.original.confidencePct)}% conf
          </span>
        </div>
      ),
    }),
  ] as LegacyColumnDef<CompareResortItem>[];
}
