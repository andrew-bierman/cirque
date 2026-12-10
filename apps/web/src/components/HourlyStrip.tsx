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
        <span className="text-xs text-ink-muted">{timezone.replace("_", " ")}</span>
      </CardHeader>
      <CardContent className="pt-1 pb-4">
        <div className="cirque-scroll flex gap-1.5 overflow-x-auto px-1 pb-1.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)]">
          {slice.map((point, idx) => {
            const intensity = Math.min(1, point.snowfallCm / maxSnow);
            const hasSnow = point.snowfallCm >= 0.08;
            const isSnowyHour = point.snowfallCm >= 0.3;
            return (
              <div
                key={point.time}
                className={cn(
                  "flex min-w-[74px] shrink-0 flex-col items-center justify-between gap-2 rounded-xl px-2.5 py-2.5 text-center transition-colors",
                  isSnowyHour
                    ? "bg-glacier-soft/75"
                    : idx === 0
                      ? "bg-surface-subtle/80"
                      : "hover:bg-surface-subtle/45",
                )}
              >
                <span
                  className={cn(
                    "text-[11px] font-medium tabular-nums",
                    idx === 0 ? "text-glacier font-semibold" : "text-ink-secondary",
                  )}
                >
                  {formatHourLabel(point.time, timezone, idx)}
                </span>

                <div className="flex flex-col items-center gap-0.5">
                  <Snowflake
                    className={cn(
                      "h-3.5 w-3.5 transition-opacity",
                      hasSnow ? "text-glacier" : "text-ink-muted/35",
                    )}
                    style={{ opacity: hasSnow ? 0.45 + intensity * 0.55 : 0.4 }}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-ink tabular-nums">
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
