import { AccuracyDashboard } from "@/components/accuracy-dashboard";
import { CompareView } from "@/components/compare-view";
import { DashboardView } from "@/components/dashboard-view";
import { ForecastView } from "@/components/forecast-view";
import { SiteFooter } from "@/components/site-footer";
import { type AppTab, TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fetchAccuracy,
  fetchAlerts,
  fetchCompare,
  fetchDashboard,
  fetchForecast,
  fetchObservations,
  fetchPointForecast,
  fetchResorts,
} from "@/lib/api";
import { pointLocationToResort } from "@/lib/fixtures";
import { formatCachedAgeLabel, useOnlineStatus } from "@/lib/query-persistence";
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
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { AlertCircle, WifiOff } from "lucide-react";
import { type ReactNode, Suspense, lazy, useEffect, useMemo, useState } from "react";
import { isChunkLoadError, tryChunkReload } from "./router";

const DEFAULT_RESORT_SLUG = RESORTS_CATALOG[0]?.slug ?? "alta";

function lazyWithReload<P extends object>(
  loader: () => Promise<{ default: (props: P) => ReactNode }>,
) {
  return lazy(async () => {
    try {
      return await loader();
    } catch (err) {
      if (isChunkLoadError(err) && tryChunkReload()) {
        await new Promise<void>(() => {});
      }
      throw err;
    }
  });
}

type MapViewProps = Parameters<typeof import("@/components/map-view").MapView>[0];

const LazyMapView = lazyWithReload<MapViewProps>(() =>
  import("@/components/map-view").then((mod) => ({ default: mod.MapView })),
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

  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: ({ signal }) => fetchDashboard({ signal }),
    enabled: activeTab === "dashboard",
    staleTime: 1000 * 60 * 5,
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

  const rawForecast = pointLocation ? pointForecastQuery.data : curatedForecastQuery.data?.data;
  const forecast = isHydrated ? rawForecast : undefined;
  const forecastIsError = pointLocation ? pointForecastQuery.isError : curatedForecastQuery.isError;
  const forecastError = pointLocation ? pointForecastQuery.error : curatedForecastQuery.error;
  const forecastIsPending =
    !isHydrated ||
    (pointLocation ? pointForecastQuery.isPending : curatedForecastQuery.isPending);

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

  const isOnline = useOnlineStatus();

  const isOfflinePreview = Boolean(
    !isOnline ||
      curatedForecastQuery.data?.fromFallback ||
      compareQuery.data?.fromFallback ||
      dashboardQuery.data?.fromFallback ||
      accuracyQuery.data?.fromFallback ||
      resortsQuery.data?.fromFallback ||
      forecast?.provenance.cacheStatus === "fallback",
  );

  const latestDataUpdatedAt = Math.max(
    curatedForecastQuery.dataUpdatedAt,
    pointForecastQuery.dataUpdatedAt,
    dashboardQuery.dataUpdatedAt,
    compareQuery.dataUpdatedAt,
    accuracyQuery.dataUpdatedAt,
    resortsQuery.dataUpdatedAt,
  );
  const offlineStatusLabel = !isOnline
    ? `Offline · ${formatCachedAgeLabel(latestDataUpdatedAt)}`
    : null;

  const effectiveOfflinePreview = isHydrated && isOfflinePreview;
  const effectiveOfflineStatusLabel = isHydrated ? offlineStatusLabel : null;
  const activeBandForecast = forecast?.bands[selectedBand];

  const skyClass = isHydrated
    ? getAtmosphericSkyClass(activeTab, forecast, activeBandForecast)
    : "alpine-sky-clear";

  return (
    <div
      className={cn(
        "min-h-screen bg-canvas text-ink transition-[background-image] duration-500",
        skyClass,
      )}
    >
      <TopBar
        selectedSlug={activeResort.slug}
        onSelectLocation={handleSelectLocation}
        savedMountains={effectiveSavedMountains}
        onSelectSavedMountain={handleSelectSavedMountain}
        unit={effectiveUnit}
        onToggleUnit={handleToggleUnit}
        theme={effectiveTheme}
        onToggleTheme={handleToggleTheme}
        activeTab={activeTab}
        isOfflinePreview={effectiveOfflinePreview}
      />

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {effectiveOfflineStatusLabel && (
          <div className="mb-4 flex justify-end">
            <div
              role="status"
              data-testid="offline-status-indicator"
              className="inline-flex items-center gap-1.5 rounded-full border border-amber/35 bg-amber/10 px-3 py-1 text-xs font-medium text-ink-secondary tabular-nums"
            >
              <WifiOff className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
              <span>{effectiveOfflineStatusLabel}</span>
            </div>
          </div>
        )}
        {activeTab === "dashboard" && (
          <DashboardView
            resorts={resorts}
            dashboard={isHydrated ? dashboardQuery.data?.data : undefined}
            compareItems={isHydrated ? (compareQuery.data?.data ?? []) : []}
            isLoading={!isHydrated || (dashboardQuery.isPending && compareQuery.isPending)}
            isError={dashboardQuery.isError && compareQuery.isError}
            errorMessage={
              dashboardQuery.error instanceof Error
                ? dashboardQuery.error.message
                : compareQuery.error instanceof Error
                  ? compareQuery.error.message
                  : undefined
            }
            onRetry={() => {
              void dashboardQuery.refetch();
              void compareQuery.refetch();
            }}
            unit={effectiveUnit}
            selectedSlug={activeResort.slug}
            savedMountains={effectiveSavedMountains}
            onToggleSaveMountain={toggleSavedMountain}
          />
        )}

        {activeTab === "forecast" && (
          <ForecastView
            resort={displayResort}
            activeResortSlug={activeResort.slug}
            activeResortName={activeResort.name}
            forecast={forecast}
            activeBandForecast={activeBandForecast}
            selectedBand={selectedBand}
            onSelectBand={handleSelectBand}
            onReturnToResort={handleSelectResort}
            onRetry={() =>
              void (pointLocation ? pointForecastQuery.refetch() : curatedForecastQuery.refetch())
            }
            isPending={forecastIsPending}
            isError={forecastIsError}
            errorMessage={
              forecastError instanceof Error ? forecastError.message : undefined
            }
            pointLocation={pointLocation}
            unit={effectiveUnit}
            isSaved={isCurrentSaved}
            onToggleSave={() => toggleSavedMountain(activeSavedTarget)}
            alerts={pointLocation ? [] : (alertsQuery.data?.alerts ?? [])}
            observations={pointLocation ? undefined : observationsQuery.data?.data}
            observationsLoading={!pointLocation && observationsQuery.isPending}
            resorts={resorts}
            selectedSlug={activeResort.slug}
            onSelectResort={handleSelectResort}
            savedMountains={effectiveSavedMountains}
            onSelectSavedMountain={handleSelectSavedMountain}
            activePointId={activePointId}
          />
        )}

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
            <CompareView
              items={isHydrated ? (compareQuery.data?.data ?? []) : []}
              isLoading={!isHydrated || compareQuery.isPending}
              unit={effectiveUnit}
              selectedSlug={activeResort.slug}
              onSelectResort={handleSelectResort}
              savedMountains={effectiveSavedMountains}
              onToggleSaveMountain={toggleSavedMountain}
            />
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
            <AccuracyDashboard
              scorecard={accuracyQuery.data?.data}
              isLoading={accuracyQuery.isPending}
              unit={effectiveUnit}
            />
          ))}
      </main>

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SiteFooter
          metaRight={
            activeTab === "forecast" && forecast ? (
              <>
                <span>Sources: {forecast.provenance.dataSources.join(" • ")}</span>
                <span>
                  {forecast.provenance.engineVersion} • {forecast.provenance.mlModelVersion} • cache:{" "}
                  {forecast.provenance.cacheStatus}
                </span>
              </>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}

export default App;
