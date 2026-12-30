import {
  MapFloatingControls,
  MapLegendFooter,
  MapRegionAndRadarBar,
  MapWebglFallback,
} from "@/components/map-overlays";
import { MapStormLeadersBar } from "@/components/map-storm-leaders-bar";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SnowWindow } from "@/lib/map-helpers";
import { formatRankingAge } from "@/lib/data-source";
import type { ThemeMode } from "@/lib/theme";
import type { UnitSystem } from "@/lib/units";
import { useMapController } from "@/lib/use-map-controller";
import type {
  CompareResortItem,
  ForecastResponse,
  Resort,
  SearchLocationResult,
  SnotelObservation,
} from "@cirque/contracts";
import "maplibre-gl/dist/maplibre-gl.css";

export interface MapPointLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export interface MapViewProps {
  resorts: Resort[];
  compareItems: CompareResortItem[];
  /** Resorts with no current forecast, pinned without a number. */
  unavailableResorts: Resort[];
  observations?: SnotelObservation[];
  /** True when a linked station has no recent reading, or none could be loaded. */
  stationsUnavailable: boolean;
  now: number | null;
  isLoading: boolean;
  unit: UnitSystem;
  theme: ThemeMode;
  selectedSlug: string;
  activePointLocation?: MapPointLocation | null;
  activeForecast?: ForecastResponse | null;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
}

const EMPTY_OBSERVATIONS: SnotelObservation[] = [];

export function MapView({
  resorts,
  compareItems,
  unavailableResorts,
  observations = EMPTY_OBSERVATIONS,
  stationsUnavailable,
  now,
  isLoading,
  unit,
  theme,
  selectedSlug,
  activePointLocation = null,
  activeForecast = null,
  onSelectResort,
  onSelectLocation,
}: MapViewProps) {
  const ctrl = useMapController({
    resorts,
    compareItems,
    unavailableResorts,
    observations,
    unit,
    theme,
    selectedSlug,
    activePointLocation,
    activeForecast,
    onSelectResort,
    onSelectLocation,
  });

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            3D Terrain &amp; Powder Map
          </h1>
          <p className="text-xs text-ink-muted sm:text-sm">
            Winter 3D relief, live snow line, aspect &amp; slope shading, ski runs, SNOTEL pins, and live radar
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <Tabs value={ctrl.snowWindow} onValueChange={(v) => ctrl.setSnowWindow(v as SnowWindow)}>
            <TabsList>
              <TabsTrigger value="24h">24h Snow</TabsTrigger>
              <TabsTrigger value="48h">48h Snow</TabsTrigger>
              <TabsTrigger value="7d">7-Day Snow</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      <Card className="overflow-hidden">
        <MapRegionAndRadarBar
          regionPreset={ctrl.regionPreset}
          onSelectPreset={ctrl.handleSelectPreset}
          radarQueryPending={ctrl.radarQueryPending}
          radarAvailable={ctrl.radarAvailable}
          showRadar={ctrl.showRadar}
          radarTimeLabel={ctrl.radarTimeLabel}
          radarFrameCount={ctrl.radarFrameCount}
          activeRadarIdx={ctrl.activeRadarIdx}
          radarFrameSummary={ctrl.radarFrameSummary}
          isPlayingRadar={ctrl.isPlayingRadar}
          onTogglePlayRadar={() => ctrl.setIsPlayingRadar((prev) => !prev)}
          onSelectRadarFrame={ctrl.handleSelectRadarFrame}
          onStepRadarFrame={ctrl.handleStepRadarFrame}
        />

        <MapStormLeadersBar
          leaders={ctrl.stormLeaders}
          snowWindow={ctrl.snowWindow}
          unit={unit}
          selectedSlug={selectedSlug}
          hasActivePointLocation={Boolean(activePointLocation)}
          onJumpToLeader={ctrl.handleJumpToLeader}
        />

        <div className="relative h-[460px] w-full sm:h-[560px]">
          <MapFloatingControls
            layersOverlayRef={ctrl.layersOverlayRef}
            basemap={ctrl.basemap}
            onSelectBasemap={ctrl.setBasemap}
            is3d={ctrl.is3d}
            onToggle3d={() => ctrl.setIs3d((prev) => !prev)}
            hasCustomBearing={ctrl.hasCustomBearing}
            onResetNorth3d={ctrl.handleResetNorth3d}
            layersOpen={ctrl.layersOpen}
            onToggleLayersOpen={() => ctrl.setLayersOpen((prev) => !prev)}
            onCloseLayers={() => ctrl.setLayersOpen(false)}
            activeOverlayCount={ctrl.activeOverlayCount}
            activeLayerPreset={ctrl.activeLayerPreset}
            onApplyLayerPreset={ctrl.handleApplyLayerPreset}
            onClearAllOverlays={ctrl.handleClearAllOverlays}
            formattedSnowLine={ctrl.formattedSnowLine}
            observationsCount={observations.length}
            stationsUnavailable={stationsUnavailable}
            radarAvailable={ctrl.radarAvailable}
            showSnowLine={ctrl.showSnowLine}
            onToggleSnowLine={() => ctrl.setShowSnowLine((prev) => !prev)}
            showSlopeAngle={ctrl.showSlopeAngle}
            onToggleSlopeAngle={() => ctrl.setShowSlopeAngle((prev) => !prev)}
            showAspect={ctrl.showAspect}
            onToggleAspect={() => ctrl.setShowAspect((prev) => !prev)}
            showSkiRuns={ctrl.showSkiRuns}
            onToggleSkiRuns={() => ctrl.setShowSkiRuns((prev) => !prev)}
            showSnotel={ctrl.showSnotel}
            onToggleSnotel={() => ctrl.setShowSnotel((prev) => !prev)}
            showRadar={ctrl.showRadar}
            onToggleRadar={() => ctrl.setShowRadar((prev) => !prev)}
            showSnowHalos={ctrl.showSnowHalos}
            onToggleSnowHalos={() => ctrl.setShowSnowHalos((prev) => !prev)}
          />

          {ctrl.webglUnavailable ? (
            <MapWebglFallback
              basemap={ctrl.basemap}
              is3d={ctrl.is3d}
              filteredFallbackPins={ctrl.filteredFallbackPins}
              unavailableResorts={ctrl.filteredUnavailableResorts}
              snowWindow={ctrl.snowWindow}
              unit={unit}
              hasActivePointLocation={Boolean(activePointLocation)}
              selectedSlug={selectedSlug}
              onSelectResort={onSelectResort}
            />
          ) : (
            <div ref={ctrl.containerRef} className="h-full w-full" aria-label="Interactive 3D resort snow map" />
          )}

          {!ctrl.webglUnavailable && isLoading && ctrl.pins.length === 0 && (
            <div className="pointer-events-none absolute top-3 left-3 z-10 rounded-full border border-border bg-surface/85 px-3.5 py-1.5 text-xs font-medium text-ink shadow-sm backdrop-blur-md">
              Loading resort snow pins…
            </div>
          )}
        </div>

        <MapLegendFooter
          showSnotel={ctrl.showSnotel}
          observationsCount={observations.length}
          showSnowLine={ctrl.showSnowLine}
          formattedSnowLine={ctrl.formattedSnowLine}
          showAspect={ctrl.showAspect}
          showSlopeAngle={ctrl.showSlopeAngle}
          pinsCount={ctrl.pins.length}
          snowWindow={ctrl.snowWindow}
          forecastAge={formatRankingAge(compareItems, now)}
          unavailableResorts={unavailableResorts}
        />
      </Card>
    </section>
  );
}
