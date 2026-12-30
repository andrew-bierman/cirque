import {
  type UnitSystem,
  formatElevation,
  formatSnow,
  formatTemp,
  formatWind,
} from "@/lib/units";

export type MapLayerPresetId = "storm" | "backcountry" | "resort";

export interface MapOverlayVisibility {
  showSnowLine: boolean;
  showSlopeAngle: boolean;
  showAspect: boolean;
  showSkiRuns: boolean;
  showSnotel: boolean;
  showRadar: boolean;
  showSnowHalos: boolean;
}

export interface MapOverlayAvailability {
  hasSnowLine: boolean;
  hasSnotel: boolean;
  radarAvailable: boolean;
}

export interface MapLayerPresetDefinition {
  id: MapLayerPresetId;
  label: string;
  description: string;
  layers: MapOverlayVisibility;
}

export const CLEAR_ALL_OVERLAYS: MapOverlayVisibility = {
  showSnowLine: false,
  showSlopeAngle: false,
  showAspect: false,
  showSkiRuns: false,
  showSnotel: false,
  showRadar: false,
  showSnowHalos: false,
};

export const MAP_LAYER_PRESETS: readonly MapLayerPresetDefinition[] = [
  {
    id: "storm",
    label: "Storm",
    description: "Radar, snow halos & SNOTEL stations",
    layers: {
      showSnowLine: false,
      showSlopeAngle: false,
      showAspect: false,
      showSkiRuns: false,
      showSnotel: true,
      showRadar: true,
      showSnowHalos: true,
    },
  },
  {
    id: "backcountry",
    label: "Backcountry",
    description: "Live snow line, slope angle & aspect",
    layers: {
      showSnowLine: true,
      showSlopeAngle: true,
      showAspect: true,
      showSkiRuns: false,
      showSnotel: true,
      showRadar: false,
      showSnowHalos: false,
    },
  },
  {
    id: "resort",
    label: "Resort",
    description: "Ski runs, live snow line & SNOTEL",
    layers: {
      showSnowLine: true,
      showSlopeAngle: false,
      showAspect: false,
      showSkiRuns: true,
      showSnotel: true,
      showRadar: false,
      showSnowHalos: false,
    },
  },
] as const;

const PRESET_BY_ID: Record<MapLayerPresetId, MapLayerPresetDefinition> = {
  storm: MAP_LAYER_PRESETS[0]!,
  backcountry: MAP_LAYER_PRESETS[1]!,
  resort: MAP_LAYER_PRESETS[2]!,
};

function gateOverlayVisibility(
  layers: MapOverlayVisibility,
  availability: MapOverlayAvailability,
): MapOverlayVisibility {
  return {
    showSnowLine: layers.showSnowLine && availability.hasSnowLine,
    showSlopeAngle: layers.showSlopeAngle,
    showAspect: layers.showAspect,
    showSkiRuns: layers.showSkiRuns,
    showSnotel: layers.showSnotel && availability.hasSnotel,
    showRadar: layers.showRadar && availability.radarAvailable,
    showSnowHalos: layers.showSnowHalos,
  };
}

/**
 * Resolves the concrete overlay visibility toggles for a 1-click preset,
 * automatically disabling feeds that are unavailable for the current view.
 */
export function resolveMapPresetState(
  presetId: MapLayerPresetId,
  availability: MapOverlayAvailability,
): MapOverlayVisibility {
  return gateOverlayVisibility(PRESET_BY_ID[presetId].layers, availability);
}

/**
 * Returns the preset whose gated overlay combination matches the current
 * effective overlay visibility, or `null` when customized.
 */
export function getActiveMapPreset(
  current: MapOverlayVisibility,
  availability: MapOverlayAvailability,
): MapLayerPresetId | null {
  const effective = gateOverlayVisibility(current, availability);
  for (let i = 0; i < MAP_LAYER_PRESETS.length; i += 1) {
    const preset = MAP_LAYER_PRESETS[i]!;
    const target = gateOverlayVisibility(preset.layers, availability);
    if (
      effective.showSnowLine === target.showSnowLine &&
      effective.showSlopeAngle === target.showSlopeAngle &&
      effective.showAspect === target.showAspect &&
      effective.showSkiRuns === target.showSkiRuns &&
      effective.showSnotel === target.showSnotel &&
      effective.showRadar === target.showRadar &&
      effective.showSnowHalos === target.showSnowHalos
    ) {
      return preset.id;
    }
  }
  return null;
}

const PREVIEW_SNOW_CM = 30.48;
const PREVIEW_TEMP_C = -2;
const PREVIEW_ELEVATION_M = 3048;
const PREVIEW_WIND_KPH = 40;

/**
 * Compact example readout shown inside Settings so skiers can preview
 * imperial vs. metric formatting before switching.
 */
export function formatUnitPreview(unit: UnitSystem): string {
  return [
    formatSnow(PREVIEW_SNOW_CM, unit),
    formatTemp(PREVIEW_TEMP_C, unit),
    formatElevation(PREVIEW_ELEVATION_M, unit),
    formatWind(PREVIEW_WIND_KPH, unit),
  ].join(" · ");
}
