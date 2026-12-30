import { getFocusableElements, trapTabKey } from "@/lib/a11y";
import { Button } from "@/components/ui/button";
import { BASEMAP_OPTIONS, type BasemapMode } from "@/lib/map-helpers";
import { MAP_LAYER_PRESETS, type MapLayerPresetId } from "@/lib/map-presets";
import { cn } from "@/lib/utils";
import {
  Box,
  Check,
  CloudRain,
  Compass,
  Layers,
  Mountain,
  Radio,
  Route,
  Snowflake,
  X,
} from "lucide-react";
import { type ReactNode, type RefObject, memo, useEffect, useRef } from "react";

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
  activeLayerPreset: MapLayerPresetId | null;
  onApplyLayerPreset: (preset: MapLayerPresetId) => void;
  onClearAllOverlays: () => void;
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

const MapLayerPresetsStrip = memo(function MapLayerPresetsStrip({
  activeLayerPreset,
  onApplyLayerPreset,
}: {
  activeLayerPreset: MapLayerPresetId | null;
  onApplyLayerPreset: (preset: MapLayerPresetId) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-ink-muted">Quick Presets</p>
      <div
        role="group"
        aria-label="Layer presets"
        className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface-subtle/60 p-1"
      >
        {MAP_LAYER_PRESETS.map((preset) => {
          const isActive = activeLayerPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`map-preset-${preset.id}`}
              aria-pressed={isActive}
              title={preset.description}
              onClick={() => onApplyLayerPreset(preset.id)}
              className={cn(
                "cursor-pointer rounded-lg px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isActive
                  ? "bg-glacier-soft text-ink shadow-xs ring-1 ring-inset ring-glacier/35"
                  : "text-ink-muted hover:text-ink",
              )}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
});

const MapLayersDrawer = memo(function MapLayersDrawer({
  drawerRef,
  closeButtonRef,
  basemap,
  activeOverlayCount,
  activeLayerPreset,
  layerSections,
  onCloseLayers,
  onSelectBasemap,
  onApplyLayerPreset,
  onClearAllOverlays,
}: {
  drawerRef: RefObject<HTMLDialogElement | null>;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  basemap: BasemapMode;
  activeOverlayCount: number;
  activeLayerPreset: MapLayerPresetId | null;
  layerSections: Array<{ title: string; items: LayerToggleItem[] }>;
  onCloseLayers: () => void;
  onSelectBasemap: (mode: BasemapMode) => void;
  onApplyLayerPreset: (preset: MapLayerPresetId) => void;
  onClearAllOverlays: () => void;
}) {
  return (
    <dialog
      open
      ref={drawerRef}
      id="map-layers-drawer"
      data-testid="map-layers-drawer"
      aria-labelledby="map-layers-title"
      onKeyDown={(event) => {
        trapTabKey(event, drawerRef.current);
      }}
      className="pointer-events-auto static m-0 text-ink max-h-[380px] w-[300px] max-w-[calc(100vw-2.5rem)] space-y-3.5 overflow-y-auto rounded-2xl border border-border-strong bg-surface/95 p-3.5 shadow-xl backdrop-blur-xl sm:max-h-[470px] sm:w-[320px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span id="map-layers-title" className="text-xs font-semibold tracking-wide text-ink uppercase">
          Map Layers
        </span>
        <div className="flex items-center gap-1.5">
          {activeOverlayCount > 0 && (
            <button
              type="button"
              data-testid="map-layers-clear"
              onClick={onClearAllOverlays}
              aria-label="Clear active overlays"
              className="cursor-pointer rounded-full border border-border bg-surface-subtle/70 px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Clear
            </button>
          )}
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onCloseLayers}
            aria-label="Close layers drawer"
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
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

      <MapLayerPresetsStrip
        activeLayerPreset={activeLayerPreset}
        onApplyLayerPreset={onApplyLayerPreset}
      />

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
    </dialog>
  );
});

export const MapFloatingControls = memo(function MapFloatingControls(props: MapFloatingControlsProps) {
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
    activeLayerPreset,
    onApplyLayerPreset,
    onClearAllOverlays,
  } = props;
  const layerSections = layersOpen ? buildMapLayerSections(props) : null;
  const toggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasLayersOpenRef = useRef(layersOpen);

  useEffect(() => {
    if (layersOpen && !wasLayersOpenRef.current) {
      const raf = window.requestAnimationFrame(() => {
        const target = closeButtonRef.current ?? getFocusableElements(drawerRef.current)[0];
        target?.focus();
      });
      wasLayersOpenRef.current = true;
      return () => window.cancelAnimationFrame(raf);
    }
    if (!layersOpen && wasLayersOpenRef.current) {
      wasLayersOpenRef.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || layersOverlayRef.current?.contains(active)) {
        toggleButtonRef.current?.focus();
      }
    }
    return undefined;
  }, [layersOpen, layersOverlayRef]);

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
          ref={toggleButtonRef}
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

      {layersOpen && layerSections && (
        <MapLayersDrawer
          drawerRef={drawerRef}
          closeButtonRef={closeButtonRef}
          basemap={basemap}
          activeOverlayCount={activeOverlayCount}
          activeLayerPreset={activeLayerPreset}
          layerSections={layerSections}
          onCloseLayers={onCloseLayers}
          onSelectBasemap={onSelectBasemap}
          onApplyLayerPreset={onApplyLayerPreset}
          onClearAllOverlays={onClearAllOverlays}
        />
      )}
    </div>
  );
});

