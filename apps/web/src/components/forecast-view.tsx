import { AlertsBanner } from "@/components/alerts-banner";
import { DailyForecastList } from "@/components/daily-forecast-list";
import { ForecastTelemetryTabs } from "@/components/forecast-telemetry-tabs";
import { HourlyStrip } from "@/components/hourly-strip";
import { StaleDataRetryBanner } from "@/components/query-error-card";
import { ResortHeader } from "@/components/resort-header";
import { TrackRecordCard } from "@/components/track-record-card";
import { TravelCorridorCard } from "@/components/travel-corridor-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { preferredScrollBehavior } from "@/lib/a11y";
import { type AlertsSource, describeForecast } from "@/lib/data-source";
import { type ForecastHorizon, deriveHourlyDays } from "@/lib/hourly";
import type { UnitSystem } from "@/lib/units";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  Resort,
  SearchLocationResult,
} from "@cirque/contracts";
import { AlertCircle, ArrowLeft, MapPin, RefreshCw } from "lucide-react";
import { useStableCallback } from "@/lib/use-stable-callback";
import { memo, useMemo, useRef, useState } from "react";

// Horizon/day selection lives in ForecastView, so every change re-renders it. Memoizing these
// sections keeps heavy subtrees (charts, banners, hourly strip, queries) out of unrelated updates.
const MemoAlertsBanner = memo(AlertsBanner);
const MemoResortHeader = memo(ResortHeader);
const MemoHourlyStrip = memo(HourlyStrip);
const MemoDailyForecastList = memo(DailyForecastList);
const MemoForecastTelemetryTabs = memo(ForecastTelemetryTabs);
const MemoTrackRecordCard = memo(TrackRecordCard);
const MemoTravelCorridorCard = memo(TravelCorridorCard);

export interface ForecastViewProps {
  resort: Resort;
  activeResortSlug: string;
  activeResortName: string;
  forecast: ForecastResponse | undefined;
  activeBandForecast: BandForecast | undefined;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  onReturnToResort: (slug: string) => void;
  onRetry: () => void;
  isError: boolean;
  errorMessage?: string;
  pointLocation: SearchLocationResult | null;
  unit: UnitSystem;
  isSaved: boolean;
  onToggleSave: () => void;
  alerts: AlertsSource;
  now: number | null;
  onRetryAlerts?: () => void;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  /** True when observations failed to load and nothing is cached. */
  observationsError?: boolean;
  onRetryObservations?: () => void;
}

export function ForecastSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading forecast" className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <Skeleton className="h-10 w-72" />
            <Skeleton className="h-4 w-56" />
          </div>
          <Skeleton className="h-12 w-72 rounded-full" />
        </div>
        <Skeleton className="h-64 w-full rounded-3xl" />
      </div>
      <div className="space-y-5">
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-80 w-full rounded-2xl" />
      </div>
      <Skeleton className="h-96 w-full rounded-3xl" />
    </div>
  );
}

function ForecastErrorCard({
  resortName,
  errorMessage,
  pointLocation,
  activeResortSlug,
  activeResortName,
  onReturnToResort,
  onRetry,
}: {
  resortName: string;
  errorMessage?: string;
  pointLocation: SearchLocationResult | null;
  activeResortSlug: string;
  activeResortName: string;
  onReturnToResort: (slug: string) => void;
  onRetry: () => void;
}) {
  return (
    <Card className="border-rose/30">
      <CardContent className="flex flex-col items-start justify-between gap-4 pt-6 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose" aria-hidden="true" />
          <div>
            <p className="text-sm font-semibold text-ink">
              Unable to load forecast for {resortName}
            </p>
            <p className="text-xs text-ink-muted">
              {errorMessage ?? "Unexpected API error"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {pointLocation && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onReturnToResort(activeResortSlug)}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to {activeResortName}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ForecastStaleBanner({
  errorMessage,
  isError,
  onRetry,
  warning,
}: {
  errorMessage?: string;
  isError: boolean;
  onRetry: () => void;
  warning: string | null;
}) {
  if (isError) {
    const message = errorMessage
      ? `Showing cached forecast — ${errorMessage}`
      : "Showing cached forecast — live refresh failed.";
    return <StaleDataRetryBanner message={message} onRetry={onRetry} />;
  }
  if (!warning) {
    return null;
  }
  return <StaleDataRetryBanner message={warning} onRetry={onRetry} />;
}

function PointForecastBanner({
  activeResortName,
  activeResortSlug,
  onReturnToResort,
  pointLocation,
}: {
  activeResortName: string;
  activeResortSlug: string;
  onReturnToResort: (slug: string) => void;
  pointLocation: { latitude: number; longitude: number };
}) {
  return (
    <div className="cirque-glass-pill flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-glacier/25 bg-glacier-soft/50 px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-ink">
        <Badge variant="glacier">
          <MapPin className="h-3 w-3" aria-hidden="true" />
          Global Point Forecast
        </Badge>
        <span className="text-ink-secondary tabular-nums">
          {pointLocation.latitude.toFixed(3)}°, {pointLocation.longitude.toFixed(3)}°
        </span>
      </div>
      <Button variant="ghost" size="sm" onClick={() => onReturnToResort(activeResortSlug)}>
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Return to {activeResortName}
      </Button>
    </div>
  );
}

/** Apple Weather-inspired progressive disclosure forecast view for /forecast/$slug. */
export function ForecastView({
  resort,
  activeResortSlug,
  activeResortName,
  forecast,
  activeBandForecast,
  selectedBand,
  onSelectBand,
  onReturnToResort,
  onRetry,
  isError,
  errorMessage,
  pointLocation,
  unit,
  isSaved,
  onToggleSave,
  alerts,
  now,
  onRetryAlerts,
  observations,
  observationsLoading,
  observationsError = false,
  onRetryObservations,
}: ForecastViewProps) {
  const [horizon, setHorizon] = useState<ForecastHorizon>("24h");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const hourlySectionRef = useRef<HTMLDivElement>(null);

  const availableHourlyDates = useMemo(() => {
    if (!forecast || !activeBandForecast) return new Set<string>();
    return new Set(
      deriveHourlyDays(activeBandForecast.hourly, forecast.timezone).map((d) => d.date),
    );
  }, [activeBandForecast, forecast]);

  const handleHorizonChange = useStableCallback((next: ForecastHorizon) => {
    setHorizon(next);
    setSelectedDate(null);
  });

  const handleDailyDrilldown = useStableCallback((date: string | null) => {
    setSelectedDate(date);
    if (date) {
      hourlySectionRef.current?.scrollIntoView({
        behavior: preferredScrollBehavior(),
        block: "nearest",
      });
    }
  });
  const stableSelectBand = useStableCallback(onSelectBand);
  const stableToggleSave = useStableCallback(onToggleSave);
  const stableRetry = useStableCallback(onRetry);
  const stableReturnToResort = useStableCallback(onReturnToResort);
  const stableRetryAlerts = useStableCallback(() => {
    onRetryAlerts?.();
  });
  const stableRetryObservations = useStableCallback(() => {
    onRetryObservations?.();
  });
  const source = useMemo(
    () => (forecast ? describeForecast(forecast, now) : null),
    [forecast, now],
  );
  if (isError && (!forecast || !activeBandForecast)) {
    return (
      <ForecastErrorCard
        resortName={resort.name}
        errorMessage={errorMessage}
        pointLocation={pointLocation}
        activeResortSlug={activeResortSlug}
        activeResortName={activeResortName}
        onReturnToResort={stableReturnToResort}
        onRetry={stableRetry}
      />
    );
  }

  if (!forecast || !activeBandForecast || !source) {
    return <ForecastSkeleton />;
  }

  const isResortForecast = !pointLocation;

  return (
    <div className="space-y-8">
      <ForecastStaleBanner
        errorMessage={errorMessage}
        isError={isError}
        onRetry={stableRetry}
        warning={source.warning}
      />
      {/* 1. Top Hero: Resort, Current Conditions, 48h Snow, Powder Score, Elevation Switcher */}
      <div className="space-y-4">
        {pointLocation ? (
          <PointForecastBanner
            activeResortName={activeResortName}
            activeResortSlug={activeResortSlug}
            onReturnToResort={stableReturnToResort}
            pointLocation={pointLocation}
          />
        ) : (
          <MemoAlertsBanner source={alerts} timezone={forecast.timezone} now={now} />
        )}

        <MemoResortHeader
          resort={resort}
          forecast={forecast}
          madeLabel={source.madeLabel}
          observations={observations}
          selectedBand={selectedBand}
          onSelectBand={stableSelectBand}
          unit={unit}
          isSaved={isSaved}
          onToggleSave={stableToggleSave}
        />
      </div>

      {/* 2. Middle At-a-Glance: Hourly Strip + 7-Day Snowfall Range Bars */}
      <section aria-label="At-a-glance forecast" className="space-y-5">
        <div ref={hourlySectionRef}>
          <MemoHourlyStrip
            hourly={activeBandForecast.hourly}
            hourlyHighlights={activeBandForecast.hourlyHighlights}
            timezone={forecast.timezone}
            unit={unit}
            horizon={horizon}
            onHorizonChange={handleHorizonChange}
            selectedDate={selectedDate}
            onSelectDate={setSelectedDate}
          />
        </div>
        <MemoDailyForecastList
          daily={activeBandForecast.daily}
          unit={unit}
          selectedDate={selectedDate}
          onSelectDay={handleDailyDrilldown}
          availableHourlyDates={availableHourlyDates}
        />
      </section>

      {/* 3. Deep-Dive Telemetry: Crisp Segmented Tabs */}
      <section aria-label="Meteorological telemetry">
        <MemoForecastTelemetryTabs
          forecast={forecast}
          band={activeBandForecast}
          selectedBand={selectedBand}
          unit={unit}
          observations={isResortForecast ? observations : undefined}
          observationsLoading={isResortForecast && observationsLoading}
          observationsError={isResortForecast && observationsError}
          onRetryObservations={onRetryObservations ? stableRetryObservations : undefined}
          alerts={alerts}
          now={now}
          onRetryAlerts={onRetryAlerts ? stableRetryAlerts : undefined}
          horizon={horizon}
          onHorizonChange={handleHorizonChange}
        />
      </section>

      {isResortForecast && (
        <>
          <MemoTrackRecordCard resortSlug={resort.slug} unit={unit} />
          <MemoTravelCorridorCard resortSlug={resort.slug} />
        </>
      )}
    </div>
  );
}
