import { AccuracyDashboard } from "@/components/accuracy-dashboard";
import { CompareView } from "@/components/compare-view";
import { DashboardView } from "@/components/dashboard-view";
import { ForecastView } from "@/components/forecast-view";
import { QueryErrorCard, StaleDataRetryBanner } from "@/components/query-error-card";
import type { AppTab } from "@/components/top-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { isChunkLoadError, tryChunkReload } from "@/lib/chunk-reload";
import type { SavedMountain } from "@/lib/store";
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
import { type ReactNode, Suspense, lazy } from "react";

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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Skeleton className="h-10 w-64 rounded-full" />
        <Skeleton className="h-10 w-48 rounded-full" />
      </div>
      <Skeleton className="h-[580px] w-full rounded-3xl" />
    </div>
  );
}

type AppQueriesState = ReturnType<typeof useAppQueries>;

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
  activePointId: string | undefined;
  onSelectBand: (band: ElevationBandKey) => void;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
  onSelectSavedMountain: (mountain: SavedMountain) => void;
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
  const allowPreHydrationData = isHydrated || ssrHasData;
  return (
    <DashboardView
      resorts={resorts}
      dashboard={allowPreHydrationData ? dashboardQuery.data?.data : undefined}
      compareItems={allowPreHydrationData ? (compareQuery.data?.data ?? []) : []}
      isLoading={
        !allowPreHydrationData || (dashboardQuery.isPending && compareQuery.isPending)
      }
      isError={allowPreHydrationData && dashboardQuery.isError && compareQuery.isError}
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
    activePointId,
    effectiveSavedMountains,
    onSelectBand,
    onSelectResort,
    onSelectSavedMountain,
    onToggleSaveMountain,
  } = props;
  const {
    resorts,
    activeResort,
    curatedForecastQuery,
    pointForecastQuery,
    alertsQuery,
    observationsQuery,
  } = queries;
  const forecastIsError = pointLocation ? pointForecastQuery.isError : curatedForecastQuery.isError;
  const forecastError = pointLocation ? pointForecastQuery.error : curatedForecastQuery.error;
  const forecastIsPending = pointLocation
    ? pointForecastQuery.isPending
    : curatedForecastQuery.isPending;

  return (
    <ForecastView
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
      isPending={forecastIsPending}
      isError={forecastIsError}
      errorMessage={forecastError instanceof Error ? forecastError.message : undefined}
      pointLocation={pointLocation}
      unit={effectiveUnit}
      isSaved={isCurrentSaved}
      onToggleSave={() => onToggleSaveMountain(activeSavedTarget)}
      alerts={pointLocation ? [] : (alertsQuery.data?.alerts ?? [])}
      observations={pointLocation ? undefined : observationsQuery.data?.data}
      observationsLoading={!pointLocation && observationsQuery.isPending}
      resorts={resorts}
      selectedSlug={activeResort.slug}
      onSelectResort={onSelectResort}
      savedMountains={effectiveSavedMountains}
      onSelectSavedMountain={onSelectSavedMountain}
      activePointId={activePointId}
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
  const { resorts, activeResort, compareQuery, observationsQuery } = queries;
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
          observations={observationsQuery.data?.data?.stations ?? []}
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
  queries,
  effectiveUnit,
  effectiveSavedMountains,
  onSelectResort,
  onToggleSaveMountain,
}: AppMainContentProps) {
  const { activeResort, compareQuery } = queries;
  const hasCachedCompare = Boolean(compareQuery.data?.data);
  if (compareQuery.isError && !hasCachedCompare) {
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
      {compareQuery.isError && (
        <StaleDataRetryBanner
          message="Showing cached comparison — live refresh failed."
          onRetry={() => compareQuery.refetch()}
        />
      )}
      <CompareView
        items={compareQuery.data?.data ?? []}
        isLoading={compareQuery.isPending}
        unit={effectiveUnit}
        selectedSlug={activeResort.slug}
        onSelectResort={onSelectResort}
        savedMountains={effectiveSavedMountains}
        onToggleSaveMountain={onToggleSaveMountain}
      />
    </div>
  );
}

function AppAccuracyTab({ queries, effectiveUnit }: AppMainContentProps) {
  const { accuracyQuery } = queries;
  const hasCachedAccuracy = Boolean(accuracyQuery.data?.data);
  if (accuracyQuery.isError && !hasCachedAccuracy) {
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
      {accuracyQuery.isError && (
        <StaleDataRetryBanner
          message="Showing cached accuracy scorecard — live refresh failed."
          onRetry={() => accuracyQuery.refetch()}
        />
      )}
      <AccuracyDashboard
        scorecard={accuracyQuery.data?.data}
        isLoading={accuracyQuery.isPending}
        unit={effectiveUnit}
      />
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
