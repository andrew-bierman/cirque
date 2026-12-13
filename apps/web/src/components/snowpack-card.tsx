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
  embedded?: boolean;
}

export function SnowpackCard({
  observations,
  isLoading,
  unit,
  embedded = false,
}: SnowpackCardProps) {
  if (isLoading) {
    if (embedded) {
      return (
        <div className="space-y-3">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-24 w-full" />
        </div>
      );
    }
    return (
      <Card className="flex h-full flex-col">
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

  const body =
    stations.length === 0 ? (
      <div className="rounded-xl border border-border/60 bg-surface-subtle/50 px-4 py-6 text-center text-xs text-ink-muted">
        No USDA NRCS SNOTEL stations are linked to this mountain; tracking modeled SWE and elevation snowpack estimates.
      </div>
    ) : (
      <div className="divide-y divide-border/70 border-t border-border/70">
        {stations.map((station) => (
          <div key={station.stationId} className="py-4 first:pt-4 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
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

            <div className="grid grid-cols-2 gap-4 border-t border-border/50 pt-3 sm:grid-cols-4">
              <div>
                <p className="text-xs text-ink-muted">Snow Depth</p>
                <p className="mt-0.5 text-lg font-semibold text-ink tabular-nums">
                  {formatSnow(station.snowDepthCm, unit)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">SWE</p>
                <p className="mt-0.5 text-lg font-semibold text-ink tabular-nums">
                  {formatSwe(station.sweMm, unit)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">24h Obs</p>
                <p className="mt-0.5 text-lg font-semibold text-glacier tabular-nums">
                  {formatSnow(station.snow24hCm, unit)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">72h Obs</p>
                <p className="mt-0.5 text-lg font-semibold text-ink tabular-nums">
                  {formatSnow(station.snow72hCm, unit)}
                </p>
              </div>
            </div>
          </div>
        ))}
      </div>
    );

  if (embedded) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-ink">USDA SNOTEL Ground Truth</h3>
            <p className="text-xs text-ink-muted">
              Automated station measurements used for bias correction and verification
            </p>
          </div>
          <Badge variant="alpine">
            <Radio className="h-3 w-3" aria-hidden="true" />
            Ground Truth
          </Badge>
        </div>
        {body}
      </div>
    );
  }

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <CardTitle>USDA SNOTEL Snowpack</CardTitle>
          <CardDescription>
            Automated station measurements used for bias correction and verification
          </CardDescription>
        </div>
        <Badge variant="alpine" className="shrink-0">
          <Radio className="h-3 w-3" aria-hidden="true" />
          Ground Truth
        </Badge>
      </CardHeader>

      <CardContent className="flex-1">{body}</CardContent>
    </Card>
  );
}
