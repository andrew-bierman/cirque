import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type UnitSystem,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { DailySummary } from "@cirque/contracts";
import { useState } from "react";

export interface DailyForecastListProps {
  daily: DailySummary[];
  unit: UnitSystem;
  selectedDate?: string | null;
  onSelectDay?: (date: string | null) => void;
  availableHourlyDates?: Set<string>;
}

type HorizonWindow = "7d" | "all";

export function DailyForecastList({
  daily,
  unit,
  selectedDate = null,
  onSelectDay,
  availableHourlyDates,
}: DailyForecastListProps) {
  const [horizon, setHorizon] = useState<HorizonWindow>("7d");
  const hasExtended = daily.length > 7;
  const visibleDays = horizon === "7d" ? daily.slice(0, 7) : daily;

  const minTempC = visibleDays.length > 0 ? Math.min(...visibleDays.map((d) => d.tempMinC)) : 0;
  const maxTempC = visibleDays.length > 0 ? Math.max(...visibleDays.map((d) => d.tempMaxC)) : 1;
  const tempSpan = Math.max(1, maxTempC - minTempC);
  const maxSnowP90Cm = Math.max(
    1,
    ...visibleDays.map((d) => Math.max(d.snow.p90Cm, d.snow.p50Cm)),
  );
  const totalSnowCm = visibleDays.reduce((sum, d) => sum + d.snow.p50Cm, 0);

  if (daily.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Snowfall Outlook</CardTitle>
          <CardDescription>
            Daily snowfall outlook is not available for this location yet.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div className="min-w-0 flex-1">
          <CardTitle>{visibleDays.length}-Day Snowfall Outlook</CardTitle>
          <CardDescription className="tabular-nums">
            {formatSnow(totalSnowCm, unit)} expected total • p50 with p10–p90 range bars
            {onSelectDay ? " • Tap a day for hourly" : ""}
          </CardDescription>
        </div>

        {hasExtended && (
          <Tabs
            value={horizon}
            onValueChange={(v) => setHorizon(v as HorizonWindow)}
            className="shrink-0"
          >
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

      <CardContent className="px-0 pb-2">
        <div className="divide-y divide-border/60 border-t border-border/60">
          {visibleDays.map((day, idx) => {
            const tempLeftPct = Math.max(
              0,
              Math.min(88, ((day.tempMinC - minTempC) / tempSpan) * 100),
            );
            const tempWidthPct = Math.min(
              100 - tempLeftPct,
              Math.max(12, ((day.tempMaxC - day.tempMinC) / tempSpan) * 100),
            );

            const p50Pct = Math.max(0, Math.min(100, (day.snow.p50Cm / maxSnowP90Cm) * 100));
            const p10Pct = Math.max(0, Math.min(p50Pct, (day.snow.p10Cm / maxSnowP90Cm) * 100));
            const p90Pct = Math.max(p50Pct, Math.min(100, (day.snow.p90Cm / maxSnowP90Cm) * 100));
            const rangeWidthPct = day.snow.p90Cm > 0.2 ? Math.max(6, p90Pct - p10Pct) : 0;

            const isHourlyAvailable =
              Boolean(onSelectDay) && (!availableHourlyDates || availableHourlyDates.has(day.date));
            const isSelected = Boolean(isHourlyAvailable && selectedDate === day.date);

            const rowClassName = cn(
              "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-3 text-left transition-colors sm:grid-cols-[9.5rem_minmax(0,1fr)_10.5rem] sm:px-6",
              isHourlyAvailable && "cursor-pointer hover:bg-surface-subtle/55 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-glacier",
              isSelected && "bg-glacier-soft/55 hover:bg-glacier-soft/75 dark:bg-glacier/14 dark:hover:bg-glacier/20",
            );

            const rowContent = (
              <>
                {/* Day & Quality */}
                <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span
                        className={cn(
                          "text-sm font-semibold",
                          isSelected ? "text-glacier" : "text-ink",
                        )}
                      >
                        {day.dayName}
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-[11px] text-ink-muted tabular-nums">
                        <span className="hidden sm:inline">{day.date.slice(0, 5)}</span>
                        {day.date.slice(5)}
                      </span>
                      {idx >= 7 && (
                        <span className="rounded-full bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                          Ext
                        </span>
                      )}
                    </div>
                  </div>
                  <SnowQualityBadge quality={day.snowQuality} compact className="shrink-0 sm:hidden" />
                </div>

                {/* Temperature Low–High Range */}
                <div className="flex shrink-0 items-center justify-end gap-2 tabular-nums sm:order-3">
                  <span className="w-8 text-right text-xs text-ink-muted">
                    {formatTemp(day.tempMinC, unit)}
                  </span>
                  <div
                    role="img"
                    className="relative h-1.5 w-14 overflow-hidden rounded-full bg-surface-subtle sm:w-16"
                    aria-label={`Temperature range from ${formatTemp(day.tempMinC, unit)} to ${formatTemp(day.tempMaxC, unit)}`}
                  >
                    <div
                      className="absolute top-0 h-full rounded-full bg-gradient-to-r from-sky-500 via-cyan-400 to-amber-400"
                      style={{
                        left: `${tempLeftPct}%`,
                        width: `${tempWidthPct}%`,
                      }}
                    />
                  </div>
                  <span className="w-8 text-right text-xs font-semibold text-ink">
                    {formatTemp(day.tempMaxC, unit)}
                  </span>
                </div>

                {/* Snowfall p50 + p10–p90 Range Bar */}
                <div className="col-span-2 flex items-center gap-3 sm:col-span-1 sm:order-2">
                  <SnowQualityBadge quality={day.snowQuality} compact className="hidden shrink-0 sm:inline-flex" />

                  <span
                    className={cn(
                      "w-11 shrink-0 text-right text-sm font-semibold tabular-nums",
                      day.snow.p50Cm >= 8 ? "text-glacier" : "text-ink",
                    )}
                  >
                    {formatSnow(day.snow.p50Cm, unit)}
                  </span>

                  <div
                    role="img"
                    className="relative h-2 flex-1 overflow-hidden rounded-full bg-surface-subtle"
                    aria-label={`Expected snow ${formatSnow(day.snow.p50Cm, unit)}, p10 to p90 range ${formatSnowInterval(day.snow, unit)}, ${Math.round(day.confidencePct)}% confidence`}
                  >
                    {rangeWidthPct > 0 && (
                      <div
                        className="absolute top-0 h-full rounded-full border border-glacier/35 bg-glacier/25"
                        style={{
                          left: `${Math.min(100 - rangeWidthPct, p10Pct)}%`,
                          width: `${rangeWidthPct}%`,
                        }}
                      />
                    )}
                    {day.snow.p50Cm > 0.2 && (
                      <div
                        className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-glacier shadow-2xs"
                        style={{
                          left: `${Math.max(3, Math.min(97, p50Pct))}%`,
                        }}
                      />
                    )}
                  </div>

                  <span className="w-16 shrink-0 text-right text-[11px] text-ink-muted tabular-nums">
                    {formatSnowInterval(day.snow, unit)}
                  </span>
                  <span
                    className="hidden w-9 shrink-0 text-right text-[10px] text-ink-muted/80 tabular-nums md:inline"
                    title={`${Math.round(day.confidencePct)}% model confidence`}
                  >
                    {Math.round(day.confidencePct)}%
                  </span>
                </div>
              </>
            );

            if (isHourlyAvailable && onSelectDay) {
              return (
                <button
                  key={day.date}
                  type="button"
                  aria-pressed={isSelected}
                  data-daily-date={day.date}
                  onClick={() => onSelectDay(isSelected ? null : day.date)}
                  className={rowClassName}
                >
                  {rowContent}
                </button>
              );
            }

            return (
              <div key={day.date} className={rowClassName}>
                {rowContent}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
