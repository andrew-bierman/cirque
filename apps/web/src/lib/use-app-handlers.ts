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
import { useAppQueries } from "@/lib/use-app-queries";
import { useIsHydrated } from "@/lib/use-hydrated";
import type { AppTab } from "@/components/top-bar";
import {
  type BandForecast,
  type ElevationBandKey,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
  getResortBySlug,
} from "@cirque/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useMemo } from "react";

const DEFAULT_RESORT_SLUG = RESORTS_CATALOG[0]?.slug ?? "alta";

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

function resolveActiveSavedTarget(
  pointLocation: SearchLocationResult | null,
  activeResort: Resort,
): SavedMountain {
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
}

function resolveDisplayResort(
  pointLocation: SearchLocationResult | null,
  activeResort: Resort,
  forecast: ForecastResponse | undefined,
): Resort {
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
}

export interface UseAppHandlersOptions {
  activeTab: AppTab;
  routeSlug?: string;
  selectedBand: ElevationBandKey;
  pointLocation: SearchLocationResult | null;
  ssrHasData?: boolean;
}

/** Encapsulates App-level hydration, queries, theme/unit toggles, and route navigation handlers. */
export function useAppHandlers({
  activeTab,
  routeSlug,
  selectedBand,
  pointLocation,
  ssrHasData = true,
}: UseAppHandlersOptions) {
  const navigate = useNavigate();

  const [storedSlug, setStoredSlug] = useAtom(selectedResortAtom);
  const [unit, setUnit] = useAtom(unitAtom);
  const [theme, setTheme] = useAtom(themeAtom);
  const savedMountains = useAtomValue(savedMountainsAtom);
  const toggleSavedMountain = useSetAtom(toggleSavedMountainAtom);
  const isHydrated = useIsHydrated();

  const effectiveStoredSlug = isHydrated ? storedSlug : DEFAULT_RESORT_SLUG;
  const effectiveUnit = isHydrated ? unit : "imperial";
  const effectiveTheme = isHydrated ? theme : "light";
  const effectiveSavedMountains = isHydrated ? savedMountains : [];

  const normalizedRouteSlug =
    routeSlug && routeSlug !== "point" ? routeSlug : undefined;
  const selectedSlug = normalizedRouteSlug ?? effectiveStoredSlug;

  useEffect(() => {
    if (normalizedRouteSlug && getResortBySlug(normalizedRouteSlug)) {
      setStoredSlug(normalizedRouteSlug);
    }
  }, [normalizedRouteSlug, setStoredSlug]);

  useEffect(() => {
    if (isHydrated) {
      applyThemeToDocument(theme);
    }
  }, [isHydrated, theme]);

  const queries = useAppQueries({ activeTab, selectedSlug, pointLocation });
  const { activeResort, rawForecast, isOfflinePreview, offlineStatusLabel } = queries;

  const handleToggleUnit = () => {
    setUnit((prev) => (prev === "imperial" ? "metric" : "imperial"));
  };

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const handleSelectResort = (slug: string) => {
    setStoredSlug(slug);
    void navigate({ to: "/forecast/$slug", params: { slug } });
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
      timezone: mountain.timezone ?? "auto",
      isCurated: false,
    });
  };

  const handleSelectBand = (band: ElevationBandKey) => {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, band }),
      // Band is a view toggle, not a destination: keep Back pointing at the previous page
      // and keep the reader's scroll position.
      replace: true,
      resetScroll: false,
    });
  };

  const activeSavedTarget = useMemo(
    () => resolveActiveSavedTarget(pointLocation, activeResort),
    [activeResort, pointLocation],
  );

  const isCurrentSaved = isMountainSaved(effectiveSavedMountains, activeSavedTarget);
  const allowPreHydrationData = isHydrated || ssrHasData;
  const forecast = allowPreHydrationData ? rawForecast : undefined;

  const displayResort = useMemo(
    () => resolveDisplayResort(pointLocation, activeResort, forecast),
    [activeResort, forecast, pointLocation],
  );

  const effectiveOfflinePreview = allowPreHydrationData ? isOfflinePreview : false;
  const effectiveOfflineStatusLabel = allowPreHydrationData ? offlineStatusLabel : null;
  const activeBandForecast = forecast?.bands[selectedBand];
  const skyClass = getAtmosphericSkyClass(activeTab, forecast, activeBandForecast);

  return {
    isHydrated,
    effectiveUnit,
    effectiveTheme,
    effectiveSavedMountains,
    queries,
    activeResort,
    displayResort,
    forecast,
    activeBandForecast,
    activeSavedTarget,
    isCurrentSaved,
    effectiveOfflinePreview,
    effectiveOfflineStatusLabel,
    skyClass,
    handleToggleUnit,
    handleToggleTheme,
    handleSelectResort,
    handleSelectLocation,
    handleSelectSavedMountain,
    handleSelectBand,
    toggleSavedMountain,
  };
}
