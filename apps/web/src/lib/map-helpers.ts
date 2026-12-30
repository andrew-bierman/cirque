import {
  OPENSKIMAP_TILE_URL,
  SATELLITE_TILE_URL,
  TERRARIUM_TILE_URL,
  TOPO_TILE_URL,
  type TerrariumPointAnalysis,
  WINTER_BASE_TILE_URL,
  sampleTerrariumPoint,
} from "@/lib/map-terrain";
import { UNKNOWN_VALUE } from "@/lib/data-source";
import { type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatSnow, mToFt } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { CompareResortItem } from "@cirque/contracts";
import {
  type Map as MapLibreMap,
  Marker,
  Popup,
  type SkySpecification,
  type StyleSpecification,
} from "maplibre-gl";

export type SnowWindow = "24h" | "48h" | "7d";
export type RegionPreset = "all" | ContinentKey;
export type BasemapMode = "winter" | "topo" | "satellite";

export const BASEMAP_OPTIONS: ReadonlyArray<{ value: BasemapMode; label: string }> = [
  { value: "winter", label: "Winter 3D" },
  { value: "topo", label: "Topo" },
  { value: "satellite", label: "Satellite 3D" },
];

export interface ResortPinDatum {
  item: CompareResortItem;
  latitude: number;
  longitude: number;
}

export interface MapStormLeader {
  slug: string;
  name: string;
  snowCm: number;
  powderScore: number;
  latitude: number;
  longitude: number;
}

export interface RadarFrameSummary {
  positionLabel: string;
  phaseLabel: "Observed" | "Nowcast";
  percent: number;
}

export interface ClickedPointState {
  lat: number;
  lng: number;
  elevationM: number;
}

export interface RadarTimelineFrame {
  tileUrl: string;
  frameTime: number;
  isNowcast: boolean;
}

interface RainViewerPayload {
  host?: string;
  radar?: {
    past?: Array<{ time: number; path: string }>;
    nowcast?: Array<{ time: number; path: string }>;
  };
}

const RAINVIEWER_URL = "https://api.rainviewer.com/public/weather-maps.json";

export const DEFAULT_3D_PITCH = 56;
export const DEFAULT_3D_BEARING = -18;
export const WINTER_TERRAIN_EXAGGERATION = 1.35;
export const TERRAIN_EXAGGERATION = 1.45;

/** True ground elevation from a MapLibre terrain query, which includes the 3D exaggeration. */
export function terrainElevationM(
  sampledM: number | null | undefined,
  exaggeration = 1,
  fallbackM = 2600,
): number {
  const trueM = (sampledM ?? Number.NaN) / (exaggeration > 0 ? exaggeration : 1);
  return Number.isFinite(trueM) && trueM > 50 ? Math.round(trueM) : fallbackM;
}
export const DEFAULT_SNOWLINE_M = 2400;

const HTML_ESCAPE_RE = /[&<>"']/;
const EN_US_INTEGER_FORMAT = new Intl.NumberFormat("en-US");

export function escapeHtml(raw: string): string {
  if (!HTML_ESCAPE_RE.test(raw)) return raw;
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function getPowderScoreColors(score: number): { bg: string; border: string; label: string } {
  if (score >= 9.0) return { bg: "#0284c7", border: "#38bdf8", label: "Epic (9.0+)" };
  if (score >= 8.0) return { bg: "#0d9488", border: "#2dd4bf", label: "Powder (8.0+)" };
  if (score >= 6.5) return { bg: "#2563eb", border: "#60a5fa", label: "Good (6.5+)" };
  return { bg: "#475569", border: "#94a3b8", label: "Moderate (<6.5)" };
}

export function matchesPreset(resort: ResortPinDatum, preset: RegionPreset): boolean {
  if (preset === "all") return true;
  return (
    getContinentForResort({
      country: resort.item.country,
      latitude: resort.latitude,
    }) === preset
  );
}

export function getSnowCmForWindow(
  source: {
    snow24h: { p50Cm: number };
    snow48h: { p50Cm: number };
    snow7d: { p50Cm: number };
  },
  snowWindow: SnowWindow,
): number {
  if (snowWindow === "24h") return source.snow24h.p50Cm;
  if (snowWindow === "48h") return source.snow48h.p50Cm;
  return source.snow7d.p50Cm;
}

function comparePinsByStorm(
  a: ResortPinDatum,
  b: ResortPinDatum,
  snowWindow: SnowWindow,
): number {
  const rawSnowA = getSnowCmForWindow(a.item, snowWindow);
  const rawSnowB = getSnowCmForWindow(b.item, snowWindow);
  const snowA = Number.isFinite(rawSnowA) ? rawSnowA : Number.NEGATIVE_INFINITY;
  const snowB = Number.isFinite(rawSnowB) ? rawSnowB : Number.NEGATIVE_INFINITY;
  if (snowB !== snowA) return snowB - snowA;

  const scoreA = Number.isFinite(a.item.powderScore)
    ? a.item.powderScore
    : Number.NEGATIVE_INFINITY;
  const scoreB = Number.isFinite(b.item.powderScore)
    ? b.item.powderScore
    : Number.NEGATIVE_INFINITY;
  if (scoreB !== scoreA) return scoreB - scoreA;

  return a.item.name.localeCompare(b.item.name);
}

/** Filters map pins by region preset and sorts them by forecast snow for the active window. */
export function sortFallbackPinsByStorm(
  pins: readonly ResortPinDatum[],
  preset: RegionPreset,
  snowWindow: SnowWindow,
): ResortPinDatum[] {
  return pins
    .filter((pin) => matchesPreset(pin, preset))
    .sort((a, b) => comparePinsByStorm(a, b, snowWindow));
}

/** Returns the top storm-chasing resorts in the active region and snow window. */
export function rankMapStormLeaders(
  pins: readonly ResortPinDatum[],
  preset: RegionPreset,
  snowWindow: SnowWindow,
  limit = 5,
): MapStormLeader[] {
  const maxItems = Math.max(0, Math.trunc(limit));
  if (maxItems === 0 || pins.length === 0) return [];
  let topPins: ResortPinDatum[];
  if (maxItems <= 16 && maxItems < pins.length) {
    topPins = [];
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i]!;
      if (!matchesPreset(pin, preset)) continue;
      if (
        topPins.length === maxItems &&
        comparePinsByStorm(pin, topPins[maxItems - 1]!, snowWindow) >= 0
      ) {
        continue;
      }
      let insertIdx = topPins.length;
      while (
        insertIdx > 0 &&
        comparePinsByStorm(pin, topPins[insertIdx - 1]!, snowWindow) < 0
      ) {
        insertIdx -= 1;
      }
      topPins.splice(insertIdx, 0, pin);
      if (topPins.length > maxItems) {
        topPins.pop();
      }
    }
  } else {
    topPins = sortFallbackPinsByStorm(pins, preset, snowWindow).slice(0, maxItems);
  }
  const leaders = new Array<MapStormLeader>(topPins.length);
  for (let i = 0; i < topPins.length; i++) {
    const pin = topPins[i]!;
    leaders[i] = {
      slug: pin.item.slug,
      name: pin.item.name,
      snowCm: getSnowCmForWindow(pin.item, snowWindow),
      powderScore: pin.item.powderScore,
      latitude: pin.latitude,
      longitude: pin.longitude,
    };
  }
  return leaders;
}

/** Steps a radar timeline frame index forward or backward with clean wrap-around. */
export function stepRadarFrameIndex(
  currentIdx: number,
  delta: number,
  totalFrames: number,
): number {
  const count = Math.trunc(totalFrames);
  if (count <= 0) return 0;
  const base = Number.isFinite(currentIdx) ? Math.trunc(currentIdx) : 0;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return (((base + step) % count) + count) % count;
}

/** Summarizes the active radar frame position and observed/nowcast phase. */
export function summarizeRadarFrame(
  frames: readonly RadarTimelineFrame[],
  activeIdx: number,
): RadarFrameSummary | null {
  if (frames.length === 0) return null;
  const clampedIdx = Math.max(0, Math.min(frames.length - 1, Math.trunc(activeIdx)));
  const frame = frames[clampedIdx];
  if (!frame) return null;
  return {
    positionLabel: `${clampedIdx + 1}/${frames.length}`,
    phaseLabel: frame.isNowcast ? "Nowcast" : "Observed",
    percent: frames.length > 1 ? Math.round((clampedIdx / (frames.length - 1)) * 100) : 100,
  };
}

function getSkySpecification(theme: ThemeMode, is3d: boolean): SkySpecification {
  if (!is3d) return { "atmosphere-blend": 0 };
  if (theme === "dark") {
    return {
      "sky-color": "#0b1930",
      "horizon-color": "#1e3a5f",
      "fog-color": "#0f172a",
      "sky-horizon-blend": 0.72,
      "horizon-fog-blend": 0.65,
      "fog-ground-blend": 0.35,
      "atmosphere-blend": 0.85,
    };
  }
  return {
    "sky-color": "#5ba4e5",
    "horizon-color": "#dbeafe",
    "fog-color": "#e2e8f0",
    "sky-horizon-blend": 0.78,
    "horizon-fog-blend": 0.68,
    "fog-ground-blend": 0.3,
    "atmosphere-blend": 0.88,
  };
}

function getWinterShadowColor(theme: ThemeMode): string {
  return theme === "dark" ? "#1e3a8a" : "#334155";
}

export function createInitialMapStyle(theme: ThemeMode, initialSnowLineM: number): StyleSpecification {
  return {
    version: 8,
    sources: {
      "terrain-dem": {
        type: "raster-dem",
        tiles: [TERRARIUM_TILE_URL],
        encoding: "terrarium",
        tileSize: 256,
        maxzoom: 15,
        attribution: "&copy; Mapzen / AWS Open Data Terrarium",
      },
      "basemap-winter": {
        type: "raster",
        tiles: [WINTER_BASE_TILE_URL],
        tileSize: 256,
        maxzoom: 19,
        attribution: "&copy; Esri",
      },
      "basemap-satellite": {
        type: "raster",
        tiles: [SATELLITE_TILE_URL],
        tileSize: 256,
        maxzoom: 19,
        attribution: "&copy; Esri, Maxar, Earthstar Geographics",
      },
      "basemap-topo": {
        type: "raster",
        tiles: [TOPO_TILE_URL],
        tileSize: 256,
        maxzoom: 17,
        attribution: "&copy; OpenStreetMap contributors, &copy; OpenTopoMap (CC-BY-SA)",
      },
      "snow-line": {
        type: "raster",
        tiles: [`snowline://{z}/{x}/{y}?elev=${initialSnowLineM}`],
        tileSize: 256,
        maxzoom: 15,
        attribution: "&copy; Cirque Live Snow Line",
      },
      "aspect-shading": {
        type: "raster",
        tiles: ["aspect://{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: 15,
        attribution: "&copy; Cirque Backcountry Aspect Shading",
      },
      "slope-angle": {
        type: "raster",
        tiles: ["slope://{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: 15,
        attribution: "&copy; Cirque Backcountry Slope Shading",
      },
      "ski-runs": {
        type: "raster",
        tiles: [OPENSKIMAP_TILE_URL],
        tileSize: 256,
        maxzoom: 18,
        attribution: "&copy; OpenSnowMap / OpenStreetMap",
      },
      "snow-halos": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
    },
    layers: [
      { id: "basemap-winter-layer", type: "raster", source: "basemap-winter", layout: { visibility: "visible" } },
      { id: "basemap-satellite-layer", type: "raster", source: "basemap-satellite", layout: { visibility: "none" } },
      { id: "basemap-topo-layer", type: "raster", source: "basemap-topo", layout: { visibility: "none" } },
      {
        id: "terrain-hillshade",
        type: "hillshade",
        source: "terrain-dem",
        paint: {
          "hillshade-illumination-direction": 315,
          "hillshade-exaggeration": 0.55,
          "hillshade-shadow-color": getWinterShadowColor(theme),
          "hillshade-highlight-color": "#f8fafc",
          "hillshade-accent-color": "#38bdf8",
        },
      },
      {
        id: "snow-line-layer",
        type: "raster",
        source: "snow-line",
        layout: { visibility: "none" },
        paint: { "raster-opacity": 0.8, "raster-resampling": "linear" },
      },
      {
        id: "aspect-shading-layer",
        type: "raster",
        source: "aspect-shading",
        layout: { visibility: "none" },
        paint: { "raster-opacity": 0.82, "raster-resampling": "linear" },
      },
      {
        id: "slope-angle-layer",
        type: "raster",
        source: "slope-angle",
        layout: { visibility: "none" },
        paint: { "raster-opacity": 0.85, "raster-resampling": "linear" },
      },
      {
        id: "ski-runs-layer",
        type: "raster",
        source: "ski-runs",
        layout: { visibility: "none" },
        paint: { "raster-opacity": 0.82 },
      },
      {
        id: "snow-halos-fill",
        type: "fill",
        source: "snow-halos",
        paint: { "fill-color": ["get", "fillColor"], "fill-opacity": ["get", "fillOpacity"] },
      },
      {
        id: "snow-halos-outline",
        type: "line",
        source: "snow-halos",
        paint: { "line-color": ["get", "borderColor"], "line-width": ["get", "lineWidth"], "line-opacity": 0.65 },
      },
    ],
    sky: getSkySpecification(theme, true),
  };
}

export interface MapVisualState {
  is3d: boolean;
  basemap: BasemapMode;
  showSnowLine: boolean;
  showAspect: boolean;
  showSlopeAngle: boolean;
  showSkiRuns: boolean;
  theme: ThemeMode;
}

function setLayerVisibility(map: MapLibreMap, layerId: string, visible: boolean): void {
  if (map.getLayer(layerId)) {
    map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
  }
}

export function applyMapVisualState(
  map: MapLibreMap,
  state: MapVisualState,
  previous?: MapVisualState | null,
): void {
  if (!previous || previous.basemap !== state.basemap) {
    setLayerVisibility(map, "basemap-winter-layer", state.basemap === "winter");
    setLayerVisibility(map, "basemap-satellite-layer", state.basemap === "satellite");
    setLayerVisibility(map, "basemap-topo-layer", state.basemap === "topo");
  }
  if (!previous || previous.showSnowLine !== state.showSnowLine) {
    setLayerVisibility(map, "snow-line-layer", state.showSnowLine);
  }
  if (!previous || previous.showAspect !== state.showAspect) {
    setLayerVisibility(map, "aspect-shading-layer", state.showAspect);
  }
  if (!previous || previous.showSlopeAngle !== state.showSlopeAngle) {
    setLayerVisibility(map, "slope-angle-layer", state.showSlopeAngle);
  }
  if (!previous || previous.showSkiRuns !== state.showSkiRuns) {
    setLayerVisibility(map, "ski-runs-layer", state.showSkiRuns);
  }

  const isWinter = state.basemap === "winter";
  const wasWinter = previous ? previous.basemap === "winter" : null;
  const hillshadeDirty =
    !previous ||
    wasWinter !== isWinter ||
    previous.theme !== state.theme ||
    previous.is3d !== state.is3d;

  if (hillshadeDirty && map.getLayer("terrain-hillshade")) {
    map.setPaintProperty("terrain-hillshade", "hillshade-illumination-direction", isWinter ? 315 : 335);
    map.setPaintProperty(
      "terrain-hillshade",
      "hillshade-shadow-color",
      isWinter ? getWinterShadowColor(state.theme) : "#0f172a",
    );
    map.setPaintProperty("terrain-hillshade", "hillshade-highlight-color", isWinter ? "#f8fafc" : "#ffffff");
    map.setPaintProperty("terrain-hillshade", "hillshade-accent-color", "#38bdf8");
    map.setPaintProperty(
      "terrain-hillshade",
      "hillshade-exaggeration",
      isWinter ? (state.is3d ? 0.55 : 0.32) : state.is3d ? 0.48 : 0.26,
    );
  }

  if (!previous || previous.is3d !== state.is3d || (state.is3d && wasWinter !== isWinter)) {
    if (state.is3d) {
      map.setTerrain({
        source: "terrain-dem",
        exaggeration: isWinter ? WINTER_TERRAIN_EXAGGERATION : TERRAIN_EXAGGERATION,
      });
    } else {
      map.setTerrain(null);
    }
  }

  if (!previous || previous.theme !== state.theme || previous.is3d !== state.is3d) {
    map.setSky(getSkySpecification(state.theme, state.is3d));
  }
}

/**
 * Updates the RainViewer radar layer in-place using `source.setTiles` and layer visibility
 * toggles to avoid blank-frame flicker and WebGL tile buffer teardown during 850ms playback.
 * Returns the tile URL currently loaded in `radar-source` (or `null` if no source exists).
 */
export function syncMapRadarLayer(
  map: MapLibreMap,
  options: {
    showRadar: boolean;
    tileUrl: string | null;
    loadedTileUrl: string | null;
  },
): string | null {
  const { showRadar, tileUrl, loadedTileUrl } = options;
  const hasLayer = Boolean(map.getLayer("radar-layer"));
  const existingSource = map.getSource("radar-source") as
    | { setTiles?: (tiles: string[]) => void }
    | undefined;

  if (!showRadar || !tileUrl) {
    if (hasLayer) {
      map.setLayoutProperty("radar-layer", "visibility", "none");
    }
    return existingSource ? loadedTileUrl : null;
  }

  if (existingSource && hasLayer) {
    if (loadedTileUrl !== tileUrl) {
      if (typeof existingSource.setTiles === "function") {
        existingSource.setTiles([tileUrl]);
      } else {
        map.removeLayer("radar-layer");
        map.removeSource("radar-source");
        map.addSource("radar-source", {
          type: "raster",
          tiles: [tileUrl],
          tileSize: 256,
          maxzoom: 7,
          attribution: "&copy; RainViewer",
        });
        map.addLayer(
          {
            id: "radar-layer",
            type: "raster",
            source: "radar-source",
            layout: { visibility: "visible" },
            paint: { "raster-opacity": 0.56, "raster-fade-duration": 180 },
          },
          map.getLayer("snow-halos-fill") ? "snow-halos-fill" : undefined,
        );
        return tileUrl;
      }
    }
    map.setLayoutProperty("radar-layer", "visibility", "visible");
    return tileUrl;
  }

  if (hasLayer) map.removeLayer("radar-layer");
  if (existingSource) map.removeSource("radar-source");
  map.addSource("radar-source", {
    type: "raster",
    tiles: [tileUrl],
    tileSize: 256,
    maxzoom: 7,
    attribution: "&copy; RainViewer",
  });
  map.addLayer(
    {
      id: "radar-layer",
      type: "raster",
      source: "radar-source",
      layout: { visibility: "visible" },
      paint: { "raster-opacity": 0.56, "raster-fade-duration": 180 },
    },
    map.getLayer("snow-halos-fill") ? "snow-halos-fill" : undefined,
  );
  return tileUrl;
}

export interface PinMarkerConfig {
  map: MapLibreMap;
  name: string;
  latitude: number;
  longitude: number;
  snowCm: number | null;
  powderScore: number | null;
  /** The resort has no current forecast, so the pin shows no number. */
  hasNoForecast?: boolean;
  snowWindow: SnowWindow;
  unit: UnitSystem;
  isSelected: boolean;
  isCustomPoint?: boolean;
  onClick?: () => void;
}

/** The rendered content of a pin, kept separate so it can be recomputed for an update. */
interface PinContent {
  snowLabel: string | null;
  colors: { bg: string; border: string; label: string };
  badgeText: string;
  description: string;
  tooltipHtml: string;
}

function buildPinContent({
  name,
  latitude,
  longitude,
  snowCm,
  powderScore,
  hasNoForecast,
  snowWindow,
  unit,
  isCustomPoint,
}: Omit<PinMarkerConfig, "map" | "onClick">): PinContent {
  const snowLabel = snowCm !== null ? formatSnow(snowCm, unit) : null;
  const colors =
    powderScore !== null
      ? getPowderScoreColors(powderScore)
      : hasNoForecast
        ? { bg: "#475569", border: "#94a3b8", label: "No current forecast" }
        : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };

  const badgeText =
    snowLabel ?? (hasNoForecast ? UNKNOWN_VALUE : isCustomPoint ? "Peak" : "Selected");
  const description = snowLabel
    ? `${name} — ${snowLabel} (${snowWindow})`
    : hasNoForecast
      ? `${name}: no current forecast`
      : name;

  const tooltipLines = [`<strong>${escapeHtml(name)}</strong>${isCustomPoint ? " <span>(Custom Peak)</span>" : ""}`];
  if (snowLabel !== null) {
    tooltipLines.push(`<span>${snowWindow} Snow: <strong>${escapeHtml(snowLabel)}</strong></span>`);
  }
  if (powderScore !== null) {
    tooltipLines.push(`<span>Powder Score: <strong>${powderScore.toFixed(1)}</strong> / 10</span>`);
  }
  if (hasNoForecast) {
    tooltipLines.push("<span>No current forecast</span>");
  } else if (snowLabel === null && powderScore === null) {
    tooltipLines.push(`<span class="tabular-nums">${latitude.toFixed(3)}°, ${longitude.toFixed(3)}°</span>`);
  }

  return { snowLabel, colors, badgeText, description, tooltipHtml: `<div>${tooltipLines.join("<br/>")}</div>` };
}

/**
 * A resort pin that can be re-rendered in place.
 *
 * `update` swaps the visible content of an existing pin instead of removing and
 * recreating the marker, its DOM nodes, its listeners and its popup.
 */
export interface SnowPinMarker {
  marker: Marker;
  update: (next: Omit<PinMarkerConfig, "map" | "onClick">) => void;
}

export function createSnowPinMarker({
  map,
  name,
  latitude,
  longitude,
  snowCm,
  powderScore,
  hasNoForecast = false,
  snowWindow,
  unit,
  isSelected,
  isCustomPoint = false,
  onClick,
}: PinMarkerConfig): SnowPinMarker {
  const content = buildPinContent({
    name,
    latitude,
    longitude,
    snowCm,
    powderScore,
    hasNoForecast,
    snowWindow,
    unit,
    isSelected,
    isCustomPoint,
  });
  const { colors } = content;
  const wrapper = document.createElement("button");
  wrapper.type = "button";
  wrapper.className = "cirque-map-pin-wrapper";
  wrapper.setAttribute("aria-label", content.description);
  wrapper.title = content.description;
  wrapper.style.zIndex = isSelected ? "10" : "2";

  const pill = document.createElement("span");
  pill.className = cn("cirque-map-pin", isSelected && "cirque-map-pin-selected");
  pill.style.background = colors.bg;
  pill.style.border = `2px solid ${isSelected ? "#ffffff" : colors.border}`;
  pill.style.color = "#ffffff";
  if (isSelected) {
    pill.style.boxShadow = `0 0 0 2px ${colors.bg}, 0 6px 18px rgba(2, 132, 199, 0.48)`;
  }

  const snowEl = document.createElement("span");
  snowEl.className = "cirque-map-pin-snow";
  snowEl.textContent = content.badgeText;

  const nameEl = document.createElement("span");
  nameEl.className = "cirque-map-pin-name";
  nameEl.textContent = isCustomPoint ? `Custom: ${name}` : name;

  pill.append(snowEl, nameEl);
  wrapper.append(pill);

  const tooltip = new Popup({
    offset: 18,
    closeButton: false,
    closeOnClick: false,
    className: "cirque-maplibre-tooltip",
  }).setHTML(content.tooltipHtml);

  let currentLatitude = latitude;
  let currentLongitude = longitude;
  const showTooltip = () => {
    tooltip.setLngLat([currentLongitude, currentLatitude]).addTo(map);
  };
  const hideTooltip = () => {
    tooltip.remove();
  };

  wrapper.addEventListener("mouseenter", showTooltip);
  wrapper.addEventListener("mouseleave", hideTooltip);
  wrapper.addEventListener("focus", showTooltip);
  wrapper.addEventListener("blur", hideTooltip);
  wrapper.addEventListener("click", (event) => {
    event.stopPropagation();
    hideTooltip();
    onClick?.();
  });

  const marker = new Marker({ element: wrapper, anchor: "center" })
    .setLngLat([longitude, latitude])
    .addTo(map);

  const originalRemove = marker.remove.bind(marker);
  marker.remove = () => {
    hideTooltip();
    return originalRemove();
  };

  const update = (next: Omit<PinMarkerConfig, "map" | "onClick">) => {
    const nextContent = buildPinContent(next);
    wrapper.setAttribute("aria-label", nextContent.description);
    wrapper.title = nextContent.description;
    wrapper.style.zIndex = next.isSelected ? "10" : "2";
    pill.className = cn("cirque-map-pin", next.isSelected && "cirque-map-pin-selected");
    pill.style.background = nextContent.colors.bg;
    pill.style.border = `2px solid ${next.isSelected ? "#ffffff" : nextContent.colors.border}`;
    pill.style.boxShadow = next.isSelected
      ? `0 0 0 2px ${nextContent.colors.bg}, 0 6px 18px rgba(2, 132, 199, 0.48)`
      : "";
    snowEl.textContent = nextContent.badgeText;
    nameEl.textContent = next.isCustomPoint ? `Custom: ${next.name}` : next.name;
    tooltip.setHTML(nextContent.tooltipHtml);
    if (next.latitude !== currentLatitude || next.longitude !== currentLongitude) {
      currentLatitude = next.latitude;
      currentLongitude = next.longitude;
      marker.setLngLat([currentLongitude, currentLatitude]);
    }
  };

  return { marker, update };
}

function formatDualElevation(elevationM: number, unit: UnitSystem): string {
  const roundedM = Math.round(elevationM);
  const roundedFt = Math.round(mToFt(roundedM));
  const mStr = EN_US_INTEGER_FORMAT.format(roundedM);
  const ftStr = EN_US_INTEGER_FORMAT.format(roundedFt);
  return unit === "imperial" ? `${ftStr} ft / ${mStr} m` : `${mStr} m / ${ftStr} ft`;
}

function createInspectorRow(label: string): { row: HTMLDivElement; valueEl: HTMLDivElement } {
  const row = document.createElement("div");
  row.className = "flex items-center justify-between gap-2 text-xs";
  const labelEl = document.createElement("span");
  labelEl.className = "text-ink-muted";
  labelEl.textContent = label;
  const valueEl = document.createElement("div");
  valueEl.className = "flex items-center gap-1.5 font-medium text-ink tabular-nums";
  row.append(labelEl, valueEl);
  return { row, valueEl };
}

export function renderTerrainInspectorContent(
  container: HTMLElement,
  options: {
    elevationM: number;
    unit: UnitSystem;
    analysis: TerrariumPointAnalysis | null;
    isLoading: boolean;
  },
): void {
  const { elevationM, unit, analysis, isLoading } = options;
  container.replaceChildren();

  const headerEl = document.createElement("p");
  headerEl.className = "text-xs font-semibold tracking-wide text-ink-secondary uppercase";
  headerEl.textContent = "Terrain Inspector";
  container.append(headerEl);

  const elevRow = createInspectorRow("Elevation");
  const displayElevM = analysis ? analysis.elevationM : elevationM;
  elevRow.valueEl.textContent = formatDualElevation(displayElevM, unit);
  container.append(elevRow.row);

  if (isLoading) {
    const statusEl = document.createElement("p");
    statusEl.className = "text-xs text-ink-muted";
    statusEl.textContent = "Sampling DEM slope & aspect…";
    container.append(statusEl);
    return;
  }

  if (!analysis) {
    const unavailableEl = document.createElement("p");
    unavailableEl.className = "text-xs text-ink-muted";
    unavailableEl.textContent = "DEM slope & aspect unavailable";
    container.append(unavailableEl);
    return;
  }

  const slopeRow = createInspectorRow("Slope");
  const slopeDegText = document.createElement("span");
  slopeDegText.textContent = `${Math.round(analysis.slopeDeg)}°`;
  const avyBadge = document.createElement("span");
  avyBadge.className =
    "inline-flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5 text-xs font-medium text-ink";
  const avyDot = document.createElement("span");
  avyDot.className = "h-2 w-2 shrink-0 rounded-full";
  avyDot.style.backgroundColor = analysis.avalancheBand.color;
  avyDot.setAttribute("aria-hidden", "true");
  const avyLabel = document.createElement("span");
  avyLabel.textContent = analysis.avalancheBand.label;
  avyBadge.append(avyDot, avyLabel);
  slopeRow.valueEl.append(slopeDegText, avyBadge);

  const aspectRow = createInspectorRow("Aspect");
  aspectRow.valueEl.textContent =
    analysis.slopeDeg < 2 ? "Flat" : `${analysis.aspectLabel} (${Math.round(analysis.aspectDeg)}°)`;

  container.append(slopeRow.row, aspectRow.row);
}

export function attachClickedPointOverlay(
  map: MapLibreMap,
  clickedPoint: ClickedPointState,
  unitRef: { current: UnitSystem },
  onSelectLocation: (loc: {
    name: string;
    region: string;
    country: string;
    latitude: number;
    longitude: number;
    elevationM: number;
    timezone: string;
    isCurated: boolean;
  }) => void,
  onClose: () => void,
): () => void {
  let isActive = true;
  const abortController = new AbortController();
  const { lat, lng, elevationM } = clickedPoint;
  let resolvedElevationM = elevationM;

  const crosshairEl = document.createElement("div");
  crosshairEl.className = "cirque-custom-crosshair";
  crosshairEl.setAttribute("aria-hidden", "true");
  crosshairEl.innerHTML = `
    <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
      <circle cx="14" cy="14" r="9" stroke="#0284c7" stroke-width="2" fill="rgba(2, 132, 199, 0.14)" />
      <circle cx="14" cy="14" r="2.5" fill="#0284c7" />
      <path d="M14 2V7M14 21V26M2 14H7M21 14H26" stroke="#0284c7" stroke-width="2" stroke-linecap="round" />
    </svg>
  `;

  const popupEl = document.createElement("div");
  popupEl.className = "cirque-map-popup";

  const titleEl = document.createElement("p");
  titleEl.className = "cirque-map-popup-title";
  titleEl.textContent = "Custom Mountain Point";

  const coordsEl = document.createElement("p");
  coordsEl.className = "cirque-map-popup-meta tabular-nums";
  coordsEl.textContent = `${lat.toFixed(3)}°, ${lng.toFixed(3)}°`;

  const inspectorEl = document.createElement("div");
  inspectorEl.dataset.testid = "terrain-inspector";
  inspectorEl.className =
    "mt-1 flex flex-col gap-1.5 rounded-lg border border-border bg-surface-subtle/75 p-2";
  renderTerrainInspectorContent(inspectorEl, {
    elevationM: resolvedElevationM,
    unit: unitRef.current,
    analysis: null,
    isLoading: true,
  });

  const ctaButton = document.createElement("button");
  ctaButton.type = "button";
  ctaButton.className = "cirque-map-popup-cta";
  ctaButton.textContent = "Forecast this peak";
  const handleCtaClick = (event: MouseEvent) => {
    event.stopPropagation();
    onSelectLocation({
      name: `Peak ${lat.toFixed(2)}°, ${lng.toFixed(2)}°`,
      region: "Custom Point",
      // Country is unknown for an arbitrary clicked point; "" is the app-wide
      // "unknown" value (see pointLocationFromForecastSearch).
      country: "",
      latitude: lat,
      longitude: lng,
      elevationM: resolvedElevationM,
      timezone: "auto",
      isCurated: false,
    });
  };
  ctaButton.addEventListener("click", handleCtaClick);

  popupEl.append(titleEl, coordsEl, inspectorEl, ctaButton);

  const marker = new Marker({ element: crosshairEl, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
  const popup = new Popup({ closeButton: true, closeOnClick: false, offset: 18, maxWidth: "264px" })
    .setLngLat([lng, lat])
    .setDOMContent(popupEl)
    .addTo(map);

  const handlePopupClose = () => {
    if (isActive) onClose();
  };
  popup.on("close", handlePopupClose);

  void sampleTerrariumPoint(lat, lng, 12, abortController.signal).then((analysis) => {
    if (!isActive || abortController.signal.aborted) return;
    if (analysis && Number.isFinite(analysis.elevationM)) {
      resolvedElevationM = Math.round(analysis.elevationM);
    }
    renderTerrainInspectorContent(inspectorEl, {
      elevationM: resolvedElevationM,
      unit: unitRef.current,
      analysis,
      isLoading: false,
    });
  });

  return () => {
    isActive = false;
    abortController.abort();
    ctaButton.removeEventListener("click", handleCtaClick);
    popup.off("close", handlePopupClose);
    marker.remove();
    popup.remove();
  };
}

export async function fetchRainViewerRadar(signal?: AbortSignal): Promise<{ frames: RadarTimelineFrame[] } | null> {
  try {
    const res = await fetch(RAINVIEWER_URL, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as RainViewerPayload;
    const host = data.host || "https://tilecache.rainviewer.com";
    const past = (data.radar?.past ?? []).map((f) => ({
      tileUrl: `${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
      frameTime: f.time,
      isNowcast: false,
    }));
    const nowcast = (data.radar?.nowcast ?? []).map((f) => ({
      tileUrl: `${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
      frameTime: f.time,
      isNowcast: true,
    }));
    const frames = [...past.slice(-6), ...nowcast.slice(0, 4)];
    return frames.length > 0 ? { frames } : null;
  } catch {
    return null;
  }
}

const RADAR_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

export function formatRadarTimeLabel(frame: RadarTimelineFrame | undefined): string | null {
  const ts = frame?.frameTime;
  if (!ts) return null;
  try {
    const formatted = RADAR_TIME_FORMATTER.format(new Date(ts * 1000));
    return frame.isNowcast ? `Forecast ${formatted}` : formatted;
  } catch {
    return null;
  }
}
