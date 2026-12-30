import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  deriveHeadToHeadVerdict,
  formatHeadToHeadBriefing,
} from "@/lib/compare-h2h-brief";
import { deriveHeadToHeadSummary } from "@/lib/compare-utils";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { WIND_RISK_VARIANT } from "@/lib/resort-header-utils";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem, SnowRange } from "@cirque/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Check, Columns3, Copy, Wind, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

function SnowComparisonRow({
  label,
  range,
  pct,
  isLeader,
  unit,
}: {
  label: string;
  range: SnowRange;
  pct: number;
  isLeader: boolean;
  unit: UnitSystem;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span className="text-ink-muted">{label}</span>
        <span className="flex items-baseline gap-1.5">
          <strong className={cn("font-semibold", isLeader ? "text-glacier" : "text-ink")}>
            {formatSnow(range.p50Cm, unit)}
          </strong>
          <span className="text-[11px] text-ink-muted">({formatSnowInterval(range, unit)})</span>
        </span>
      </div>
      <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
        {pct > 0 && (
          <div
            className={cn(
              "h-full rounded-full transition-all duration-200",
              isLeader ? "bg-glacier" : "bg-glacier/50",
            )}
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
    </div>
  );
}

function HeadToHeadCopyButton({
  items,
  unit,
}: {
  items: readonly CompareResortItem[];
  unit: UnitSystem;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    const text = formatHeadToHeadBriefing(items, unit);
    if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }, [items, unit]);

  return (
    <Button
      size="sm"
      variant="outline"
      data-testid="h2h-copy-button"
      onClick={handleCopy}
      aria-label={copied ? "Comparison summary copied" : "Copy comparison summary"}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : "Copy summary"}</span>
    </Button>
  );
}

export interface CompareHeadToHeadProps {
  items: readonly CompareResortItem[];
  unit: UnitSystem;
  onRemoveSlug: (slug: string) => void;
  onClearAll: () => void;
}

export const CompareHeadToHead = memo(function CompareHeadToHead({
  items,
  unit,
  onRemoveSlug,
  onClearAll,
}: CompareHeadToHeadProps) {
  const prefetchResort = usePrefetchResort();
  const summary = useMemo(() => deriveHeadToHeadSummary(items), [items]);
  const verdict = useMemo(() => deriveHeadToHeadVerdict(items, unit), [items, unit]);

  if (items.length === 0) {
    return null;
  }

  if (items.length === 1) {
    const single = items[0]!;
    return (
      <div
        data-testid="compare-head-to-head-tray"
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-glacier/35 bg-glacier-soft/40 px-4 py-2.5 text-xs"
      >
        <div className="flex items-center gap-2 text-ink">
          <Columns3 className="h-4 w-4 text-glacier" aria-hidden="true" />
          <span>
            <strong className="font-semibold">{single.name}</strong> pinned — pick 1 or 2 more
            resorts below to compare side-by-side.
          </span>
        </div>
        <Button size="sm" variant="ghost" onClick={onClearAll}>
          Clear
        </Button>
      </div>
    );
  }

  return (
    <Card data-testid="compare-head-to-head" className="border-glacier/35">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Columns3 className="h-4 w-4 text-glacier" aria-hidden="true" />
            <span>Head-to-Head Storm Comparison ({items.length})</span>
          </CardTitle>
          <CardDescription>
            {verdict ? (
              <span data-testid="h2h-verdict" className="font-medium text-ink tabular-nums">
                {verdict}
              </span>
            ) : (
              "Side-by-side snowfall intervals, crystal density, wind-hold risk, and model confidence."
            )}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <HeadToHeadCopyButton items={items} unit={unit} />
          <Button size="sm" variant="secondary" onClick={onClearAll}>
            Clear comparison
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        <div
          className={cn(
            "grid grid-cols-1 gap-3",
            items.length === 2 ? "md:grid-cols-2" : "md:grid-cols-3",
          )}
        >
          {items.map((item) => {
            const metrics = summary.metricsBySlug.get(item.slug);
            return (
              <div
                key={item.slug}
                data-testid={`h2h-card-${item.slug}`}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-border/70 bg-surface-subtle/35 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to="/forecast/$slug"
                      params={{ slug: item.slug }}
                      onMouseEnter={() => prefetchResort(item.slug)}
                      onFocus={() => prefetchResort(item.slug)}
                      className="inline-flex items-center gap-1 font-semibold text-ink hover:text-glacier hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier"
                    >
                      <span className="truncate">{item.name}</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </Link>
                    <p className="truncate text-xs text-ink-muted tabular-nums">
                      {item.region} · Mid {formatElevation(item.midElevationM, unit)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name} from comparison`}
                    onClick={() => onRemoveSlug(item.slug)}
                    className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="space-y-2.5">
                  <SnowComparisonRow
                    label="24h Snow"
                    range={item.snow24h}
                    pct={metrics?.snow24hPct ?? 0}
                    isLeader={Boolean(metrics?.leads24h)}
                    unit={unit}
                  />
                  <SnowComparisonRow
                    label="48h Snow"
                    range={item.snow48h}
                    pct={metrics?.snow48hPct ?? 0}
                    isLeader={Boolean(metrics?.leads48h)}
                    unit={unit}
                  />
                  <SnowComparisonRow
                    label="7d Snow"
                    range={item.snow7d}
                    pct={metrics?.snow7dPct ?? 0}
                    isLeader={Boolean(metrics?.leads7d)}
                    unit={unit}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs tabular-nums">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={metrics?.leadsScore ? "glacier" : "secondary"}>
                      Score {item.powderScore.toFixed(1)}
                    </Badge>
                    <SnowQualityBadge quality={item.snowQuality} compact />
                  </div>
                  <Badge variant={WIND_RISK_VARIANT[item.windHoldRisk]} className="capitalize">
                    <Wind className="h-3 w-3" aria-hidden="true" />
                    {item.windHoldRisk}
                  </Badge>
                </div>

                <p className="text-[11px] text-ink-secondary tabular-nums">
                  Mid {formatTemp(item.currentTempC, unit)} · {formatSlr(item.avgSlr24h)} SLR ·{" "}
                  {Math.round(item.confidencePct)}% consensus
                </p>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
});
