import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { type UnitSystem, formatElevation, formatSnow, formatSwe, formatTemp } from "@/lib/units";
import type { ObservationsResponse } from "@cirque/contracts";
import { Radio } from "lucide-react";

export interface SnowpackCardProps {
  observations?: ObservationsResponse;
  isLoading: boolean;
  unit: UnitSystem;
}

export function SnowpackCard({ observations, isLoading, unit }: SnowpackCardProps) {
  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-4 w-64" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-24 w-full" />
        </CardContent>
      </Card>
    );
  }

  const stations = observations?.stations ?? [];

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>USDA SNOTEL Snowpack</CardTitle>
          <CardDescription>
            Live automated telemetry used for bias correction and verification
          </CardDescription>
        </div>
        <Badge variant="alpine">
          <Radio className="h-3 w-3" aria-hidden="true" />
          Ground Truth
        </Badge>
      </CardHeader>

      <CardContent>
        {stations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong bg-surface-subtle/40 px-4 py-6 text-center text-sm text-ink-muted">
            No USDA NRCS SNOTEL telemetry stations are linked to this international resort.
          </div>
        ) : (
          <div className="space-y-4">
            {stations.map((station) => (
              <div
                key={station.stationId}
                className="rounded-xl border border-border bg-surface-subtle/45 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <div>
                    <p className="text-sm font-semibold text-ink">{station.stationName}</p>
                    <p className="text-xs text-ink-muted tabular-nums">
                      {station.network} {station.stationId} •{" "}
                      {formatElevation(station.elevationM, unit)}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-ink-secondary tabular-nums">
                    Station {formatTemp(station.tempC, unit)}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <p className="text-[11px] text-ink-muted uppercase tracking-wider">
                      Snow Depth
                    </p>
                    <p className="text-lg font-semibold text-ink tabular-nums">
                      {formatSnow(station.snowDepthCm, unit)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-ink-muted uppercase tracking-wider">SWE</p>
                    <p className="text-lg font-semibold text-ink tabular-nums">
                      {formatSwe(station.sweMm, unit)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-ink-muted uppercase tracking-wider">24h Obs</p>
                    <p className="text-lg font-semibold text-glacier tabular-nums">
                      {formatSnow(station.snow24hCm, unit)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-ink-muted uppercase tracking-wider">72h Obs</p>
                    <p className="text-lg font-semibold text-ink tabular-nums">
                      {formatSnow(station.snow72hCm, unit)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
