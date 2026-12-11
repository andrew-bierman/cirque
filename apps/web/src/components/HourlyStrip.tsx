import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type UnitSystem, formatSlr, formatSnow, formatTemp, formatWind } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { HourlyPoint } from "@cirque/contracts";
import { Snowflake, Wind } from "lucide-react";

export interface HourlyStripProps {
  hourly: HourlyPoint[];
  timezone: string;
  unit: UnitSystem;
}

function formatHourLabel(isoTime: string, timezone: string, index: number): string {
  if (index === 0) {
    return "Now";
  }
  try {
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      timeZone: timezone,
    }).format(new Date(isoTime));
  } catch {
    return new Date(isoTime).toISOString().slice(11, 16);
  }
}

export function HourlyStrip({ hourly, timezone, unit }: HourlyStripProps) {
  const slice = hourly.slice(0, 24);
  const maxSnow = Math.max(0.5, ...slice.map((h) => h.snowfallCm));

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <div>
          <CardTitle>Hourly Timeline</CardTitle>
          <CardDescription>
            Next 24h snowfall, wind, and crystal ratio
          </CardDescription>
        </div>
        <span className="text-xs font-medium text-ink-muted tabular-nums">
          {timezone.replace(/_/g, " ")}
        </span>
      </CardHeader>
      <CardContent className="pt-1 pb-4">
        <div
          tabIndex={0}
          aria-label="Hourly forecast timeline"
          className="cirque-scroll flex gap-1.5 overflow-x-auto rounded-xl px-1 pb-1.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          {slice.map((point, idx) => {
            const intensity = Math.min(1, point.snowfallCm / maxSnow);
            const hasSnow = point.snowfallCm >= 0.08;
            const isSnowyHour = point.snowfallCm >= 0.3;
            const isNow = idx === 0;
            return (
              <div
                key={point.time}
                className={cn(
                  "flex min-w-[76px] shrink-0 flex-col items-center justify-between gap-2 rounded-xl border px-2.5 py-2.5 text-center transition-colors duration-150",
                  isNow && isSnowyHour
                    ? "border-glacier/45 bg-glacier-soft text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-glacier/50 dark:bg-glacier/20 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.22)]"
                    : isNow
                      ? "border-border-strong bg-surface/85 shadow-2xs dark:border-glacier/35 dark:bg-surface-elevated/90 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.16)]"
                      : isSnowyHour
                        ? "border-glacier/25 bg-glacier-soft/75 hover:border-glacier/45 hover:bg-glacier-soft dark:border-glacier/25 dark:bg-glacier/14 dark:hover:border-glacier/45 dark:hover:bg-glacier/22"
                        : "border-transparent hover:border-border hover:bg-surface-subtle/60 dark:hover:border-border dark:hover:bg-surface-elevated/65",
                )}
              >
                <span
                  className={cn(
                    "text-[11px] font-medium tabular-nums",
                    isNow ? "font-semibold text-glacier" : "text-ink-secondary",
                  )}
                >
                  {formatHourLabel(point.time, timezone, idx)}
                </span>

                <div className="flex flex-col items-center gap-0.5">
                  <Snowflake
                    className={cn(
                      "h-3.5 w-3.5 transition-opacity duration-150",
                      hasSnow ? "text-glacier" : "text-ink-muted",
                    )}
                    style={{ opacity: hasSnow ? 0.55 + intensity * 0.45 : 0.45 }}
                    aria-hidden="true"
                  />
                  <span
                    className={cn(
                      "text-xs font-semibold tabular-nums",
                      hasSnow ? "text-ink" : "text-ink-muted",
                    )}
                  >
                    {hasSnow ? formatSnow(point.snowfallCm, unit, { decimals: 1 }) : "—"}
                  </span>
                </div>

                <span className="text-xs font-medium text-ink tabular-nums">
                  {formatTemp(point.tempC, unit)}
                </span>

                <div className="flex flex-col items-center gap-0.5 text-[11px] text-ink-muted tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Wind className="h-3 w-3" aria-hidden="true" />
                    {formatWind(point.windKph, unit)}
                  </span>
                  <span>
                    {point.windGustKph > point.windKph + 4
                      ? `G ${formatWind(point.windGustKph, unit).replace(/ (mph|kph)/, "")}`
                      : formatSlr(point.slr)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
