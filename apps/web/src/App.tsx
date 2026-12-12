import { AlertsBanner } from "@/components/AlertsBanner";
import { DailyForecastList } from "@/components/DailyForecastList";
import { HourlyStrip } from "@/components/HourlyStrip";
import { ModelComparison } from "@/components/ModelComparison";
import { MountainReportCard } from "@/components/MountainReportCard";
import { MountainTelemetrySection } from "@/components/MountainTelemetrySection";
import { ResortHeader } from "@/components/ResortHeader";
import { SnowfallChart } from "@/components/SnowfallChart";
import { SnowpackCard } from "@/components/SnowpackCard";
import { type AppTab, TopBar } from "@/components/TopBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fetchAccuracy,
  fetchAlerts,
  fetchCompare,
  fetchForecast,
  fetchObservations,
  fetchPointForecast,
  fetchResorts,
} from "@/lib/api";
import { pointLocationToResort } from "@/lib/fixtures";
import {
  type SavedMountain,
  createSavedPointId,
  isMountainSaved,
  savedMountainsAtom,
  selectedResortAtom,
  themeAtom,
  toggleSavedMountainAtom,
  unitAtom,
} from "@/lib/store";
import { applyThemeToDocument } from "@/lib/theme";
import { cn } from "@/lib/utils";
import {
  type BandForecast,
  type ElevationBandKey,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
  getResortBySlug,
} from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { AlertCircle, ArrowLeft, MapPin, RefreshCw } from "lucide-react";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";

const DEFAULT_RESORT_SLUG = RESORTS_CATALOG[0]?.slug ?? "alta";

const LazyDashboardView = lazy(() =>
  import("@/components/DashboardView").then((mod) => ({ default: mod.DashboardView })),
);

const LazyMapView = lazy(() =>
  import("@/components/MapView").then((mod) => ({ default: mod.MapView })),
);

const LazyCompareView = lazy(() =>
  import("@/components/CompareView").then((mod) => ({ default: mod.CompareView })),
);

const LazyAccuracyDashboard = lazy(() =>
  import("@/components/AccuracyDashboard").then((mod) => ({ default: mod.AccuracyDashboard })),
);

export interface AppProps {
  activeTab?: AppTab;
  routeSlug?: string;
  selectedBand?: ElevationBandKey;
  pointLocation?: SearchLocationResult | null;
}

function getAtmosphericSkyClass(
  activeTab: AppTab,
  forecast: ForecastResponse | undefined,
  band: BandForecast | undefined,
): string {
  if (activeTab !== "forecast" || !forecast || !band) {
    return "alpine-sky-clear";
  }
  if (forecast.briefing.powderDayAlert || band.snow24h.p50Cm >= 15 || band.powderScore >= 8.5) {
    return "alpine-sky-powder";
  }
  if (band.snow24h.p50Cm >= 2 || forecast.briefing.windHoldRisk !== "low") {
    return "alpine-sky-storm";
  }
  return "alpine-sky-clear";
}

function ForecastSkeleton() {
  return (
    <div className="space-y-8 sm:space-y-10">
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <Skeleton className="h-10 w-72" />
            <Skeleton className="h-4 w-56" />
          </div>
          <Skeleton className="h-12 w-72 rounded-full" />
        </div>
        <Skeleton className="h-72 w-full rounded-3xl" />
      </div>
      <div className="space-y-4">
        <Skeleton className="h-36 w-full" />
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-80 lg:col-span-7" />
          <Skeleton className="h-80 lg:col-span-5" />
        </div>
      </div>
      <Skeleton className="h-80 w-full" />
    </div>
  );
}

function MapSkeleton() {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Skeleton className="h-10 w-64 rounded-full" />
        <Skeleton className="h-10 w-48 rounded-full" />
      </div>
      <Skeleton className="h-[580px] w-full rounded-3xl" />
    </div>
  );
}

function CompareSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-4 w-80" />
      </CardHeader>
      <CardContent className="space-y-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </CardContent>
    </Card>
  );
}

function AccuracySkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-72 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-9 w-48 rounded-full" />
      </div>
      <div className="flex flex-wrap gap-2">
        {[0, 1, 2, 3, 4, 5].map((idx) => (
          <Skeleton key={idx} className="h-7 w-24 rounded-full" />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-12">
        <Skeleton className="h-96 lg:col-span-7" />
        <Skeleton className="h-96 lg:col-span-5" />
      </div>
    </div>
  );
}

export function App({
  activeTab = "forecast",
  routeSlug,
  selectedBand = "mid",
  pointLocation = null,
}: AppProps) {
  const navigate = useNavigate();

  const [storedSlug, setStoredSlug] = useAtom(selectedResortAtom);
  const [unit, setUnit] = useAtom(unitAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const savedMountains = useAtomValue(savedMountainsAtom);
  const toggleSavedMountain = useSetAtom(toggleSavedMountainAtom);
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    setIsHydrated(true);
  }, []);

  const effectiveStoredSlug = isHydrated ? storedSlug : DEFAULT_RESORT_SLUG;
  const effectiveUnit = isHydrated ? unit : "imperial";
  const effectiveTheme = isHydrated ? theme : "light";
  const effectiveSavedMountains = isHydrated ? savedMountains : [];

  const normalizedRouteSlug =
    routeSlug && routeSlug !== "point" ? routeSlug : undefined;
  const selectedSlug = normalizedRouteSlug ?? effectiveStoredSlug;

  useEffect(() => {
    if (normalizedRouteSlug) {
      setStoredSlug(normalizedRouteSlug);
    }
  }, [normalizedRouteSlug, setStoredSlug]);

  useEffect(() => {
    if (isHydrated) {
      applyThemeToDocument(theme);
    }
  }, [isHydrated, theme]);

  const resortsQuery = useQuery({
    queryKey: ["resorts"],
    queryFn: ({ signal }) => fetchResorts({ signal }),
    staleTime: 1000 * 60 * 30,
  });

  const resorts = resortsQuery.data?.data ?? RESORTS_CATALOG;

  const activeResort = useMemo(() => {
    return (
      resorts.find((r) => r.slug === selectedSlug) ??
      getResortBySlug(selectedSlug) ??
      resorts[0] ??
      RESORTS_CATALOG[0]
    );
  }, [resorts, selectedSlug]);

  const curatedForecastQuery = useQuery({
    queryKey: ["forecast", activeResort.slug],
    queryFn: ({ signal }) => fetchForecast(activeResort.slug, { signal }),
    enabled: !pointLocation,
    staleTime: 1000 * 60 * 10,
  });

  const pointForecastQuery = useQuery({
    queryKey: [
      "point-forecast",
      pointLocation?.latitude,
      pointLocation?.longitude,
      pointLocation?.elevationM,
      pointLocation?.name,
    ],
    queryFn: ({ signal }) => {
      if (!pointLocation) {
        throw new Error("No point location selected");
      }
      return fetchPointForecast(pointLocation, { signal });
    },
    enabled: Boolean(pointLocation),
    staleTime: 1000 * 60 * 10,
  });

  const alertsQuery = useQuery({
    queryKey: ["alerts", activeResort.slug],
    queryFn: ({ signal }) => fetchAlerts(activeResort.slug, { signal }),
    enabled: activeTab === "forecast" && !pointLocation,
    staleTime: 1000 * 60 * 10,
  });

  const observationsQuery = useQuery({
    queryKey: ["observations", activeResort.slug],
    queryFn: ({ signal }) => fetchObservations(activeResort.slug, { signal }),
    enabled: (activeTab === "forecast" || activeTab === "map") && !pointLocation,
    staleTime: 1000 * 60 * 10,
  });

  const compareQuery = useQuery({
    queryKey: ["compare"],
    queryFn: ({ signal }) => fetchCompare({ signal }),
    enabled: activeTab === "dashboard" || activeTab === "compare" || activeTab === "map",
    staleTime: 1000 * 60 * 10,
  });

  const accuracyQuery = useQuery({
    queryKey: ["accuracy", activeResort.region],
    queryFn: ({ signal }) => fetchAccuracy(undefined, { signal }),
    enabled: activeTab === "accuracy",
    staleTime: 1000 * 60 * 30,
  });

  const handleToggleUnit = () => {
    setUnit((prev) => (prev === "imperial" ? "metric" : "imperial"));
  };

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleSelectResort = (slug: string) => {
    setStoredSlug(slug);
    void navigate({
      to: "/forecast/$slug",
      params: { slug },
    });
  };

  const navigateToPointForecast = (loc: SearchLocationResult) => {
    void navigate({
      to: "/forecast/$slug",
      params: { slug: "point" },
      search: {
        lat: loc.latitude,
        lon: loc.longitude,
        elevationM: Math.round(loc.elevationM),
        name: loc.name,
        region: loc.region,
        country: loc.country,
        timezone: loc.timezone,
      },
    });
  };

  const handleSelectLocation = (loc: SearchLocationResult) => {
    if (loc.isCurated && loc.slug) {
      handleSelectResort(loc.slug);
    } else {
      navigateToPointForecast(loc);
    }
  };

  const handleSelectSavedMountain = (mountain: SavedMountain) => {
    if (mountain.kind === "curated") {
      handleSelectResort(mountain.slug);
      return;
    }
    navigateToPointForecast({
      name: mountain.name,
      region: mountain.region ?? "Alpine",
      country: mountain.country ?? "",
      latitude: mountain.latitude,
      longitude: mountain.longitude,
      elevationM: mountain.elevationM,
      timezone: mountain.timezone ?? "UTC",
      isCurated: false,
    });
  };

  const activePointId = pointLocation ? createSavedPointId(pointLocation) : undefined;

  const activeSavedTarget: SavedMountain = useMemo(() => {
    if (pointLocation) {
      return {
        kind: "point",
        id: createSavedPointId(pointLocation),
        name: pointLocation.name,
        latitude: pointLocation.latitude,
        longitude: pointLocation.longitude,
        elevationM: pointLocation.elevationM,
        region: pointLocation.region,
        country: pointLocation.country,
        timezone: pointLocation.timezone,
      };
    }
    return {
      kind: "curated",
      slug: activeResort.slug,
      name: activeResort.name,
      region: activeResort.region,
      country: activeResort.country,
    };
  }, [activeResort, pointLocation]);

  const isCurrentSaved = isMountainSaved(effectiveSavedMountains, activeSavedTarget);

  const handleSelectBand = (band: ElevationBandKey) => {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        band,
      }),
    });
  };

  const forecast = pointLocation ? pointForecastQuery.data : curatedForecastQuery.data?.data;
  const forecastIsError = pointLocation ? pointForecastQuery.isError : curatedForecastQuery.isError;
  const forecastError = pointLocation ? pointForecastQuery.error : curatedForecastQuery.error;
  const forecastIsPending = pointLocation
    ? pointForecastQuery.isPending
    : curatedForecastQuery.isPending;

  const displayResort: Resort = useMemo(() => {
    if (!pointLocation) {
      return activeResort;
    }
    const base = pointLocationToResort(pointLocation);
    if (!forecast) {
      return base;
    }
    return {
      ...base,
      bands: {
        base: {
          ...base.bands.base,
          elevationM: forecast.bands.base.elevationM,
          elevationFt: forecast.bands.base.elevationFt,
        },
        mid: {
          ...base.bands.mid,
          elevationM: forecast.bands.mid.elevationM,
          elevationFt: forecast.bands.mid.elevationFt,
        },
        summit: {
          ...base.bands.summit,
          elevationM: forecast.bands.summit.elevationM,
          elevationFt: forecast.bands.summit.elevationFt,
        },
      },
    };
  }, [activeResort, forecast, pointLocation]);

  const isOfflinePreview = Boolean(
    curatedForecastQuery.data?.fromFallback ||
      compareQuery.data?.fromFallback ||
      accuracyQuery.data?.fromFallback ||
      resortsQuery.data?.fromFallback ||
      forecast?.provenance.cacheStatus === "fallback",
  );

  const activeBandForecast = forecast?.bands[selectedBand];

  const skyClass = getAtmosphericSkyClass(activeTab, forecast, activeBandForecast);

  return (
    <div
      className={cn(
        "min-h-screen bg-canvas text-ink transition-[background-image] duration-500",
        skyClass,
      )}
    >
      <TopBar
        resorts={resorts}
        selectedSlug={activeResort.slug}
        onSelectResort={handleSelectResort}
        onSelectLocation={handleSelectLocation}
        savedMountains={effectiveSavedMountains}
        onSelectSavedMountain={handleSelectSavedMountain}
        activePointId={activePointId}
        pointLocationName={pointLocation?.name}
        unit={effectiveUnit}
        onToggleUnit={handleToggleUnit}
        theme={effectiveTheme}
        onToggleTheme={handleToggleTheme}
        activeTab={activeTab}
        isOfflinePreview={isOfflinePreview}
      />

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {activeTab === "dashboard" && (
          <Suspense fallback={<DashboardSkeleton />}>
            <LazyDashboardView
              resorts={resorts}
              compareItems={compareQuery.data?.data ?? []}
              isLoading={compareQuery.isPending}
              isError={compareQuery.isError}
              errorMessage={
                compareQuery.error instanceof Error
                  ? compareQuery.error.message
                  : undefined
              }
              onRetry={() => {
                void compareQuery.refetch();
              }}
              unit={effectiveUnit}
              selectedSlug={activeResort.slug}
              savedMountains={effectiveSavedMountains}
              onToggleSaveMountain={toggleSavedMountain}
            />
          </Suspense>
        )}

        {activeTab === "forecast" &&
          (forecastIsError ? (
            <Card className="border-rose/30">
              <CardContent className="flex flex-col items-start justify-between gap-4 pt-6 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      Unable to load forecast for {displayResort.name}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {forecastError instanceof Error
                        ? forecastError.message
                        : "Unexpected API error"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {pointLocation && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleSelectResort(activeResort.slug)}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Back to {activeResort.name}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      pointLocation ? pointForecastQuery.refetch() : curatedForecastQuery.refetch()
                    }
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : forecastIsPending || !forecast || !activeBandForecast ? (
            <ForecastSkeleton />
          ) : (
            <div className="space-y-8 sm:space-y-10">
              {/* Section 1: Hero */}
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
                      onClick={() => handleSelectResort(activeResort.slug)}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Return to {activeResort.name}
                    </Button>
                  </div>
                ) : (
                  <AlertsBanner
                    alerts={alertsQuery.data?.alerts ?? []}
                    timezone={forecast.timezone}
                  />
                )}

                <ResortHeader
                  resort={displayResort}
                  forecast={forecast}
                  selectedBand={selectedBand}
                  onSelectBand={handleSelectBand}
                  unit={effectiveUnit}
                  isSaved={isCurrentSaved}
                  onToggleSave={() => toggleSavedMountain(activeSavedTarget)}
                />
              </div>

              {/* Section 2: Forecast Timeline Bento */}
              <section aria-label="Forecast timeline" className="space-y-4 sm:space-y-5">
                <HourlyStrip
                  hourly={activeBandForecast.hourly}
                  timezone={forecast.timezone}
                  unit={effectiveUnit}
                />

                <div className="grid items-stretch gap-5 lg:grid-cols-12">
                  <div className="min-w-0 lg:col-span-7">
                    <SnowfallChart
                      band={activeBandForecast}
                      timezone={forecast.timezone}
                      unit={effectiveUnit}
                    />
                  </div>
                  <div className="min-w-0 lg:col-span-5">
                    <DailyForecastList daily={activeBandForecast.daily} unit={effectiveUnit} />
                  </div>
                </div>
              </section>

              {/* Section 3: Mountain Telemetry — Progressive Disclosure */}
              <section aria-label="Mountain telemetry">
                <MountainTelemetrySection
                  forecast={forecast}
                  band={activeBandForecast}
                  selectedBand={selectedBand}
                  unit={effectiveUnit}
                />
              </section>

              {/* Section 4: Storm Briefing & Verification Context */}
              <section aria-label="Storm briefing and verification" className="space-y-4 sm:space-y-5">
                <MountainReportCard
                  forecast={forecast}
                  selectedBand={selectedBand}
                  unit={effectiveUnit}
                  observations={pointLocation ? undefined : observationsQuery.data?.data?.stations}
                  alerts={pointLocation ? [] : (alertsQuery.data?.alerts ?? [])}
                />

                <div className="grid items-stretch gap-5 lg:grid-cols-12">
                  <div className="min-w-0 lg:col-span-7">
                    <ModelComparison models={forecast.models} unit={effectiveUnit} />
                  </div>
                  <div className="min-w-0 lg:col-span-5">
                    <SnowpackCard
                      observations={pointLocation ? undefined : observationsQuery.data?.data}
                      isLoading={!pointLocation && observationsQuery.isPending}
                      unit={effectiveUnit}
                    />
                  </div>
                </div>
              </section>

              <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-xs text-ink-muted">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>Sources: {forecast.provenance.dataSources.join(" • ")}</span>
                  <nav aria-label="Footer links" className="flex items-center gap-3">
                    <Link
                      to="/about"
                      className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                    >
                      About Cirque
                    </Link>
                    <Link
                      to="/privacy"
                      className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                    >
                      Privacy
                    </Link>
                  </nav>
                </div>
                <span className="tabular-nums">
                  {forecast.provenance.engineVersion} • {forecast.provenance.mlModelVersion} •{" "}
                  cache: {forecast.provenance.cacheStatus}
                </span>
              </footer>
            </div>
          ))}

        {activeTab === "map" &&
          (compareQuery.isError ? (
            <Card className="border-rose/30">
              <CardContent className="flex items-center justify-between gap-4 pt-6">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-rose" aria-hidden="true" />
                  <p className="text-sm text-ink">
                    {compareQuery.error instanceof Error
                      ? compareQuery.error.message
                      : "Failed to load map snow data"}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => compareQuery.refetch()}>
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : isHydrated ? (
            <Suspense fallback={<MapSkeleton />}>
              <LazyMapView
                resorts={resorts}
                compareItems={compareQuery.data?.data ?? []}
                observations={observationsQuery.data?.data?.stations ?? []}
                isLoading={compareQuery.isPending}
                unit={effectiveUnit}
                theme={effectiveTheme}
                selectedSlug={activeResort.slug}
                activePointLocation={pointLocation}
                activeForecast={forecast}
                onSelectResort={handleSelectResort}
                onSelectLocation={handleSelectLocation}
              />
            </Suspense>
          ) : (
            <MapSkeleton />
          ))}

        {activeTab === "compare" &&
          (compareQuery.isError ? (
            <Card className="border-rose/30">
              <CardContent className="flex items-center justify-between gap-4 pt-6">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-rose" aria-hidden="true" />
                  <p className="text-sm text-ink">
                    {compareQuery.error instanceof Error
                      ? compareQuery.error.message
                      : "Failed to load resort comparison"}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => compareQuery.refetch()}>
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Suspense fallback={<CompareSkeleton />}>
              <LazyCompareView
                items={compareQuery.data?.data ?? []}
                isLoading={compareQuery.isPending}
                unit={effectiveUnit}
                selectedSlug={activeResort.slug}
                onSelectResort={handleSelectResort}
                savedMountains={effectiveSavedMountains}
                onToggleSaveMountain={toggleSavedMountain}
              />
            </Suspense>
          ))}

        {activeTab === "accuracy" &&
          (accuracyQuery.isError ? (
            <Card className="border-rose/30">
              <CardContent className="flex items-center justify-between gap-4 pt-6">
                <div className="flex items-center gap-3">
                  <AlertCircle className="h-5 w-5 text-rose" aria-hidden="true" />
                  <p className="text-sm text-ink">
                    {accuracyQuery.error instanceof Error
                      ? accuracyQuery.error.message
                      : "Failed to load accuracy scorecard"}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => accuracyQuery.refetch()}>
                  Retry
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Suspense fallback={<AccuracySkeleton />}>
              <LazyAccuracyDashboard
                scorecard={accuracyQuery.data?.data}
                isLoading={accuracyQuery.isPending}
                unit={effectiveUnit}
              />
            </Suspense>
          ))}
      </main>
    </div>
  );
}

export default App;
