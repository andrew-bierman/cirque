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
import { describeForecast, isTooOldToShow } from "@/lib/data-source";
import { formatCachedAgeLabel, useOnlineStatus } from "@/lib/query-persistence";
import type { AppTab } from "@/lib/search-params";
import { useNow } from "@/lib/use-now";
import { RESORTS_CATALOG, type SearchLocationResult, getResortBySlug } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

function isForecastConsumerTab(activeTab: AppTab): boolean {
  return activeTab === "forecast" || activeTab === "map";
}

function hasOfflineFallback(flags: ReadonlyArray<boolean | undefined>): boolean {
  return flags.some(Boolean);
}

export function useAppQueries({
  activeTab,
  selectedSlug,
  pointLocation,
}: {
  activeTab: AppTab;
  selectedSlug: string;
  pointLocation: SearchLocationResult | null;
}) {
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

  const needsForecast = isForecastConsumerTab(activeTab);

  const curatedForecastQuery = useQuery({
    queryKey: ["forecast", activeResort.slug],
    queryFn: ({ signal }) => fetchForecast(activeResort.slug, { signal }),
    enabled: needsForecast && !pointLocation,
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
    // An open page must not keep showing "no alerts" from hours ago
    refetchInterval: 1000 * 60 * 15,
    refetchOnWindowFocus: true,
  });

  const observationsQuery = useQuery({
    queryKey: ["observations", activeResort.slug],
    queryFn: ({ signal }) => fetchObservations(activeResort.slug, { signal }),
    enabled: needsForecast && !pointLocation,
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
    queryKey: ["accuracy"],
    queryFn: ({ signal }) => fetchAccuracy(undefined, { signal }),
    enabled: activeTab === "accuracy",
    staleTime: 1000 * 60 * 30,
  });

  const isOnline = useOnlineStatus();
  const now = useNow();
  const loadedForecast = pointLocation ? pointForecastQuery.data : curatedForecastQuery.data?.data;
  const forecastQuery = pointLocation ? pointForecastQuery : curatedForecastQuery;
  const isForecastTooOld = loadedForecast !== undefined && isTooOldToShow(loadedForecast, now);
  const rawForecast = isForecastTooOld ? undefined : loadedForecast;
  // Without a connection a request waits instead of failing, so a page that is offline or was
  // left open must not sit on a loading screen
  const isForecastUnavailable =
    forecastQuery.isError || (isForecastTooOld && !forecastQuery.isFetching);

  const isOfflinePreview = hasOfflineFallback([
    !isOnline,
    curatedForecastQuery.data?.fromFallback,
    compareQuery.data?.fromFallback,
    dashboardQuery.data?.fromFallback,
    accuracyQuery.data?.fromFallback,
    resortsQuery.data?.fromFallback,
    rawForecast && describeForecast(rawForecast, now).state === "sample",
  ]);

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

  return {
    now,
    resorts,
    activeResort,
    curatedForecastQuery,
    pointForecastQuery,
    alertsQuery,
    observationsQuery,
    compareQuery,
    dashboardQuery,
    accuracyQuery,
    rawForecast,
    isForecastUnavailable,
    isOfflinePreview,
    offlineStatusLabel,
  };
}
