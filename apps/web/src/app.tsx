import { AppMainContent } from "@/components/app-main-content";
import { SiteFooter } from "@/components/site-footer";
import { type AppTab, TopBar } from "@/components/top-bar";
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
import { cn } from "@/lib/utils";
import {
  type BandForecast,
  type ElevationBandKey,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
} from "@cirque/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { WifiOff } from "lucide-react";
import { useEffect, useMemo } from "react";

const DEFAULT_RESORT_SLUG = RESORTS_CATALOG[0]?.slug ?? "alta";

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
  const isHydrated = useIsHydrated();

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
      timezone: mountain.timezone ?? "UTC",
      isCurated: false,
    });
  };

  const activePointId = pointLocation ? createSavedPointId(pointLocation) : undefined;

  const activeSavedTarget: SavedMountain = useMemo(
    () => resolveActiveSavedTarget(pointLocation, activeResort),
    [activeResort, pointLocation],
  );

  const isCurrentSaved = isMountainSaved(effectiveSavedMountains, activeSavedTarget);

  const handleSelectBand = (band: ElevationBandKey) => {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, band }),
    });
  };

  const forecast = isHydrated ? rawForecast : undefined;

  const displayResort: Resort = useMemo(
    () => resolveDisplayResort(pointLocation, activeResort, forecast),
    [activeResort, forecast, pointLocation],
  );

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

        <AppMainContent
          activeTab={activeTab}
          isHydrated={isHydrated}
          queries={queries}
          displayResort={displayResort}
          forecast={forecast}
          activeBandForecast={activeBandForecast}
          selectedBand={selectedBand}
          pointLocation={pointLocation}
          effectiveUnit={effectiveUnit}
          effectiveTheme={effectiveTheme}
          effectiveSavedMountains={effectiveSavedMountains}
          isCurrentSaved={isCurrentSaved}
          activeSavedTarget={activeSavedTarget}
          activePointId={activePointId}
          onSelectBand={handleSelectBand}
          onSelectResort={handleSelectResort}
          onSelectLocation={handleSelectLocation}
          onSelectSavedMountain={handleSelectSavedMountain}
          onToggleSaveMountain={toggleSavedMountain}
        />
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
