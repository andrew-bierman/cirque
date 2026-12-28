import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { UnavailableResorts } from "@/components/unavailable-resorts";
import {
  BASEMAP_OPTIONS,
  type BasemapMode,
  type RegionPreset,
  type ResortPinDatum,
  type SnowWindow,
  getPowderScoreColors,
  getSnowCmForWindow,
} from "@/lib/map-helpers";
import { ASPECT_LEGEND, SLOPE_ANGLE_LEGEND } from "@/lib/map-terrain";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { Resort } from "@cirque/contracts";
import {
  AlertTriangle,
  Box,
  Check,
  CloudRain,
  Compass,
  Layers,
  LocateFixed,
  Mountain,
  Pause,
  Play,
  Radio,
  Route,
  Snowflake,
  X,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";

function RadarStatusControls({
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  isPlayingRadar,
  onTogglePlayRadar,
}: {
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
}) {
  if (radarQueryPending) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">Loading radar…</Badge>
      </div>
    );
  }

  if (!radarAvailable) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" title="Continuing with basemap and resort pins">
          Radar offline
        </Badge>
      </div>
    );
  }

  const label = showRadar
    ? `Live Radar${radarTimeLabel ? ` (${radarTimeLabel})` : ""}`
    : "Radar paused";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={showRadar ? "glacier" : "outline"}>
        <Radio className="h-3 w-3" aria-hidden="true" />
        {label}
      </Badge>

      {showRadar && (
        <Button
          variant="outline"
          size="sm"
          onClick={onTogglePlayRadar}
          aria-label={isPlayingRadar ? "Pause radar loop" : "Play radar nowcast loop"}
        >
          {isPlayingRadar ? (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {isPlayingRadar ? "Pause" : "Play Loop"}
        </Button>
      )}
    </div>
  );
}

export function MapRegionAndRadarBar({
  regionPreset,
  onSelectPreset,
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  isPlayingRadar,
  onTogglePlayRadar,
}: {
  regionPreset: RegionPreset;
  onSelectPreset: (preset: RegionPreset) => void;
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
}) {
  const presetEntries = [
    ["all", "All"],
    ...CONTINENT_OPTIONS.map((option) => [option.key, option.label] as const),
  ] as const;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/40 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          Region:
        </span>
        {presetEntries.map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={regionPreset === key ? "primary" : "secondary"}
            aria-pressed={regionPreset === key}
            onClick={() => onSelectPreset(key)}
          >
            {label}
          </Button>
        ))}
      </div>

      <RadarStatusControls
        radarQueryPending={radarQueryPending}
        radarAvailable={radarAvailable}
        showRadar={showRadar}
        radarTimeLabel={radarTimeLabel}
        isPlayingRadar={isPlayingRadar}
        onTogglePlayRadar={onTogglePlayRadar}
      />
    </div>
  );
}

interface LayerToggleItem {
  key: string;
  icon: ReactNode;
  label: string;
  description: string;
  active: boolean;
  disabled: boolean;
  onToggle: () => void;
}

export interface MapFloatingControlsProps {
  layersOverlayRef: RefObject<HTMLDivElement | null>;
  basemap: BasemapMode;
  onSelectBasemap: (mode: BasemapMode) => void;
  is3d: boolean;
  onToggle3d: () => void;
  hasCustomBearing: boolean;
  onResetNorth3d: () => void;
  layersOpen: boolean;
  onToggleLayersOpen: () => void;
  onCloseLayers: () => void;
  activeOverlayCount: number;
  formattedSnowLine: string | null;
  observationsCount: number;
  stationsUnavailable: boolean;
  radarAvailable: boolean;
  showSnowLine: boolean;
  onToggleSnowLine: () => void;
  showSlopeAngle: boolean;
  onToggleSlopeAngle: () => void;
  showAspect: boolean;
  onToggleAspect: () => void;
  showSkiRuns: boolean;
  onToggleSkiRuns: () => void;
  showSnotel: boolean;
  onToggleSnotel: () => void;
  showRadar: boolean;
  onToggleRadar: () => void;
  showSnowHalos: boolean;
  onToggleSnowHalos: () => void;
}

function buildMapLayerSections({
  formattedSnowLine,
  observationsCount,
  stationsUnavailable,
  radarAvailable,
  showSnowLine,
  onToggleSnowLine,
  showSlopeAngle,
  onToggleSlopeAngle,
  showAspect,
  onToggleAspect,
  showSkiRuns,
  onToggleSkiRuns,
  showSnotel,
  onToggleSnotel,
  showRadar,
  onToggleRadar,
  showSnowHalos,
  onToggleSnowHalos,
}: Pick<
  MapFloatingControlsProps,
  | "formattedSnowLine"
  | "observationsCount"
  | "stationsUnavailable"
  | "radarAvailable"
  | "showSnowLine"
  | "onToggleSnowLine"
  | "showSlopeAngle"
  | "onToggleSlopeAngle"
  | "showAspect"
  | "onToggleAspect"
  | "showSkiRuns"
  | "onToggleSkiRuns"
  | "showSnotel"
  | "onToggleSnotel"
  | "showRadar"
  | "onToggleRadar"
  | "showSnowHalos"
  | "onToggleSnowHalos"
>): Array<{ title: string; items: LayerToggleItem[] }> {
  const snotelDescription =
    observationsCount > 0
      ? "Live USDA snowpack stations"
      : stationsUnavailable
        ? "No recent station readings"
        : "No SNOTEL stations for this mountain";

  return [
    {
      title: "Terrain Analysis",
      items: [
        {
          key: "snow-line",
          icon: <Snowflake className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Live Snow Line",
          description: formattedSnowLine
            ? `Freezing contour at ${formattedSnowLine}`
            : "No current forecast",
          active: showSnowLine && formattedSnowLine !== null,
          disabled: formattedSnowLine === null,
          onToggle: onToggleSnowLine,
        },
        {
          key: "slope-angle",
          icon: <Mountain className="h-4 w-4 text-amber" aria-hidden="true" />,
          label: "Slope Angle (30°–45°)",
          description: "Avalanche terrain shading",
          active: showSlopeAngle,
          disabled: false,
          onToggle: onToggleSlopeAngle,
        },
        {
          key: "aspect",
          icon: <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Aspect (N/S)",
          description: "North powder vs South solar",
          active: showAspect,
          disabled: false,
          onToggle: onToggleAspect,
        },
      ],
    },
    {
      title: "Mountain Data",
      items: [
        {
          key: "ski-runs",
          icon: <Route className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Ski Runs",
          description: "OpenSkiMap pistes & lifts",
          active: showSkiRuns,
          disabled: false,
          onToggle: onToggleSkiRuns,
        },
        {
          key: "snotel",
          icon: <Radio className="h-4 w-4 text-alpine" aria-hidden="true" />,
          label: "SNOTEL",
          description: snotelDescription,
          active: showSnotel && observationsCount > 0,
          disabled: observationsCount === 0,
          onToggle: onToggleSnotel,
        },
        {
          key: "radar",
          icon: <CloudRain className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Live Radar",
          description: radarAvailable ? "RainViewer precipitation" : "Radar unavailable offline",
          active: showRadar,
          disabled: false,
          onToggle: onToggleRadar,
        },
        {
          key: "halos",
          icon: <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Snow Halos",
          description: "Subtle snowfall radius rings",
          active: showSnowHalos,
          disabled: false,
          onToggle: onToggleSnowHalos,
        },
      ],
    },
  ];
}

function MapLayersDrawer({
  basemap,
  layerSections,
  onCloseLayers,
  onSelectBasemap,
}: {
  basemap: BasemapMode;
  layerSections: Array<{ title: string; items: LayerToggleItem[] }>;
  onCloseLayers: () => void;
  onSelectBasemap: (mode: BasemapMode) => void;
}) {
  return (
    <div
      id="map-layers-drawer"
      data-testid="map-layers-drawer"
      role="region"
      aria-label="Map layers"
      className="pointer-events-auto max-h-[380px] w-[300px] max-w-[calc(100vw-2.5rem)] space-y-3.5 overflow-y-auto rounded-2xl border border-border-strong bg-surface/95 p-3.5 shadow-xl backdrop-blur-xl sm:max-h-[470px] sm:w-[320px]"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold tracking-wide text-ink uppercase">Map Layers</span>
        <button
          type="button"
          onClick={onCloseLayers}
          aria-label="Close layers drawer"
          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-ink-muted">Basemap</p>
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface-subtle/60 p-1">
          {BASEMAP_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={basemap === option.value}
              onClick={() => onSelectBasemap(option.value)}
              className={cn(
                "cursor-pointer rounded-lg px-2 py-1.5 text-xs font-medium transition-colors",
                basemap === option.value ? "bg-surface text-ink shadow-xs" : "text-ink-muted hover:text-ink",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {layerSections.map((section) => (
        <div key={section.title} className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">{section.title}</p>
          <div className="space-y-1.5">
            {section.items.map((layer) => (
              <button
                key={layer.key}
                type="button"
                disabled={layer.disabled}
                aria-pressed={layer.active}
                onClick={layer.onToggle}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  layer.active
                    ? "border-glacier/40 bg-glacier-soft/75 text-ink"
                    : "border-border bg-surface-subtle/40 text-ink hover:bg-surface-subtle",
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="shrink-0">{layer.icon}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-ink">{layer.label}</span>
                    <span className="block truncate text-xs text-ink-muted tabular-nums">{layer.description}</span>
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                    layer.active
                      ? "border-glacier bg-glacier text-white dark:text-slate-950"
                      : "border-border-strong bg-surface",
                  )}
                >
                  {layer.active && <Check className="h-3 w-3" />}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function MapFloatingControls(props: MapFloatingControlsProps) {
  const {
    layersOverlayRef,
    basemap,
    onSelectBasemap,
    is3d,
    onToggle3d,
    hasCustomBearing,
    onResetNorth3d,
    layersOpen,
    onToggleLayersOpen,
    onCloseLayers,
    activeOverlayCount,
  } = props;
  const layerSections = buildMapLayerSections(props);

  return (
    <div
      ref={layersOverlayRef}
      className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-end gap-2"
    >
      <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
        <div
          data-testid="map-basemap-control"
          role="group"
          aria-label="Basemap style"
          className="inline-flex items-center gap-0.5 rounded-full border border-border-strong bg-surface/95 p-1 shadow-md backdrop-blur-md"
        >
          {BASEMAP_OPTIONS.map((option) => (
            <Button
              key={option.value}
              size="sm"
              variant={basemap === option.value ? "primary" : "ghost"}
              className="h-7 rounded-full px-2.5 text-xs"
              aria-pressed={basemap === option.value}
              onClick={() => onSelectBasemap(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>

        <Button
          variant={is3d ? "primary" : "outline"}
          size="sm"
          className={cn("h-9 rounded-full px-3 shadow-md backdrop-blur-md", !is3d && "bg-surface/95")}
          onClick={onToggle3d}
          aria-pressed={is3d}
          title="Toggle 3D / 2D mountain terrain pitch (56° ↔ 0°)"
        >
          <Box className="h-3.5 w-3.5" aria-hidden="true" />
          3D
        </Button>

        {(is3d || hasCustomBearing) && (
          <Button
            data-testid="map-reset-view"
            variant="outline"
            size="sm"
            className="h-9 rounded-full bg-surface/95 px-2.5 shadow-md backdrop-blur-md"
            onClick={onResetNorth3d}
            aria-label="Reset 3D view and north"
            title="Reset North / 3D view (pitch 56°, bearing 0°)"
          >
            <Compass className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Reset 3D</span>
          </Button>
        )}

        <Button
          data-testid="map-layers-toggle"
          variant={layersOpen ? "primary" : "outline"}
          size="sm"
          className={cn("h-9 rounded-full px-3 shadow-md backdrop-blur-md", !layersOpen && "bg-surface/95")}
          onClick={onToggleLayersOpen}
          aria-expanded={layersOpen}
          aria-controls="map-layers-drawer"
        >
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Layers</span>
          {activeOverlayCount > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs font-semibold tabular-nums",
                layersOpen ? "bg-surface/20 text-surface" : "bg-glacier-soft text-glacier",
              )}
            >
              {activeOverlayCount}
            </span>
          )}
        </Button>
      </div>

      {layersOpen && (
        <MapLayersDrawer
          basemap={basemap}
          layerSections={layerSections}
          onCloseLayers={onCloseLayers}
          onSelectBasemap={onSelectBasemap}
        />
      )}
    </div>
  );
}

export function MapWebglFallback({
  basemap,
  is3d,
  filteredFallbackPins,
  unavailableResorts,
  snowWindow,
  unit,
  hasActivePointLocation,
  selectedSlug,
  onSelectResort,
}: {
  basemap: BasemapMode;
  is3d: boolean;
  filteredFallbackPins: ResortPinDatum[];
  unavailableResorts: Resort[];
  snowWindow: SnowWindow;
  unit: UnitSystem;
  hasActivePointLocation: boolean;
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
}) {
  const activeBasemapLabel = BASEMAP_OPTIONS.find((option) => option.value === basemap)?.label ?? "Winter 3D";
  return (
    <div
      data-testid="map-webgl-fallback"
      className="flex h-full w-full flex-col gap-4 overflow-y-auto bg-surface-subtle/50 p-5 pt-24 sm:pt-16"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-ink">3D terrain requires WebGL</p>
            <p className="text-xs text-ink-muted">
              Enable hardware acceleration or WebGL to view 3D terrain and slope shading, or pick a mountain forecast below.
            </p>
          </div>
        </div>
        <Badge variant="outline" className="tabular-nums">
          {activeBasemapLabel} • {is3d ? "3D" : "2D"}
        </Badge>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {filteredFallbackPins.map((pin) => {
          const snowCm = getSnowCmForWindow(pin.item, snowWindow);
          const colors = getPowderScoreColors(pin.item.powderScore);
          const isSelected = !hasActivePointLocation && pin.item.slug === selectedSlug;
          return (
            <button
              key={pin.item.slug}
              type="button"
              onClick={() => onSelectResort(pin.item.slug)}
              className={cn(
                "flex items-center justify-between gap-3 rounded-xl border bg-surface px-3.5 py-2.5 text-left transition-colors hover:bg-surface-subtle cursor-pointer",
                isSelected ? "border-glacier ring-1 ring-glacier/40" : "border-border",
              )}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{pin.item.name}</p>
                <p className="text-xs text-ink-muted tabular-nums">
                  Score {pin.item.powderScore.toFixed(1)} • {pin.latitude.toFixed(2)}°, {pin.longitude.toFixed(2)}°
                </p>
              </div>
              <span
                className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold text-white tabular-nums"
                style={{ backgroundColor: colors.bg }}
              >
                {formatSnow(snowCm, unit)}
              </span>
            </button>
          );
        })}
      </div>
      <UnavailableResorts resorts={unavailableResorts} />
    </div>
  );
}

export function MapLegendFooter({
  showSnotel,
  observationsCount,
  showSnowLine,
  formattedSnowLine,
  showAspect,
  showSlopeAngle,
  pinsCount,
  snowWindow,
  forecastAge,
  unavailableResorts,
}: {
  showSnotel: boolean;
  observationsCount: number;
  showSnowLine: boolean;
  formattedSnowLine: string | null;
  showAspect: boolean;
  showSlopeAngle: boolean;
  pinsCount: number;
  snowWindow: SnowWindow;
  forecastAge: string | null;
  unavailableResorts: Resort[];
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-4 py-3 text-xs text-ink-muted">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-medium text-ink-secondary">Powder Score:</span>
        {[9.2, 8.2, 7.0, 5.5].map((sample) => {
          const c = getPowderScoreColors(sample);
          return (
            <span key={c.label} className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.bg }} aria-hidden="true" />
              {c.label}
            </span>
          );
        })}
        {showSnotel && observationsCount > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-white" style={{ backgroundColor: "#0d9488" }} aria-hidden="true" />
            SNOTEL station
          </span>
        )}
        {showSnowLine && formattedSnowLine && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink-secondary">Live Snow Line:</span>
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="h-2.5 w-2.5 rounded-xs" style={{ backgroundColor: "#0ea5e9" }} aria-hidden="true" />
              {formattedSnowLine}
            </span>
          </div>
        )}
        {showAspect && (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-medium text-ink-secondary">Aspect:</span>
            {ASPECT_LEGEND.map((band) => (
              <span key={band.label} className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs" style={{ backgroundColor: band.color }} aria-hidden="true" />
                {band.label}
              </span>
            ))}
          </div>
        )}
        {showSlopeAngle && (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-medium text-ink-secondary">Slope Angle:</span>
            {SLOPE_ANGLE_LEGEND.map((band) => (
              <span key={band.label} className="inline-flex items-center gap-1 tabular-nums">
                <span className="h-2.5 w-2.5 rounded-xs" style={{ backgroundColor: band.color }} aria-hidden="true" />
                {band.label}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-1 tabular-nums">
        <p>
          {pinsCount} curated mountains • {snowWindow} consensus p50 • Click terrain for custom peak
        </p>
        {forecastAge && <p data-testid="forecast-made">{forecastAge}</p>}
        {unavailableResorts.length > 0 && (
          <p className="text-ink-secondary">
            No current forecast: {unavailableResorts.map(({ name }) => name).join(", ")}
          </p>
        )}
      </div>
    </div>
  );
}
