import { AccuracyDashboard } from "@/components/accuracy-dashboard";
import { CompareView } from "@/components/compare-view";
import { DashboardView } from "@/components/dashboard-view";
import { ForecastView } from "@/components/forecast-view";
import { QueryErrorCard, StaleDataRetryBanner } from "@/components/query-error-card";
import type { AppTab } from "@/components/top-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { isChunkLoadError, tryChunkReload } from "@/lib/chunk-reload";
import {
  NO_ALERTS_OFFERED,
  describeAlerts,
  getUnavailableResorts,
  keepRecentReadings,
} from "@/lib/data-source";
import { type SavedMountain, getSavedMountainId } from "@/lib/store";
import type { ThemeMode } from "@/lib/theme";
import type { UnitSystem } from "@/lib/units";
import type { useAppQueries } from "@/lib/use-app-queries";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  Resort,
  SearchLocationResult,
} from "@cirque/contracts";
import { type ReactNode, Suspense, lazy, useMemo, useState } from "react";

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

function MapSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading map" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Skeleton className="h-10 w-64 rounded-full" />
        <Skeleton className="h-10 w-48 rounded-full" />
      </div>
      <Skeleton className="h-[580px] w-full rounded-3xl" />
    </div>
  );
}

type AppQueriesState = ReturnType<typeof useAppQueries>;

/** Station readings from the last day. Bundled sample readings never count as one. */
function useStationReadings({ now, observationsQuery }: AppQueriesState) {
  const { data } = observationsQuery;
  const observations = data?.fromFallback ? undefined : data?.data;
  const readings = keepRecentReadings(observations, now ?? Date.now());
  // The same object until a station goes silent: the map closes open popups when it changes
  const [stable, setStable] = useState({ observations, readings });
  const isSame =
    stable.observations === observations &&
    stable.readings?.stations.length === readings?.stations.length;
  if (!isSame) setStable({ observations, readings });
  return isSame ? stable.readings : readings;
}

/** `withDashboard` only where the dashboard's own rows are shown: its saved answer may be older. */
function useUnavailableResorts(
  { resorts, compareQuery, dashboardQuery }: AppQueriesState,
  { withDashboard = false } = {},
) {
  const compare = compareQuery.data;
  const dashboard = withDashboard ? dashboardQuery.data?.data : undefined;
  return useMemo(
    () =>
      getUnavailableResorts(
        resorts,
        [...(compare?.unavailableSlugs ?? []), ...(dashboard?.unavailableSlugs ?? [])],
        [...(compare?.data ?? []), ...(dashboard?.leaders ?? [])],
      ),
    [compare, dashboard, resorts],
  );
}

type AppMainContentProps = {
  activeTab: AppTab;
  isHydrated: boolean;
  ssrHasData?: boolean;
  queries: AppQueriesState;
  displayResort: Resort;
  forecast: ForecastResponse | undefined;
  activeBandForecast: BandForecast | undefined;
  selectedBand: ElevationBandKey;
  pointLocation: SearchLocationResult | null;
  effectiveUnit: UnitSystem;
  effectiveTheme: ThemeMode;
  effectiveSavedMountains: SavedMountain[];
  isCurrentSaved: boolean;
  activeSavedTarget: SavedMountain;
  onSelectBand: (band: ElevationBandKey) => void;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
  onToggleSaveMountain: (mountain: SavedMountain) => void;
};

function AppDashboardTab({
  isHydrated,
  ssrHasData = true,
  queries,
  effectiveUnit,
  effectiveSavedMountains,
  onToggleSaveMountain,
}: AppMainContentProps) {
  const { resorts, activeResort, dashboardQuery, compareQuery } = queries;
  const unavailableResorts = useUnavailableResorts(queries, { withDashboard: true });
  const allowPreHydrationData = isHydrated || ssrHasData;
  const anyPending = dashboardQuery.isPending || compareQuery.isPending;
  const anyError = dashboardQuery.isError || compareQuery.isError;
  // DashboardView only honors isLoading / isError while it has no rows to show, so a
  // half-failed load keeps the skeleton until the other request settles, and the error
  // card appears only once nothing is in flight and there is still nothing to rank.
  const isFatalError = allowPreHydrationData && anyError && !anyPending;
  const isRefreshError = allowPreHydrationData && anyError;
  return (
    <DashboardView
      resorts={resorts}
      dashboard={allowPreHydrationData ? dashboardQuery.data?.data : undefined}
      compareItems={allowPreHydrationData ? (compareQuery.data?.data ?? []) : []}
      unavailableResorts={allowPreHydrationData ? unavailableResorts : []}
      now={queries.now}
      isLoading={!allowPreHydrationData || anyPending}
      isError={isFatalError}
      isRefreshError={isRefreshError}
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
      onToggleSaveMountain={onToggleSaveMountain}
    />
  );
}

function AppForecastTab(props: AppMainContentProps) {
  const {
    queries,
    displayResort,
    forecast,
    activeBandForecast,
    selectedBand,
    pointLocation,
    effectiveUnit,
    isCurrentSaved,
    activeSavedTarget,
    onSelectBand,
    onSelectResort,
    onToggleSaveMountain,
  } = props;
  const {
    activeResort,
    curatedForecastQuery,
    pointForecastQuery,
    alertsQuery,
    observationsQuery,
  } = queries;
  const forecastError = pointLocation ? pointForecastQuery.error : curatedForecastQuery.error;
  const alerts = pointLocation
    ? NO_ALERTS_OFFERED
    : describeAlerts(
        alertsQuery.data,
        {
          isError: alertsQuery.isError,
          isFetching: alertsQuery.isFetching,
          receivedAt: alertsQuery.dataUpdatedAt,
        },
        queries.now ?? Date.now(),
      );
  const stationReadings = useStationReadings(queries);
  // Remount per location so selected day / horizon / telemetry tab never leak from one
  // mountain to the next. Band is a search param and is deliberately not part of the key,
  // and the key is stable across refetches for the same location.
  const locationKey = getSavedMountainId(activeSavedTarget);

  return (
    <ForecastView
      key={locationKey}
      resort={displayResort}
      activeResortSlug={activeResort.slug}
      activeResortName={activeResort.name}
      forecast={forecast}
      activeBandForecast={activeBandForecast}
      selectedBand={selectedBand}
      onSelectBand={onSelectBand}
      onReturnToResort={onSelectResort}
      onRetry={() =>
        void (pointLocation ? pointForecastQuery.refetch() : curatedForecastQuery.refetch())
      }
      isError={queries.isForecastUnavailable}
      errorMessage={
        forecastError instanceof Error
          ? forecastError.message
          : "The last saved forecast is over 12 hours old."
      }
      pointLocation={pointLocation}
      unit={effectiveUnit}
      isSaved={isCurrentSaved}
      onToggleSave={() => onToggleSaveMountain(activeSavedTarget)}
      alerts={alerts}
      now={queries.now}
      onRetryAlerts={() => void alertsQuery.refetch()}
      observations={pointLocation ? undefined : stationReadings}
      observationsLoading={!pointLocation && observationsQuery.isPending}
      observationsError={
        !pointLocation && !observationsQuery.isPending && !stationReadings
      }
      onRetryObservations={() => void observationsQuery.refetch()}
    />
  );
}

function AppMapTab({
  isHydrated,
  queries,
  forecast,
  pointLocation,
  effectiveUnit,
  effectiveTheme,
  onSelectResort,
  onSelectLocation,
}: AppMainContentProps) {
  const { resorts, activeResort, compareQuery } = queries;
  const unavailableResorts = useUnavailableResorts(queries);
  const stationReadings = useStationReadings(queries);
  const hasCachedCompare = Boolean(compareQuery.data?.data);
  if (compareQuery.isError && !hasCachedCompare) {
    return (
      <QueryErrorCard
        error={compareQuery.error}
        fallbackMessage="Failed to load map snow data"
        onRetry={() => compareQuery.refetch()}
      />
    );
  }
  if (!isHydrated) {
    return <MapSkeleton />;
  }
  return (
    <div className="space-y-4">
      {compareQuery.isError && (
        <StaleDataRetryBanner
          message="Showing cached map data — live refresh failed."
          onRetry={() => compareQuery.refetch()}
        />
      )}
      <Suspense fallback={<MapSkeleton />}>
        <LazyMapView
          resorts={resorts}
          compareItems={compareQuery.data?.data ?? []}
          unavailableResorts={unavailableResorts}
          observations={stationReadings?.stations}
          stationsUnavailable={!stationReadings || Boolean(stationReadings.unavailableStations?.length)}
          now={queries.now}
          isLoading={compareQuery.isPending}
          unit={effectiveUnit}
          theme={effectiveTheme}
          selectedSlug={activeResort.slug}
          activePointLocation={pointLocation}
          activeForecast={forecast}
          onSelectResort={onSelectResort}
          onSelectLocation={onSelectLocation}
        />
      </Suspense>
    </div>
  );
}

function AppCompareTab({
  isHydrated,
  ssrHasData = true,
  queries,
  effectiveUnit,
  effectiveSavedMountains,
  onSelectResort,
  onToggleSaveMountain,
}: AppMainContentProps) {
  const { activeResort, compareQuery } = queries;
  const unavailableResorts = useUnavailableResorts(queries);
  const allowPreHydrationData = isHydrated || ssrHasData;
  const effectiveItems = allowPreHydrationData ? (compareQuery.data?.data ?? []) : [];
  const hasCachedCompare = effectiveItems.length > 0;
  const effectiveIsError = allowPreHydrationData && compareQuery.isError;
  if (effectiveIsError && !hasCachedCompare) {
    return (
      <QueryErrorCard
        error={compareQuery.error}
        fallbackMessage="Failed to load resort comparison"
        onRetry={() => compareQuery.refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      {effectiveIsError && (
        <StaleDataRetryBanner
          message="Showing cached comparison — live refresh failed."
          onRetry={() => compareQuery.refetch()}
        />
      )}
      <CompareView
        items={effectiveItems}
        unavailableResorts={allowPreHydrationData ? unavailableResorts : []}
        now={queries.now}
        isLoading={(!allowPreHydrationData || compareQuery.isPending) && !hasCachedCompare}
        unit={effectiveUnit}
        selectedSlug={activeResort.slug}
        onSelectResort={onSelectResort}
        savedMountains={effectiveSavedMountains}
        onToggleSaveMountain={onToggleSaveMountain}
      />
    </div>
  );
}

function AppAccuracyTab({ isHydrated, queries, effectiveUnit }: AppMainContentProps) {
  const { accuracyQuery } = queries;
  const effectiveScorecard = isHydrated ? accuracyQuery.data?.data : undefined;
  const hasCachedAccuracy = Boolean(effectiveScorecard);
  const effectiveIsError = isHydrated && accuracyQuery.isError;
  const isLoading = (!isHydrated || accuracyQuery.isPending) && !hasCachedAccuracy;
  if (effectiveIsError && !hasCachedAccuracy) {
    return (
      <QueryErrorCard
        error={accuracyQuery.error}
        fallbackMessage="Failed to load accuracy scorecard"
        onRetry={() => accuracyQuery.refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      {effectiveIsError && (
        <StaleDataRetryBanner
          message="Showing cached accuracy scorecard — live refresh failed."
          onRetry={() => accuracyQuery.refetch()}
        />
      )}
      {/* The wrapper stays mounted so AccuracyDashboard keeps its state; it only carries
          the loading semantics while the skeleton is showing. */}
      <div
        role={isLoading ? "status" : undefined}
        aria-busy={isLoading || undefined}
        aria-label={isLoading ? "Loading accuracy scorecard" : undefined}
      >
        <AccuracyDashboard
          scorecard={effectiveScorecard}
          isLoading={isLoading}
          unit={effectiveUnit}
        />
      </div>
    </div>
  );
}

export function AppMainContent(props: AppMainContentProps) {
  switch (props.activeTab) {
    case "dashboard":
      return <AppDashboardTab {...props} />;
    case "forecast":
      return <AppForecastTab {...props} />;
    case "map":
      return <AppMapTab {...props} />;
    case "compare":
      return <AppCompareTab {...props} />;
    default:
      return <AppAccuracyTab {...props} />;
  }
}
