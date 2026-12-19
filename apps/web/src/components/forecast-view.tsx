import { AlertsBanner } from "@/components/alerts-banner";
import { DailyForecastList } from "@/components/daily-forecast-list";
import { ForecastTelemetryTabs } from "@/components/forecast-telemetry-tabs";
import { HourlyStrip } from "@/components/hourly-strip";
import { StaleDataRetryBanner } from "@/components/query-error-card";
import { ResortHeader } from "@/components/resort-header";
import { TravelCorridorCard } from "@/components/travel-corridor-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { type ForecastHorizon, deriveHourlyDays } from "@/lib/hourly";
import type { SavedMountain } from "@/lib/store";
import type { UnitSystem } from "@/lib/units";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  Resort,
  SearchLocationResult,
  WeatherAlert,
} from "@cirque/contracts";
import { AlertCircle, ArrowLeft, MapPin, RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";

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
  isPending: boolean;
  isError: boolean;
  errorMessage?: string;
  pointLocation: SearchLocationResult | null;
  unit: UnitSystem;
  isSaved: boolean;
  onToggleSave: () => void;
  alerts: WeatherAlert[];
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  resorts?: Resort[];
  selectedSlug?: string;
  onSelectResort?: (slug: string) => void;
  savedMountains?: SavedMountain[];
  onSelectSavedMountain?: (mountain: SavedMountain) => void;
  activePointId?: string;
}

export function ForecastSkeleton() {
  return (
    <div className="space-y-8">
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
  isPending,
  isError,
  errorMessage,
  pointLocation,
  unit,
  isSaved,
  onToggleSave,
  alerts,
  observations,
  observationsLoading,
  resorts,
  selectedSlug,
  onSelectResort,
  savedMountains,
  onSelectSavedMountain,
  activePointId,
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

  const handleHorizonChange = (next: ForecastHorizon) => {
    setHorizon(next);
    setSelectedDate(null);
  };

  const handleDailyDrilldown = (date: string | null) => {
    setSelectedDate(date);
    if (date) {
      hourlySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };
  if (isError && (!forecast || !activeBandForecast)) {
    return (
      <Card className="border-rose/30">
        <CardContent className="flex flex-col items-start justify-between gap-4 pt-6 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-ink">
                Unable to load forecast for {resort.name}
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

  if (!forecast || !activeBandForecast || isPending) {
    if (!forecast || !activeBandForecast) {
      return <ForecastSkeleton />;
    }
  }

  return (
    <div className="space-y-8">
      {isError && (
        <StaleDataRetryBanner
          message={
            errorMessage
              ? `Showing cached forecast — ${errorMessage}`
              : "Showing cached forecast — live refresh failed."
          }
          onRetry={onRetry}
        />
      )}
      {/* 1. Top Hero: Resort, Current Conditions, 48h Snow, Powder Score, Elevation Switcher */}
      <div className="space-y-4">
        {pointLocation ? (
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
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onReturnToResort(activeResortSlug)}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Return to {activeResortName}
            </Button>
          </div>
        ) : (
          <AlertsBanner alerts={alerts} timezone={forecast.timezone} />
        )}

        <ResortHeader
          resort={resort}
          forecast={forecast}
          observations={observations}
          selectedBand={selectedBand}
          onSelectBand={onSelectBand}
          unit={unit}
          isSaved={isSaved}
          onToggleSave={onToggleSave}
          resorts={resorts}
          selectedSlug={selectedSlug}
          onSelectResort={onSelectResort}
          savedMountains={savedMountains}
          onSelectSavedMountain={onSelectSavedMountain}
          activePointId={activePointId}
          pointLocationName={pointLocation?.name}
        />
      </div>

      {/* 2. Middle At-a-Glance: Hourly Strip + 7-Day Snowfall Range Bars */}
      <section aria-label="At-a-glance forecast" className="space-y-5">
        <div ref={hourlySectionRef}>
          <HourlyStrip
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
        <DailyForecastList
          daily={activeBandForecast.daily}
          unit={unit}
          selectedDate={selectedDate}
          onSelectDay={handleDailyDrilldown}
          availableHourlyDates={availableHourlyDates}
        />
      </section>

      {/* 3. Deep-Dive Telemetry: Crisp Segmented Tabs */}
      <section aria-label="Meteorological telemetry">
        <ForecastTelemetryTabs
          forecast={forecast}
          band={activeBandForecast}
          selectedBand={selectedBand}
          unit={unit}
          observations={pointLocation ? undefined : observations}
          observationsLoading={!pointLocation && observationsLoading}
          alerts={pointLocation ? [] : alerts}
          horizon={horizon}
          onHorizonChange={handleHorizonChange}
        />
      </section>

      {!pointLocation && <TravelCorridorCard resortSlug={resort.slug} />}
    </div>
  );
}
