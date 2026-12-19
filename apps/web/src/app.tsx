import { AppMainContent } from "@/components/app-main-content";
import { SiteFooter } from "@/components/site-footer";
import { type AppTab, TopBar } from "@/components/top-bar";
import { useAppHandlers } from "@/lib/use-app-handlers";
import { cn } from "@/lib/utils";
import type { ElevationBandKey, SearchLocationResult } from "@cirque/contracts";
import { WifiOff } from "lucide-react";

export interface AppProps {
  activeTab?: AppTab;
  routeSlug?: string;
  selectedBand?: ElevationBandKey;
  pointLocation?: SearchLocationResult | null;
  ssrHasData?: boolean;
}

export function App({
  activeTab = "forecast",
  routeSlug,
  selectedBand = "mid",
  pointLocation = null,
  ssrHasData = true,
}: AppProps) {
  const {
    isHydrated,
    effectiveUnit,
    effectiveTheme,
    effectiveSavedMountains,
    queries,
    activeResort,
    displayResort,
    forecast,
    activeBandForecast,
    activePointId,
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
  } = useAppHandlers({ activeTab, routeSlug, selectedBand, pointLocation, ssrHasData });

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

      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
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
          ssrHasData={ssrHasData}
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
