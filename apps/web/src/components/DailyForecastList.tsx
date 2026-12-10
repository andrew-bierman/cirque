import { SnowQualityBadge } from "@/components/SnowQualityBadge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type UnitSystem,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
} from "@/lib/units";
import type { DailySummary } from "@cirque/contracts";

export interface DailyForecastListProps {
  daily: DailySummary[];
  unit: UnitSystem;
}

export function DailyForecastList({ daily, unit }: DailyForecastListProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>10-Day Alpine Outlook</CardTitle>
        <CardDescription>
          Overnight vs daytime splits, confidence scores, and snow crystal density
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="divide-y divide-border">
          {daily.map((day) => (
            <div
              key={day.date}
              className="grid grid-cols-1 gap-3 px-6 py-3.5 sm:grid-cols-12 sm:items-center"
            >
              <div className="sm:col-span-3">
                <div className="flex items-baseline justify-between sm:block">
                  <p className="text-sm font-semibold text-ink">{day.dayName}</p>
                  <p className="text-xs text-ink-muted">{day.date}</p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 sm:col-span-3">
                <div>
                  <p className="text-base font-semibold text-ink tabular-nums">
                    {formatSnow(day.snow.p50Cm, unit)}
                  </p>
                  <p className="text-[11px] text-ink-muted tabular-nums">
                    {formatSnowInterval(day.snow, unit)}
                  </p>
                </div>
                <SnowQualityBadge quality={day.snowQuality} compact />
              </div>

              <div className="flex items-center gap-4 text-xs text-ink-secondary tabular-nums sm:col-span-3">
                <div>
                  <span className="text-ink-muted">Night: </span>
                  <span className="font-medium text-ink">
                    {formatSnow(day.overnightSnowCm, unit)}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">Day: </span>
                  <span className="font-medium text-ink">
                    {formatSnow(day.daytimeSnowCm, unit)}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">SLR </span>
                  <span className="font-medium text-ink">{formatSlr(day.avgSlr)}</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 sm:col-span-3 sm:justify-end">
                <div className="flex items-center gap-2">
                  <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-subtle">
                    <div
                      className="h-full rounded-full bg-glacier"
                      style={{ width: `${Math.min(100, Math.max(0, day.confidencePct))}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-ink-muted tabular-nums">
                    {day.confidencePct}%
                  </span>
                </div>
                <span className="text-xs font-medium text-ink-secondary tabular-nums">
                  {formatTemp(day.tempMinC, unit)} / {formatTemp(day.tempMaxC, unit)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
