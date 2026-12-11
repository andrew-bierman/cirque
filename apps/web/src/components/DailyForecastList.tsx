import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatSnowRange,
  formatTemp,
  formatWind,
  getSnowQualityMeta,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { DailySummary } from "@cirque/contracts";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

export interface DailyForecastListProps {
  daily: DailySummary[];
  unit: UnitSystem;
}

type HorizonWindow = "7d" | "all";

export function DailyForecastList({ daily, unit }: DailyForecastListProps) {
  const [horizon, setHorizon] = useState<HorizonWindow>("7d");
  const [expandedDates, setExpandedDates] = useState<Set<string>>(() => new Set());
  const hasExtended = daily.length > 7;
  const visibleDays = horizon === "7d" ? daily.slice(0, 7) : daily;

  const toggleDay = (date: string) => {
    setExpandedDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) {
        next.delete(date);
      } else {
        next.add(date);
      }
      return next;
    });
  };

  const minTempC = visibleDays.length > 0 ? Math.min(...visibleDays.map((d) => d.tempMinC)) : 0;
  const maxTempC = visibleDays.length > 0 ? Math.max(...visibleDays.map((d) => d.tempMaxC)) : 1;
  const tempSpan = Math.max(1, maxTempC - minTempC);
  const maxSnowCm = Math.max(1, ...visibleDays.map((d) => d.snow.p50Cm));
  const totalSnowCm = visibleDays.reduce((sum, d) => sum + d.snow.p50Cm, 0);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div className="min-w-0">
          <CardTitle>{visibleDays.length}-Day Daily Breakdown</CardTitle>
          <CardDescription className="tabular-nums">
            {formatSnow(totalSnowCm, unit)} total • p10–p90 &amp; night/day splits
          </CardDescription>
        </div>

        {hasExtended && (
          <Tabs value={horizon} onValueChange={(v) => setHorizon(v as HorizonWindow)}>
            <TabsList>
              <TabsTrigger value="7d" className="px-2.5 py-1 text-xs">
                7d
              </TabsTrigger>
              <TabsTrigger value="all" className="px-2.5 py-1 text-xs">
                {daily.length}d
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </CardHeader>

      <CardContent className="flex-1 px-0 pb-2">
        <div className="divide-y divide-border/60">
          {visibleDays.map((day, idx) => {
            const rawLeft = ((day.tempMinC - minTempC) / tempSpan) * 100;
            const rawWidth = Math.max(12, ((day.tempMaxC - day.tempMinC) / tempSpan) * 100);
            const barWidthPct = Math.min(100, rawWidth);
            const barLeftPct = Math.max(0, Math.min(100 - barWidthPct, rawLeft));
            const snowFillPct =
              day.snow.p50Cm > 0.2
                ? Math.max(8, Math.min(100, (day.snow.p50Cm / maxSnowCm) * 100))
                : 0;
            const isExpanded = expandedDates.has(day.date);
            const detailId = `daily-detail-${day.date}`;
            const qualityMeta = getSnowQualityMeta(day.snowQuality);

            return (
              <div key={day.date}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={detailId}
                  onClick={() => toggleDay(day.date)}
                  className="flex w-full cursor-pointer flex-col gap-1.5 px-5 py-2.5 text-left transition-colors hover:bg-surface-subtle/40 focus-visible:bg-surface-subtle/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier/50 focus-visible:ring-inset sm:px-6"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="text-sm font-semibold text-ink">{day.dayName}</span>
                      <span className="text-[11px] text-ink-muted tabular-nums">{day.date}</span>
                      {idx >= 7 && (
                        <span className="rounded-full bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                          Ext
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      <span className="w-8 text-right text-xs text-ink-muted">
                        {formatTemp(day.tempMinC, unit)}
                      </span>
                      <div
                        className="relative h-1.5 w-14 overflow-hidden rounded-full bg-surface-subtle sm:w-16"
                        aria-label={`Temperature range from ${formatTemp(day.tempMinC, unit)} to ${formatTemp(day.tempMaxC, unit)}`}
                      >
                        <div
                          className="absolute top-0 h-full rounded-full bg-gradient-to-r from-blue-500 via-cyan-400 to-amber-400"
                          style={{
                            left: `${barLeftPct}%`,
                            width: `${barWidthPct}%`,
                          }}
                        />
                      </div>
                      <span className="w-8 text-right text-xs font-semibold text-ink">
                        {formatTemp(day.tempMaxC, unit)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "min-w-[2.5rem] text-sm font-semibold tabular-nums",
                          day.snow.p50Cm >= 8 ? "text-glacier" : "text-ink",
                        )}
                      >
                        {formatSnow(day.snow.p50Cm, unit)}
                      </span>
                      <div className="hidden h-1 w-12 overflow-hidden rounded-full bg-surface-subtle sm:block">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-sky-400 to-blue-500"
                          style={{ width: `${snowFillPct}%` }}
                        />
                      </div>
                      <span className="truncate text-[11px] text-ink-muted tabular-nums">
                        {formatSnowInterval(day.snow, unit)} • N {formatSnow(day.overnightSnowCm, unit)} / D{" "}
                        {formatSnow(day.daytimeSnowCm, unit)} • {formatSlr(day.avgSlr)}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <SnowQualityBadge quality={day.snowQuality} compact />
                      <span
                        className="min-w-[2rem] text-right text-[11px] font-medium text-ink-muted tabular-nums"
                        title={`Forecast confidence: ${day.confidencePct}%`}
                      >
                        {day.confidencePct}%
                      </span>
                      <ChevronDown
                        className={cn(
                          "h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-150",
                          isExpanded && "rotate-180",
                        )}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                </button>

                {isExpanded && (
                  <div
                    id={detailId}
                    className="border-t border-border/50 bg-surface-subtle/30 px-5 py-3 text-xs sm:px-6"
                  >
                    <dl className="grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-3">
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">P10–P90 range</dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatSnowRange(day.snow, unit)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">Night / Day</dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatSnow(day.overnightSnowCm, unit)} / {formatSnow(day.daytimeSnowCm, unit)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">SLR &amp; Snow quality</dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatSlr(day.avgSlr)} • {qualityMeta.label}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">Snow line</dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatElevation(day.snowLineMinM, unit)}–{formatElevation(day.snowLineMaxM, unit)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">Ridge wind &amp; gusts</dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatWind(day.windMaxKph, unit)} / {formatWind(day.gustMaxKph, unit)}
                        </dd>
                      </div>
                    </dl>

                    {day.summary && (
                      <p className="mt-2.5 border-t border-border/40 pt-2 text-xs text-ink-secondary">
                        {day.summary}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
