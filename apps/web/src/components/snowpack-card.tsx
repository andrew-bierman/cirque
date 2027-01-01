import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatReading, formatTimeWithAge } from "@/lib/data-source";
import { deriveStationSnowpackInsights } from "@/lib/snowpack-metrics";
import { type UnitSystem, formatElevation, formatSnow, formatSwe, formatTemp } from "@/lib/units";
import type { ObservationsResponse, SnotelObservation } from "@cirque/contracts";
import { AlertCircle, Droplets, Radio, RefreshCw } from "lucide-react";
import { memo, useMemo } from "react";

export interface SnowpackCardProps {
  observations?: ObservationsResponse;
  isLoading: boolean;
  /** True when the observations request failed and no cached stations exist. */
  isError?: boolean;
  onRetry?: () => void;
  unit: UnitSystem;
  timezone: string;
  now: number | null;
  embedded?: boolean;
}

const LOADING_LABEL = "Loading SNOTEL observations";

const StationObservationBlock = memo(function StationObservationBlock({
  station,
  unit,
  timezone,
  now,
}: {
  station: SnotelObservation;
  unit: UnitSystem;
  timezone: string;
  now: number | null;
}) {
  const insights = useMemo(() => deriveStationSnowpackInsights(station), [station]);

  return (
    <div className="py-4 first:pt-4 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div>
          <p className="text-sm font-semibold text-ink">{station.stationName}</p>
          <p className="text-xs text-ink-muted tabular-nums">
            {station.network} {station.stationId} • {formatElevation(station.elevationM, unit)}
          </p>
          <p className="text-xs text-ink-muted tabular-nums">
            Read {formatTimeWithAge(station.observedAt, timezone, now)}
          </p>
        </div>
        <span className="text-xs font-medium text-ink-secondary tabular-nums">
          Station {formatReading(station, "tempC", (value) => formatTemp(value, unit))}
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
            {formatReading(station, "sweMm", (value) => formatSwe(value, unit))}
          </p>
        </div>
        <div>
          <p className="text-xs text-ink-muted">24h depth gain</p>
          <p className="mt-0.5 text-lg font-semibold text-glacier tabular-nums">
            {formatReading(station, "snow24hCm", (value) => formatSnow(value, unit))}
          </p>
        </div>
        <div>
          <p className="text-xs text-ink-muted">72h depth gain</p>
          <p className="mt-0.5 text-lg font-semibold text-ink tabular-nums">
            {formatReading(station, "snow72hCm", (value) => formatSnow(value, unit))}
          </p>
        </div>
      </div>

      {(insights.densityPct !== null || insights.recent24hSharePct !== null) && (
        <div
          data-testid={`snowpack-insights-${station.stationId}`}
          className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-border/60 bg-surface-subtle/40 px-3 py-1.5 text-[11px] text-ink-secondary tabular-nums"
        >
          {insights.densityPct !== null && insights.densityLabel && (
            <span className="inline-flex items-center gap-1.5">
              <Droplets className="h-3 w-3 text-glacier" aria-hidden="true" />
              <span>
                Pack density <strong className="font-semibold text-ink">{insights.densityPct}%</strong>{" "}
                ({insights.densityLabel})
              </span>
            </span>
          )}
          {insights.recent24hSharePct !== null && (
            <span>
              <strong className="font-semibold text-ink">{insights.recent24hSharePct}%</strong> of
              72h storm fell in past 24h
            </span>
          )}
        </div>
      )}
    </div>
  );
});

export function SnowpackCard({
  observations,
  isLoading,
  isError = false,
  onRetry,
  unit,
  timezone,
  now,
  embedded = false,
}: SnowpackCardProps) {
  const unavailableStations = observations?.unavailableStations;
  const silentStations = useMemo(() => {
    if (!unavailableStations || unavailableStations.length === 0) return "";
    let out = "";
    for (let i = 0; i < unavailableStations.length; i++) {
      if (i > 0) out += ", ";
      out += unavailableStations[i]!.stationName;
    }
    return out;
  }, [unavailableStations]);

  if (isLoading) {
    if (embedded) {
      return (
        <div role="status" aria-busy="true" aria-label={LOADING_LABEL} className="space-y-3">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-24 w-full" />
        </div>
      );
    }
    return (
      <Card
        role="status"
        aria-busy="true"
        aria-label={LOADING_LABEL}
        className="flex h-full flex-col"
      >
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
  const isUnavailable = isError || silentStations !== "";

  const body =
    stations.length === 0 && isUnavailable ? (
      <div
        role="group"
        aria-label="SNOTEL observations unavailable"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-surface-subtle/50 px-4 py-4 text-xs text-ink-secondary"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
          <div>
            <p className="font-semibold text-ink">SNOTEL observations unavailable</p>
            <p className="text-ink-muted">
              {silentStations
                ? `No snow depth reading in the last 24 hours from ${silentStations}.`
                : "Could not load station measurements."}{" "}
              Modeled snowpack estimates are still shown.
            </p>
          </div>
        </div>
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            aria-label="Retry loading SNOTEL observations"
            onClick={onRetry}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        )}
      </div>
    ) : stations.length === 0 ? (
      <div className="rounded-xl border border-border/60 bg-surface-subtle/50 px-4 py-6 text-center text-xs text-ink-muted">
        No USDA NRCS SNOTEL stations are linked to this mountain; tracking modeled SWE and elevation snowpack estimates.
      </div>
    ) : (
      <div className="divide-y divide-border/70 border-t border-border/70">
        {stations.map((station) => (
          <StationObservationBlock
            key={station.stationId}
            station={station}
            unit={unit}
            timezone={timezone}
            now={now}
          />
        ))}
        {silentStations && (
          <p className="pt-4 text-xs text-ink-secondary">
            No snow depth reading in the last 24 hours from {silentStations}.
          </p>
        )}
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
