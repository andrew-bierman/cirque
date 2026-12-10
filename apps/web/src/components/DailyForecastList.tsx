import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type UnitSystem,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { DailySummary } from "@cirque/contracts";

export interface DailyForecastListProps {
  daily: DailySummary[];
  unit: UnitSystem;
}

export function DailyForecastList({ daily, unit }: DailyForecastListProps) {
  const minTempC = daily.length > 0 ? Math.min(...daily.map((d) => d.tempMinC)) : 0;
  const maxTempC = daily.length > 0 ? Math.max(...daily.map((d) => d.tempMaxC)) : 1;
  const tempSpan = Math.max(1, maxTempC - minTempC);
  const maxSnowCm = Math.max(1, ...daily.map((d) => d.snow.p50Cm));
  const totalSnowCm = daily.reduce((sum, d) => sum + d.snow.p50Cm, 0);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{daily.length}-Day Extended Outlook</CardTitle>
          <Badge variant="glacier" className="tabular-nums">
            Total: {formatSnow(totalSnowCm, unit)}
          </Badge>
        </div>
        <CardDescription>
          Free 15-day extended snowfall, overnight vs daytime splits, confidence scores, and
          Apple-style temperature &amp; snow ranges
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="divide-y divide-border/70">
          {daily.map((day, idx) => {
            const rawLeft = ((day.tempMinC - minTempC) / tempSpan) * 100;
            const rawWidth = Math.max(10, ((day.tempMaxC - day.tempMinC) / tempSpan) * 100);
            const barWidthPct = Math.min(100, rawWidth);
            const barLeftPct = Math.max(0, Math.min(100 - barWidthPct, rawLeft));
            const snowFillPct =
              day.snow.p50Cm > 0.2
                ? Math.max(8, Math.min(100, (day.snow.p50Cm / maxSnowCm) * 100))
                : 0;

            return (
              <div
                key={day.date}
                className="grid grid-cols-1 gap-3 px-6 py-3.5 transition-colors hover:bg-surface-subtle/40 sm:grid-cols-12 sm:items-center"
              >
                <div className="sm:col-span-2">
                  <div className="flex items-baseline justify-between sm:block">
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-semibold text-ink">{day.dayName}</p>
                      {idx >= 7 && (
                        <span className="rounded-full bg-surface-subtle px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">
                          Ext
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted tabular-nums">{day.date}</p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 sm:col-span-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-baseline gap-2 tabular-nums">
                      <p
                        className={cn(
                          "min-w-[3.25rem] text-base font-semibold tabular-nums",
                          day.snow.p50Cm >= 8 ? "text-glacier" : "text-ink",
                        )}
                      >
                        {formatSnow(day.snow.p50Cm, unit)}
                      </p>
                      <p className="text-[11px] text-ink-muted tabular-nums">
                        {formatSnowInterval(day.snow, unit)}
                      </p>
                    </div>
                    <div className="h-1 w-20 overflow-hidden rounded-full bg-surface-subtle">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-sky-400 to-blue-500"
                        style={{ width: `${snowFillPct}%` }}
                      />
                    </div>
                  </div>
                  <SnowQualityBadge quality={day.snowQuality} compact />
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs text-ink-secondary tabular-nums sm:col-span-3">
                  <div className="whitespace-nowrap">
                    <span className="text-ink-muted">Night </span>
                    <span className="font-medium text-ink tabular-nums">
                      {formatSnow(day.overnightSnowCm, unit)}
                    </span>
                  </div>
                  <div className="whitespace-nowrap">
                    <span className="text-ink-muted">Day </span>
                    <span className="font-medium text-ink tabular-nums">
                      {formatSnow(day.daytimeSnowCm, unit)}
                    </span>
                  </div>
                  <div className="whitespace-nowrap">
                    <span className="text-ink-muted">SLR </span>
                    <span className="font-medium text-ink tabular-nums">
                      {formatSlr(day.avgSlr)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 sm:col-span-4 sm:justify-end">
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="w-9 text-right text-xs font-medium text-ink-muted tabular-nums">
                      {formatTemp(day.tempMinC, unit)}
                    </span>
                    <div
                      className="relative h-1.5 w-24 overflow-hidden rounded-full bg-surface-subtle sm:w-28"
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
                    <span className="w-9 text-right text-xs font-semibold text-ink tabular-nums">
                      {formatTemp(day.tempMaxC, unit)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span
                      className="min-w-[36px] text-right text-[11px] font-medium text-ink-muted tabular-nums"
                      title={`Forecast confidence: ${day.confidencePct}%`}
                    >
                      {day.confidencePct}%
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
