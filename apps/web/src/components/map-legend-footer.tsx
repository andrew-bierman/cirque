import { Badge } from "@/components/ui/badge";
import { UnavailableResorts } from "@/components/unavailable-resorts";
import {
  BASEMAP_OPTIONS,
  type BasemapMode,
  type ResortPinDatum,
  type SnowWindow,
  getPowderScoreColors,
  getSnowCmForWindow,
} from "@/lib/map-helpers";
import { ASPECT_LEGEND, SLOPE_ANGLE_LEGEND } from "@/lib/map-terrain";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { type Resort } from "@cirque/contracts";
import { AlertTriangle } from "lucide-react";
import { memo } from "react";

const POWDER_SCORE_LEGEND = [9.2, 8.2, 7.0, 5.5].map((sample) => getPowderScoreColors(sample));

export const MapWebglFallback = memo(function MapWebglFallback({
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
          {filteredFallbackPins.length} peaks • {snowWindow} leaders • {activeBasemapLabel} •{" "}
          {is3d ? "3D" : "2D"}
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
});

export const MapLegendFooter = memo(function MapLegendFooter({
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
        {POWDER_SCORE_LEGEND.map((c) => (
          <span key={c.label} className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: c.bg }} aria-hidden="true" />
            {c.label}
          </span>
        ))}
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
});
