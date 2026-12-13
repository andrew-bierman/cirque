import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ASPECT_LEGEND,
  OPENSKIMAP_TILE_URL,
  SATELLITE_TILE_URL,
  SLOPE_ANGLE_LEGEND,
  TERRARIUM_TILE_URL,
  TOPO_TILE_URL,
  type TerrariumPointAnalysis,
  WINTER_BASE_TILE_URL,
  createGeoCircleRing,
  registerAspectProtocol,
  registerSlopeProtocol,
  registerSnowlineProtocol,
  sampleTerrariumPoint,
  supportsWebGL,
} from "@/lib/map-terrain";
import { CONTINENT_OPTIONS, type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation, formatSnow, formatSwe, mToFt } from "@/lib/units";
import { cn } from "@/lib/utils";
import {
  type CompareResortItem,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  type SearchLocationResult,
  type SnotelObservation,
} from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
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
import {
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  type MapEventType,
  type MapMouseEvent,
  Marker,
  NavigationControl,
  Popup,
  type SkySpecification,
  type StyleSpecification,
  setWorkerUrl,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface MapPointLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export interface MapViewProps {
  resorts: Resort[];
  compareItems: CompareResortItem[];
  observations?: SnotelObservation[];
  isLoading: boolean;
  unit: UnitSystem;
  theme: ThemeMode;
  selectedSlug: string;
  activePointLocation?: MapPointLocation | null;
  activeForecast?: ForecastResponse | null;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
}

type SnowWindow = "24h" | "48h" | "7d";
type RegionPreset = "all" | ContinentKey;
type BasemapMode = "winter" | "topo" | "satellite";

const BASEMAP_OPTIONS: ReadonlyArray<{ value: BasemapMode; label: string }> = [
  { value: "winter", label: "Winter 3D" },
  { value: "topo", label: "Topo" },
  { value: "satellite", label: "Satellite 3D" },
];

interface RainViewerFrame {
  time: number;
  path: string;
}

interface RainViewerPayload {
  host?: string;
  radar?: {
    past?: RainViewerFrame[];
    nowcast?: RainViewerFrame[];
  };
}

interface ResortPinDatum {
  item: CompareResortItem;
  latitude: number;
  longitude: number;
}

interface ClickedPointState {
  lat: number;
  lng: number;
  elevationM: number;
}

const RAINVIEWER_URL = "https://api.rainviewer.com/public/weather-maps.json";

const DEFAULT_3D_PITCH = 56;
const DEFAULT_3D_BEARING = -18;
const WINTER_TERRAIN_EXAGGERATION = 1.35;
const TERRAIN_EXAGGERATION = 1.45;
const DEFAULT_SNOWLINE_M = 2400;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getPowderScoreColors(score: number): { bg: string; border: string; label: string } {
  if (score >= 9.0) {
    return { bg: "#0284c7", border: "#38bdf8", label: "Epic (9.0+)" };
  }
  if (score >= 8.0) {
    return { bg: "#0d9488", border: "#2dd4bf", label: "Powder (8.0+)" };
  }
  if (score >= 6.5) {
    return { bg: "#2563eb", border: "#60a5fa", label: "Good (6.5+)" };
  }
  return { bg: "#475569", border: "#94a3b8", label: "Moderate (<6.5)" };
}

function matchesPreset(resort: ResortPinDatum, preset: RegionPreset): boolean {
  if (preset === "all") return true;
  return (
    getContinentForResort({
      country: resort.item.country,
      latitude: resort.latitude,
    }) === preset
  );
}

function getSnowCmForWindow(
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

function getSkySpecification(theme: ThemeMode, is3d: boolean): SkySpecification {
  if (!is3d) {
    return {
      "atmosphere-blend": 0,
    };
  }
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

function createInitialMapStyle(theme: ThemeMode, initialSnowLineM: number): StyleSpecification {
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
        data: {
          type: "FeatureCollection",
          features: [],
        },
      },
    },
    layers: [
      {
        id: "basemap-winter-layer",
        type: "raster",
        source: "basemap-winter",
        layout: { visibility: "visible" },
      },
      {
        id: "basemap-satellite-layer",
        type: "raster",
        source: "basemap-satellite",
        layout: { visibility: "none" },
      },
      {
        id: "basemap-topo-layer",
        type: "raster",
        source: "basemap-topo",
        layout: { visibility: "none" },
      },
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
        paint: {
          "raster-opacity": 0.8,
          "raster-resampling": "linear",
        },
      },
      {
        id: "aspect-shading-layer",
        type: "raster",
        source: "aspect-shading",
        layout: { visibility: "none" },
        paint: {
          "raster-opacity": 0.82,
          "raster-resampling": "linear",
        },
      },
      {
        id: "slope-angle-layer",
        type: "raster",
        source: "slope-angle",
        layout: { visibility: "none" },
        paint: {
          "raster-opacity": 0.85,
          "raster-resampling": "linear",
        },
      },
      {
        id: "ski-runs-layer",
        type: "raster",
        source: "ski-runs",
        layout: { visibility: "none" },
        paint: {
          "raster-opacity": 0.82,
        },
      },
      {
        id: "snow-halos-fill",
        type: "fill",
        source: "snow-halos",
        paint: {
          "fill-color": ["get", "fillColor"],
          "fill-opacity": ["get", "fillOpacity"],
        },
      },
      {
        id: "snow-halos-outline",
        type: "line",
        source: "snow-halos",
        paint: {
          "line-color": ["get", "borderColor"],
          "line-width": ["get", "lineWidth"],
          "line-opacity": 0.65,
        },
      },
    ],
    sky: getSkySpecification(theme, true),
  };
}

function setLayerVisibility(map: MapLibreMap, layerId: string, visible: boolean): void {
  if (map.getLayer(layerId)) {
    map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
  }
}

function applyMapVisualState(
  map: MapLibreMap,
  state: {
    is3d: boolean;
    basemap: BasemapMode;
    showSnowLine: boolean;
    showAspect: boolean;
    showSlopeAngle: boolean;
    showSkiRuns: boolean;
    theme: ThemeMode;
  },
): void {
  setLayerVisibility(map, "basemap-winter-layer", state.basemap === "winter");
  setLayerVisibility(map, "basemap-satellite-layer", state.basemap === "satellite");
  setLayerVisibility(map, "basemap-topo-layer", state.basemap === "topo");
  setLayerVisibility(map, "snow-line-layer", state.showSnowLine);
  setLayerVisibility(map, "aspect-shading-layer", state.showAspect);
  setLayerVisibility(map, "slope-angle-layer", state.showSlopeAngle);
  setLayerVisibility(map, "ski-runs-layer", state.showSkiRuns);

  const isWinter = state.basemap === "winter";
  if (map.getLayer("terrain-hillshade")) {
    map.setPaintProperty("terrain-hillshade", "hillshade-illumination-direction", isWinter ? 315 : 335);
    map.setPaintProperty(
      "terrain-hillshade",
      "hillshade-shadow-color",
      isWinter ? getWinterShadowColor(state.theme) : "#0f172a",
    );
    map.setPaintProperty(
      "terrain-hillshade",
      "hillshade-highlight-color",
      isWinter ? "#f8fafc" : "#ffffff",
    );
    map.setPaintProperty("terrain-hillshade", "hillshade-accent-color", "#38bdf8");
    map.setPaintProperty(
      "terrain-hillshade",
      "hillshade-exaggeration",
      isWinter ? (state.is3d ? 0.55 : 0.32) : state.is3d ? 0.48 : 0.26,
    );
  }

  if (state.is3d) {
    map.setTerrain({
      source: "terrain-dem",
      exaggeration: isWinter ? WINTER_TERRAIN_EXAGGERATION : TERRAIN_EXAGGERATION,
    });
  } else {
    map.setTerrain(null);
  }
  map.setSky(getSkySpecification(state.theme, state.is3d));
}

interface PinMarkerConfig {
  map: MapLibreMap;
  name: string;
  latitude: number;
  longitude: number;
  snowCm: number | null;
  powderScore: number | null;
  snowWindow: SnowWindow;
  unit: UnitSystem;
  isSelected: boolean;
  isCustomPoint?: boolean;
  onClick?: () => void;
}

function createSnowPinMarker({
  map,
  name,
  latitude,
  longitude,
  snowCm,
  powderScore,
  snowWindow,
  unit,
  isSelected,
  isCustomPoint = false,
  onClick,
}: PinMarkerConfig): Marker {
  const snowLabel = snowCm !== null ? formatSnow(snowCm, unit) : null;
  const colors =
    powderScore !== null
      ? getPowderScoreColors(powderScore)
      : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };

  const badgeText = snowLabel ?? (isCustomPoint ? "Peak" : "Selected");
  const wrapper = document.createElement("button");
  wrapper.type = "button";
  wrapper.className = "cirque-map-pin-wrapper";
  wrapper.setAttribute(
    "aria-label",
    snowLabel ? `${name} — ${snowLabel} (${snowWindow})` : name,
  );
  wrapper.title = snowLabel ? `${name} — ${snowLabel} (${snowWindow})` : name;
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
  snowEl.textContent = badgeText;

  const nameEl = document.createElement("span");
  nameEl.className = "cirque-map-pin-name";
  nameEl.textContent = isCustomPoint ? `Custom: ${name}` : name;

  pill.append(snowEl, nameEl);
  wrapper.append(pill);

  const tooltipLines = [
    `<strong>${escapeHtml(name)}</strong>${isCustomPoint ? " <span>(Custom Peak)</span>" : ""}`,
  ];
  if (snowLabel !== null) {
    tooltipLines.push(`<span>${snowWindow} Snow: <strong>${escapeHtml(snowLabel)}</strong></span>`);
  }
  if (powderScore !== null) {
    tooltipLines.push(`<span>Powder Score: <strong>${powderScore.toFixed(1)}</strong> / 10</span>`);
  }
  if (snowLabel === null && powderScore === null) {
    tooltipLines.push(
      `<span class="tabular-nums">${latitude.toFixed(3)}°, ${longitude.toFixed(3)}°</span>`,
    );
  }

  const tooltip = new Popup({
    offset: 18,
    closeButton: false,
    closeOnClick: false,
    className: "cirque-maplibre-tooltip",
  }).setHTML(`<div>${tooltipLines.join("<br/>")}</div>`);

  const showTooltip = () => {
    tooltip.setLngLat([longitude, latitude]).addTo(map);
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

  const marker = new Marker({
    element: wrapper,
    anchor: "center",
  })
    .setLngLat([longitude, latitude])
    .addTo(map);

  const originalRemove = marker.remove.bind(marker);
  marker.remove = () => {
    hideTooltip();
    return originalRemove();
  };

  return marker;
}

function formatDualElevation(elevationM: number, unit: UnitSystem): string {
  const roundedM = Math.round(elevationM);
  const roundedFt = Math.round(mToFt(roundedM));
  return unit === "imperial"
    ? `${roundedFt.toLocaleString("en-US")} ft / ${roundedM.toLocaleString("en-US")} m`
    : `${roundedM.toLocaleString("en-US")} m / ${roundedFt.toLocaleString("en-US")} ft`;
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

function renderTerrainInspectorContent(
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
    analysis.slopeDeg < 2
      ? "Flat"
      : `${analysis.aspectLabel} (${Math.round(analysis.aspectDeg)}°)`;

  container.append(slopeRow.row, aspectRow.row);
}

interface RadarTimelineFrame {
  tileUrl: string;
  frameTime: number;
  isNowcast: boolean;
}

async function fetchRainViewerRadar(signal?: AbortSignal): Promise<{
  frames: RadarTimelineFrame[];
} | null> {
  try {
    const res = await fetch(RAINVIEWER_URL, { signal });
    if (!res.ok) {
      return null;
    }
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
    if (frames.length === 0) {
      return null;
    }
    return { frames };
  } catch {
    return null;
  }
}

const EMPTY_OBSERVATIONS: SnotelObservation[] = [];

const RADAR_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

function formatRadarTimeLabel(frame: RadarTimelineFrame | undefined): string | null {
  const ts = frame?.frameTime;
  if (!ts) return null;
  try {
    const formatted = RADAR_TIME_FORMATTER.format(new Date(ts * 1000));
    return frame.isNowcast ? `Forecast ${formatted}` : formatted;
  } catch {
    return null;
  }
}

export function MapView({
  resorts,
  compareItems,
  observations = EMPTY_OBSERVATIONS,
  isLoading,
  unit,
  theme,
  selectedSlug,
  activePointLocation = null,
  activeForecast = null,
  onSelectResort,
  onSelectLocation,
}: MapViewProps) {
  const selectedTarget = useMemo(() => {
    if (activePointLocation) {
      return {
        name: activePointLocation.name,
        latitude: activePointLocation.latitude,
        longitude: activePointLocation.longitude,
        preset: "all" as RegionPreset,
        isCustomPoint: true,
      };
    }

    const resort =
      resorts.find((r) => r.slug === selectedSlug) ??
      RESORTS_CATALOG.find((r) => r.slug === selectedSlug);
    if (!resort) {
      return null;
    }

    return {
      name: resort.name,
      latitude: resort.latitude,
      longitude: resort.longitude,
      preset: getContinentForResort(resort),
      isCustomPoint: false,
    };
  }, [activePointLocation, resorts, selectedSlug]);

  const liveSnowLineM = useMemo(() => {
    const mid = activeForecast?.bands.mid;
    const candidate =
      mid?.hourly[0]?.snowLineM ??
      mid?.hourly[0]?.freezingLevelM ??
      mid?.daily[0]?.snowLineMinM;
    return typeof candidate === "number" && Number.isFinite(candidate)
      ? Math.round(candidate)
      : DEFAULT_SNOWLINE_M;
  }, [activeForecast]);

  const [snowWindow, setSnowWindow] = useState<SnowWindow>("48h");
  const [is3d, setIs3d] = useState(true);
  const [hasCustomBearing, setHasCustomBearing] = useState(
    () => Math.abs(DEFAULT_3D_BEARING) > 0.25,
  );
  const [basemap, setBasemap] = useState<BasemapMode>("winter");
  const [showSnowLine, setShowSnowLine] = useState(false);
  const [showAspect, setShowAspect] = useState(false);
  const [showSlopeAngle, setShowSlopeAngle] = useState(false);
  const [showSkiRuns, setShowSkiRuns] = useState(false);
  const [showSnotel, setShowSnotel] = useState(true);
  const [showRadar, setShowRadar] = useState(true);
  const [showSnowHalos, setShowSnowHalos] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [clickedPoint, setClickedPoint] = useState<ClickedPointState | null>(null);
  const [isPlayingRadar, setIsPlayingRadar] = useState(false);
  const [radarFrameIdx, setRadarFrameIdx] = useState<number | null>(null);
  const [regionPreset, setRegionPreset] = useState<RegionPreset>(
    () => selectedTarget?.preset ?? "all",
  );
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const layersOverlayRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const resortMarkersRef = useRef<Marker[]>([]);
  const snotelMarkersRef = useRef<Marker[]>([]);
  const customMarkerRef = useRef<Marker | null>(null);
  const customPopupRef = useRef<Popup | null>(null);

  const onSelectLocationRef = useRef(onSelectLocation);
  const onSelectResortRef = useRef(onSelectResort);
  const hasFittedInitialRef = useRef(false);
  const hasPositionedTargetRef = useRef(false);
  const prevIs3dRef = useRef(is3d);
  const prevSnowLineMRef = useRef(liveSnowLineM);

  const is3dRef = useRef(is3d);
  const basemapRef = useRef(basemap);
  const showSnowLineRef = useRef(showSnowLine);
  const showAspectRef = useRef(showAspect);
  const showSlopeAngleRef = useRef(showSlopeAngle);
  const showSkiRunsRef = useRef(showSkiRuns);
  const liveSnowLineMRef = useRef(liveSnowLineM);
  const themeRef = useRef(theme);
  const unitRef = useRef(unit);

  useEffect(() => {
    onSelectLocationRef.current = onSelectLocation;
  }, [onSelectLocation]);

  useEffect(() => {
    onSelectResortRef.current = onSelectResort;
  }, [onSelectResort]);

  useEffect(() => {
    is3dRef.current = is3d;
  }, [is3d]);

  useEffect(() => {
    basemapRef.current = basemap;
  }, [basemap]);

  useEffect(() => {
    showSnowLineRef.current = showSnowLine;
  }, [showSnowLine]);

  useEffect(() => {
    showAspectRef.current = showAspect;
  }, [showAspect]);

  useEffect(() => {
    showSlopeAngleRef.current = showSlopeAngle;
  }, [showSlopeAngle]);

  useEffect(() => {
    showSkiRunsRef.current = showSkiRuns;
  }, [showSkiRuns]);

  useEffect(() => {
    liveSnowLineMRef.current = liveSnowLineM;
  }, [liveSnowLineM]);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    unitRef.current = unit;
  }, [unit]);

  useEffect(() => {
    if (!layersOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLayersOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !layersOverlayRef.current?.contains(target)) {
        setLayersOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [layersOpen]);

  const radarQuery = useQuery({
    queryKey: ["rainviewer-radar"],
    queryFn: ({ signal }) => fetchRainViewerRadar(signal),
    staleTime: 1000 * 60 * 5,
    retry: 0,
  });

  const pins: ResortPinDatum[] = useMemo(() => {
    const coordsBySlug = new Map<string, { latitude: number; longitude: number }>();
    for (const r of RESORTS_CATALOG) {
      coordsBySlug.set(r.slug, { latitude: r.latitude, longitude: r.longitude });
    }
    for (const r of resorts) {
      coordsBySlug.set(r.slug, { latitude: r.latitude, longitude: r.longitude });
    }

    return compareItems
      .map((item) => {
        const coords = coordsBySlug.get(item.slug);
        if (!coords) return null;
        return { item, latitude: coords.latitude, longitude: coords.longitude };
      })
      .filter((pin): pin is ResortPinDatum => pin !== null);
  }, [compareItems, resorts]);

  const stationCoordsById = useMemo(() => {
    const coords = new Map<string, { latitude: number; longitude: number }>();
    for (const r of RESORTS_CATALOG) {
      for (const st of r.stations) {
        coords.set(st.stationId.toUpperCase(), {
          latitude: st.latitude,
          longitude: st.longitude,
        });
      }
    }
    for (const r of resorts) {
      for (const st of r.stations) {
        coords.set(st.stationId.toUpperCase(), {
          latitude: st.latitude,
          longitude: st.longitude,
        });
      }
    }
    return coords;
  }, [resorts]);

  const fitToPreset = useCallback(
    (preset: RegionPreset) => {
      const map = mapRef.current;
      if (!map || pins.length === 0) return;

      const targets = pins.filter((p) => matchesPreset(p, preset));
      const subset = targets.length > 0 ? targets : pins;
      const targetPitch = is3dRef.current ? DEFAULT_3D_PITCH : 0;
      const targetBearing = is3dRef.current ? DEFAULT_3D_BEARING : 0;

      if (subset.length === 1) {
        map.flyTo({
          center: [subset[0].longitude, subset[0].latitude],
          zoom: 10.5,
          pitch: targetPitch,
          bearing: targetBearing,
          duration: 750,
        });
        return;
      }

      const bounds = new LngLatBounds();
      for (const p of subset) {
        bounds.extend([p.longitude, p.latitude]);
      }
      map.fitBounds(bounds, {
        padding: 56,
        maxZoom: preset === "all" ? 5.5 : 8,
        pitch: is3dRef.current ? 46 : 0,
        bearing: is3dRef.current ? -12 : 0,
        duration: 750,
      });
    },
    [pins],
  );

  // Initialize MapLibre GL 3D map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current || webglUnavailable) return;

    if (!supportsWebGL()) {
      setWebglUnavailable(true);
      return;
    }

    registerSlopeProtocol();
    registerAspectProtocol();
    registerSnowlineProtocol();
    setWorkerUrl(maplibreWorkerUrl);

    let map: MapLibreMap;
    try {
      const initialCenter: [number, number] =
        selectedTarget !== null
          ? [selectedTarget.longitude, selectedTarget.latitude]
          : [-111.638, 40.588];
      const initialZoom = selectedTarget !== null ? 10.5 : 2;

      map = new MapLibreMap({
        container: el,
        style: createInitialMapStyle(themeRef.current, liveSnowLineMRef.current),
        center: initialCenter,
        zoom: initialZoom,
        pitch: is3dRef.current ? DEFAULT_3D_PITCH : 0,
        bearing: is3dRef.current ? DEFAULT_3D_BEARING : 0,
        maxPitch: 75,
        attributionControl: {},
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    mapRef.current = map;
    map.addControl(new NavigationControl({ visualizePitch: true }), "bottom-right");

    const canvas = map.getCanvas();
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      setWebglUnavailable(true);
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);

    const handleLoad = () => {
      setMapReady(true);
      setHasCustomBearing(Math.abs(map.getBearing()) > 0.25);
      applyMapVisualState(map, {
        is3d: is3dRef.current,
        basemap: basemapRef.current,
        showSnowLine: showSnowLineRef.current,
        showAspect: showAspectRef.current,
        showSlopeAngle: showSlopeAngleRef.current,
        showSkiRuns: showSkiRunsRef.current,
        theme: themeRef.current,
      });
    };
    map.on("load", handleLoad);

    const syncBearingState = () => {
      setHasCustomBearing(Math.abs(map.getBearing()) > 0.25);
    };
    map.on("rotate", syncBearingState);
    map.on("moveend", syncBearingState);

    const handleMapClick = (event: MapMouseEvent) => {
      const target = event.originalEvent.target as HTMLElement | null;
      if (
        target?.closest(
          ".cirque-map-pin-wrapper, .cirque-snotel-pin-wrapper, .maplibregl-popup, .maplibregl-ctrl",
        )
      ) {
        return;
      }

      const rawElevation = map.queryTerrainElevation(event.lngLat);
      const elevationM =
        typeof rawElevation === "number" && Number.isFinite(rawElevation) && rawElevation > 50
          ? Math.round(rawElevation)
          : 2600;

      setClickedPoint({
        lat: event.lngLat.lat,
        lng: event.lngLat.lng,
        elevationM,
      });
    };
    map.on("click", handleMapClick);

    const handleMapError = (event: MapEventType["error"]) => {
      const message = event?.error?.message?.toLowerCase() ?? "";
      if (
        message.includes("webgl") ||
        message.includes("context") ||
        message.includes("failed to initialize")
      ) {
        setWebglUnavailable(true);
      }
    };
    map.on("error", handleMapError);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            map.resize();
          })
        : null;
    resizeObserver?.observe(el);

    const timer = window.setTimeout(() => {
      map.resize();
    }, 60);

    return () => {
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      map.off("load", handleLoad);
      map.off("rotate", syncBearingState);
      map.off("moveend", syncBearingState);
      map.off("click", handleMapClick);
      map.off("error", handleMapError);

      for (const m of resortMarkersRef.current) {
        m.remove();
      }
      resortMarkersRef.current = [];
      for (const m of snotelMarkersRef.current) {
        m.remove();
      }
      snotelMarkersRef.current = [];
      customMarkerRef.current?.remove();
      customMarkerRef.current = null;
      customPopupRef.current?.remove();
      customPopupRef.current = null;

      map.remove();
      mapRef.current = null;
      setMapReady(false);
      hasFittedInitialRef.current = false;
      hasPositionedTargetRef.current = false;
    };
    // Initialized once when WebGL is available; selectedTarget synced via dedicated effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webglUnavailable]);

  const targetLatitude = selectedTarget?.latitude;
  const targetLongitude = selectedTarget?.longitude;
  const targetName = selectedTarget?.name;
  const targetPreset = selectedTarget?.preset;

  // Center or fly to the active resort or custom searched peak
  useEffect(() => {
    const map = mapRef.current;
    if (!map || targetLatitude === undefined || targetLongitude === undefined || !targetPreset) {
      return;
    }
    void targetName;

    setRegionPreset(targetPreset);
    hasFittedInitialRef.current = true;

    const pitch = is3dRef.current ? DEFAULT_3D_PITCH : 0;
    const bearing = is3dRef.current ? DEFAULT_3D_BEARING : 0;

    if (!hasPositionedTargetRef.current) {
      hasPositionedTargetRef.current = true;
      map.jumpTo({
        center: [targetLongitude, targetLatitude],
        zoom: 10.5,
        pitch,
        bearing,
      });
      return;
    }

    map.flyTo({
      center: [targetLongitude, targetLatitude],
      zoom: 10.5,
      pitch,
      bearing,
      duration: 750,
    });
  }, [selectedSlug, targetLatitude, targetLongitude, targetName, targetPreset]);

  // Sync 3D terrain, sky atmosphere, basemap, snow line, aspect, slope angle, and ski runs
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    applyMapVisualState(map, {
      is3d,
      basemap,
      showSnowLine,
      showAspect,
      showSlopeAngle,
      showSkiRuns,
      theme,
    });

    if (prevIs3dRef.current !== is3d) {
      prevIs3dRef.current = is3d;
      map.easeTo({
        pitch: is3d ? DEFAULT_3D_PITCH : 0,
        bearing: is3d ? DEFAULT_3D_BEARING : 0,
        duration: 550,
      });
    }
  }, [basemap, is3d, mapReady, showAspect, showSkiRuns, showSlopeAngle, showSnowLine, theme]);

  // Update snow-line protocol tile template when active forecast snow line changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || prevSnowLineMRef.current === liveSnowLineM) {
      return;
    }
    prevSnowLineMRef.current = liveSnowLineM;

    const tileUrl = `snowline://{z}/{x}/{y}?elev=${liveSnowLineM}`;
    const source = map.getSource("snow-line") as { setTiles?: (tiles: string[]) => void } | undefined;
    if (source && typeof source.setTiles === "function") {
      source.setTiles([tileUrl]);
      return;
    }

    if (map.getLayer("snow-line-layer")) {
      map.removeLayer("snow-line-layer");
    }
    if (map.getSource("snow-line")) {
      map.removeSource("snow-line");
    }
    map.addSource("snow-line", {
      type: "raster",
      tiles: [tileUrl],
      tileSize: 256,
      maxzoom: 15,
      attribution: "&copy; Cirque Live Snow Line",
    });
    map.addLayer(
      {
        id: "snow-line-layer",
        type: "raster",
        source: "snow-line",
        layout: { visibility: showSnowLineRef.current ? "visible" : "none" },
        paint: {
          "raster-opacity": 0.8,
          "raster-resampling": "linear",
        },
      },
      map.getLayer("aspect-shading-layer") ? "aspect-shading-layer" : undefined,
    );
  }, [liveSnowLineM, mapReady]);

  const radarFrames = radarQuery.data?.frames ?? [];
  const activeRadarIdx =
    radarFrames.length > 0
      ? Math.min(
          radarFrameIdx ?? Math.max(0, radarFrames.findIndex((f) => f.isNowcast) - 1),
          radarFrames.length - 1,
        )
      : 0;
  const activeRadarFrame = radarFrames[activeRadarIdx] ?? null;

  useEffect(() => {
    if (!isPlayingRadar || !showRadar || radarFrames.length <= 1) return;
    const id = window.setInterval(() => {
      setRadarFrameIdx((prev) => {
        const cur = prev ?? 0;
        return (cur + 1) % radarFrames.length;
      });
    }, 850);
    return () => window.clearInterval(id);
  }, [isPlayingRadar, showRadar, radarFrames.length]);

  // Update RainViewer radar raster overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    if (map.getLayer("radar-layer")) {
      map.removeLayer("radar-layer");
    }
    if (map.getSource("radar-source")) {
      map.removeSource("radar-source");
    }

    if (!showRadar || !activeRadarFrame?.tileUrl) {
      return;
    }

    map.addSource("radar-source", {
      type: "raster",
      tiles: [activeRadarFrame.tileUrl],
      tileSize: 256,
      maxzoom: 7,
      attribution: "&copy; RainViewer",
    });

    map.addLayer(
      {
        id: "radar-layer",
        type: "raster",
        source: "radar-source",
        paint: {
          "raster-opacity": 0.56,
          "raster-fade-duration": 180,
        },
      },
      map.getLayer("snow-halos-fill") ? "snow-halos-fill" : undefined,
    );
  }, [activeRadarFrame?.tileUrl, mapReady, showRadar]);

  // Render temporary crosshair pin + popup for click/tap-anywhere 3D point forecast
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    customMarkerRef.current?.remove();
    customMarkerRef.current = null;
    customPopupRef.current?.remove();
    customPopupRef.current = null;

    if (!clickedPoint) return;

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
      onSelectLocationRef.current({
        name: `Peak ${lat.toFixed(2)}°, ${lng.toFixed(2)}°`,
        region: "Custom Point",
        country: "GL",
        latitude: lat,
        longitude: lng,
        elevationM: resolvedElevationM,
        timezone: "auto",
        isCurated: false,
      });
    };
    ctaButton.addEventListener("click", handleCtaClick);

    popupEl.append(titleEl, coordsEl, inspectorEl, ctaButton);

    const marker = new Marker({
      element: crosshairEl,
      anchor: "center",
    })
      .setLngLat([lng, lat])
      .addTo(map);

    const popup = new Popup({
      closeButton: true,
      closeOnClick: false,
      offset: 18,
      maxWidth: "264px",
    })
      .setLngLat([lng, lat])
      .setDOMContent(popupEl)
      .addTo(map);

    const handlePopupClose = () => {
      if (isActive) {
        setClickedPoint(null);
      }
    };
    popup.on("close", handlePopupClose);

    customMarkerRef.current = marker;
    customPopupRef.current = popup;

    void sampleTerrariumPoint(lat, lng, 12, abortController.signal).then((analysis) => {
      if (!isActive || abortController.signal.aborted) {
        return;
      }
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
      if (customMarkerRef.current === marker) {
        customMarkerRef.current = null;
      }
      if (customPopupRef.current === popup) {
        customPopupRef.current = null;
      }
    };
  }, [clickedPoint]);

  // Render live USDA SNOTEL station pins
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of snotelMarkersRef.current) {
      m.remove();
    }
    snotelMarkersRef.current = [];

    if (!showSnotel || observations.length === 0) {
      return;
    }

    const created: Marker[] = [];
    const pinCleanups: Array<() => void> = [];

    for (const obs of observations) {
      const coords = stationCoordsById.get(obs.stationId.toUpperCase());
      if (!coords) continue;

      const elevationFt = Math.round(mToFt(obs.elevationM));
      const elevationM = Math.round(obs.elevationM);
      const snowDepth = formatSnow(obs.snowDepthCm, unit);
      const sweDisplay = `${formatSwe(obs.sweMm, unit)}${
        unit === "imperial" ? ` (${Math.round(obs.sweMm)} mm)` : ""
      }`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cirque-snotel-pin-wrapper";
      btn.setAttribute("aria-label", `${obs.stationName} SNOTEL — ${snowDepth}`);
      btn.title = `${obs.stationName} (${snowDepth})`;

      const dot = document.createElement("span");
      dot.className = "cirque-snotel-pin";
      btn.append(dot);

      const popup = new Popup({
        closeButton: true,
        closeOnClick: true,
        offset: 12,
        maxWidth: "240px",
      }).setHTML(
        `<div class="cirque-map-popup">
          <p class="cirque-map-popup-title">${escapeHtml(obs.stationName)}</p>
          <p class="cirque-map-popup-meta tabular-nums">${elevationFt.toLocaleString("en-US")} ft / ${elevationM.toLocaleString("en-US")} m</p>
          <div class="cirque-map-popup-stats tabular-nums">
            <span>Snow Depth: <strong>${escapeHtml(snowDepth)}</strong></span>
            <span>SWE: <strong>${escapeHtml(sweDisplay)}</strong></span>
          </div>
        </div>`,
      );

      const handlePinClick = (event: MouseEvent) => {
        event.stopPropagation();
        popup.setLngLat([coords.longitude, coords.latitude]).addTo(map);
      };
      btn.addEventListener("click", handlePinClick);
      pinCleanups.push(() => btn.removeEventListener("click", handlePinClick));

      const marker = new Marker({
        element: btn,
        anchor: "center",
      })
        .setLngLat([coords.longitude, coords.latitude])
        .addTo(map);

      const originalRemove = marker.remove.bind(marker);
      marker.remove = () => {
        btn.removeEventListener("click", handlePinClick);
        popup.remove();
        return originalRemove();
      };

      created.push(marker);
    }

    snotelMarkersRef.current = created;

    return () => {
      for (const cleanup of pinCleanups) {
        cleanup();
      }
      for (const m of created) {
        m.remove();
      }
      if (snotelMarkersRef.current === created) {
        snotelMarkersRef.current = [];
      }
    };
  }, [observations, showSnotel, stationCoordsById, unit]);

  // Update resort markers and 3D terrain-draped snowfall-intensity halos
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of resortMarkersRef.current) {
      m.remove();
    }
    resortMarkersRef.current = [];

    const haloFeatures: Array<{
      type: "Feature";
      properties: {
        fillColor: string;
        borderColor: string;
        fillOpacity: number;
        lineWidth: number;
      };
      geometry: {
        type: "Polygon";
        coordinates: [number, number][][];
      };
    }> = [];
    const createdMarkers: Marker[] = [];
    let hasSelectedMarkerInPins = false;

    const pushHalo = (
      longitude: number,
      latitude: number,
      snowCm: number | null,
      powderScore: number | null,
      isCustomPoint: boolean,
    ) => {
      if (!showSnowHalos || snowCm === null || snowCm < 1) return;
      const colors =
        powderScore !== null
          ? getPowderScoreColors(powderScore)
          : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };
      const radiusMeters = Math.min(8500, Math.max(2200, snowCm * 180));
      haloFeatures.push({
        type: "Feature",
        properties: {
          fillColor: colors.bg,
          borderColor: colors.border,
          fillOpacity: isCustomPoint ? 0.1 : 0.06,
          lineWidth: isCustomPoint ? 1.25 : 0.9,
        },
        geometry: {
          type: "Polygon",
          coordinates: [createGeoCircleRing(longitude, latitude, radiusMeters)],
        },
      });
    };

    for (const pin of pins) {
      const { item, latitude, longitude } = pin;
      const isSelected = !activePointLocation && item.slug === selectedSlug;
      if (isSelected) {
        hasSelectedMarkerInPins = true;
      }

      const snowCm = getSnowCmForWindow(item, snowWindow);
      pushHalo(longitude, latitude, snowCm, item.powderScore, false);

      createdMarkers.push(
        createSnowPinMarker({
          map,
          name: item.name,
          latitude,
          longitude,
          snowCm,
          powderScore: item.powderScore,
          snowWindow,
          unit,
          isSelected,
          onClick: () => onSelectResortRef.current(item.slug),
        }),
      );
    }

    if (selectedTarget && (selectedTarget.isCustomPoint || !hasSelectedMarkerInPins)) {
      const midBand = activeForecast?.bands.mid ?? null;
      const snowCm = midBand ? getSnowCmForWindow(midBand, snowWindow) : null;
      const powderScore = midBand ? midBand.powderScore : null;

      pushHalo(
        selectedTarget.longitude,
        selectedTarget.latitude,
        snowCm,
        powderScore,
        selectedTarget.isCustomPoint,
      );

      createdMarkers.push(
        createSnowPinMarker({
          map,
          name: selectedTarget.name,
          latitude: selectedTarget.latitude,
          longitude: selectedTarget.longitude,
          snowCm,
          powderScore,
          snowWindow,
          unit,
          isSelected: true,
          isCustomPoint: selectedTarget.isCustomPoint,
          onClick: selectedTarget.isCustomPoint
            ? undefined
            : () => onSelectResortRef.current(selectedSlug),
        }),
      );
    }

    resortMarkersRef.current = createdMarkers;

    const haloSource = map.getSource("snow-halos") as GeoJSONSource | undefined;
    if (haloSource && typeof haloSource.setData === "function") {
      haloSource.setData({
        type: "FeatureCollection",
        features: haloFeatures,
      });
    }

    if (!hasFittedInitialRef.current && pins.length > 0) {
      hasFittedInitialRef.current = true;
      fitToPreset(regionPreset);
    }

    return () => {
      for (const m of createdMarkers) {
        m.remove();
      }
      if (resortMarkersRef.current === createdMarkers) {
        resortMarkersRef.current = [];
      }
    };
  }, [
    activeForecast,
    activePointLocation,
    fitToPreset,
    mapReady,
    pins,
    regionPreset,
    selectedSlug,
    selectedTarget,
    showSnowHalos,
    snowWindow,
    unit,
  ]);

  const handleSelectPreset = (preset: RegionPreset) => {
    setRegionPreset(preset);
    fitToPreset(preset);
  };

  const handleResetNorth3d = useCallback(() => {
    const map = mapRef.current;
    if (!is3dRef.current) {
      prevIs3dRef.current = true;
      setIs3d(true);
    }
    if (map) {
      map.easeTo({
        pitch: DEFAULT_3D_PITCH,
        bearing: 0,
        duration: 550,
      });
    }
    setHasCustomBearing(false);
  }, []);

  const radarAvailable = radarFrames.length > 0;
  const radarTimeLabel = useMemo(
    () => formatRadarTimeLabel(activeRadarFrame),
    [activeRadarFrame],
  );

  const filteredFallbackPins = useMemo(
    () => pins.filter((p) => matchesPreset(p, regionPreset)),
    [pins, regionPreset],
  );

  const activeOverlayCount =
    Number(showSnowLine) +
    Number(showSlopeAngle) +
    Number(showAspect) +
    Number(showSkiRuns) +
    Number(showSnotel && observations.length > 0) +
    Number(showRadar && radarAvailable);

  const formattedSnowLine = formatElevation(liveSnowLineM, unit);
  const activeBasemapLabel =
    BASEMAP_OPTIONS.find((option) => option.value === basemap)?.label ?? "Winter 3D";

  const layerSections = [
    {
      title: "Terrain Analysis",
      items: [
        {
          key: "snow-line",
          icon: <Snowflake className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Live Snow Line",
          description: `Freezing contour at ${formattedSnowLine}`,
          active: showSnowLine,
          disabled: false,
          onToggle: () => setShowSnowLine((prev) => !prev),
        },
        {
          key: "slope-angle",
          icon: <Mountain className="h-4 w-4 text-amber" aria-hidden="true" />,
          label: "Slope Angle (30°–45°)",
          description: "Avalanche terrain shading",
          active: showSlopeAngle,
          disabled: false,
          onToggle: () => setShowSlopeAngle((prev) => !prev),
        },
        {
          key: "aspect",
          icon: <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Aspect (N/S)",
          description: "North powder vs South solar",
          active: showAspect,
          disabled: false,
          onToggle: () => setShowAspect((prev) => !prev),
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
          onToggle: () => setShowSkiRuns((prev) => !prev),
        },
        {
          key: "snotel",
          icon: <Radio className="h-4 w-4 text-alpine" aria-hidden="true" />,
          label: "SNOTEL",
          description:
            observations.length > 0
              ? "Live USDA snowpack stations"
              : "No SNOTEL stations for this mountain",
          active: showSnotel && observations.length > 0,
          disabled: observations.length === 0,
          onToggle: () => setShowSnotel((prev) => !prev),
        },
        {
          key: "radar",
          icon: <CloudRain className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Live Radar",
          description: radarAvailable ? "RainViewer precipitation" : "Radar unavailable offline",
          active: showRadar,
          disabled: false,
          onToggle: () => setShowRadar((prev) => !prev),
        },
        {
          key: "halos",
          icon: <Compass className="h-4 w-4 text-glacier" aria-hidden="true" />,
          label: "Snow Halos",
          description: "Subtle snowfall radius rings",
          active: showSnowHalos,
          disabled: false,
          onToggle: () => setShowSnowHalos((prev) => !prev),
        },
      ],
    },
  ];

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            3D Terrain &amp; Powder Map
          </h1>
          <p className="text-xs text-ink-muted sm:text-sm">
            Winter 3D relief, live snow line, aspect &amp; slope shading, ski runs, SNOTEL pins, and
            live radar
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={snowWindow} onValueChange={(v) => setSnowWindow(v as SnowWindow)}>
            <TabsList>
              <TabsTrigger value="24h">24h Snow</TabsTrigger>
              <TabsTrigger value="48h">48h Snow</TabsTrigger>
              <TabsTrigger value="7d">7-Day Snow</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/40 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              Region:
            </span>
            {(
              [
                ["all", "All"],
                ...CONTINENT_OPTIONS.map((option) => [option.key, option.label] as const),
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                size="sm"
                variant={regionPreset === key ? "primary" : "secondary"}
                onClick={() => handleSelectPreset(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {radarQuery.isPending ? (
              <Badge variant="outline">Loading radar…</Badge>
            ) : radarAvailable ? (
              <Badge variant={showRadar ? "glacier" : "outline"}>
                <Radio className="h-3 w-3" aria-hidden="true" />
                {showRadar
                  ? `Live Radar${radarTimeLabel ? ` (${radarTimeLabel})` : ""}`
                  : "Radar paused"}
              </Badge>
            ) : (
              <Badge variant="outline" title="Continuing with basemap and resort pins">
                Radar offline
              </Badge>
            )}

            {radarAvailable && showRadar && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsPlayingRadar((prev) => !prev)}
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
        </div>

        <div className="relative h-[460px] w-full sm:h-[560px]">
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
                    onClick={() => setBasemap(option.value)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>

              <Button
                variant={is3d ? "primary" : "outline"}
                size="sm"
                className={cn("h-9 rounded-full px-3 shadow-md backdrop-blur-md", !is3d && "bg-surface/95")}
                onClick={() => setIs3d((prev) => !prev)}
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
                  onClick={handleResetNorth3d}
                  aria-label="Reset North / 3D view"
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
                onClick={() => setLayersOpen((prev) => !prev)}
                aria-expanded={layersOpen}
                aria-controls="map-layers-drawer"
                aria-label="Layers"
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Layers</span>
                {activeOverlayCount > 0 && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs font-semibold tabular-nums",
                      layersOpen
                        ? "bg-surface/20 text-surface"
                        : "bg-glacier-soft text-glacier",
                    )}
                  >
                    {activeOverlayCount}
                  </span>
                )}
              </Button>
            </div>

            {layersOpen && (
              <div
                id="map-layers-drawer"
                data-testid="map-layers-drawer"
                role="region"
                aria-label="Map layers"
                className="pointer-events-auto max-h-[380px] w-[300px] max-w-[calc(100vw-2.5rem)] space-y-3.5 overflow-y-auto rounded-2xl border border-border-strong bg-surface/95 p-3.5 shadow-xl backdrop-blur-xl sm:max-h-[470px] sm:w-[320px]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold tracking-wide text-ink uppercase">
                    Map Layers
                  </span>
                  <button
                    type="button"
                    onClick={() => setLayersOpen(false)}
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
                        onClick={() => setBasemap(option.value)}
                        className={cn(
                          "cursor-pointer rounded-lg px-2 py-1.5 text-xs font-medium transition-colors",
                          basemap === option.value
                            ? "bg-surface text-ink shadow-xs"
                            : "text-ink-muted hover:text-ink",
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
                              <span className="block truncate text-xs font-semibold text-ink">
                                {layer.label}
                              </span>
                              <span className="block truncate text-xs text-ink-muted tabular-nums">
                                {layer.description}
                              </span>
                            </span>
                          </span>
                          <span
                            aria-hidden="true"
                            className={cn(
                              "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                              layer.active
                                ? "border-glacier bg-glacier text-white"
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
            )}
          </div>

          {webglUnavailable ? (
            <div
              data-testid="map-webgl-fallback"
              className="flex h-full w-full flex-col gap-4 overflow-y-auto bg-surface-subtle/50 p-5 pt-24 sm:pt-16"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-surface p-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle
                    className="mt-0.5 h-5 w-5 shrink-0 text-amber"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-ink">
                      3D terrain requires WebGL
                    </p>
                    <p className="text-xs text-ink-muted">
                      Enable hardware acceleration or WebGL to view 3D terrain and slope shading, or
                      pick a mountain forecast below.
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
                  const isSelected = !activePointLocation && pin.item.slug === selectedSlug;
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
                          Score {pin.item.powderScore.toFixed(1)} • {pin.latitude.toFixed(2)}°,{" "}
                          {pin.longitude.toFixed(2)}°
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
            </div>
          ) : (
            <div
              ref={containerRef}
              className="h-full w-full"
              aria-label="Interactive 3D resort snow map"
            />
          )}

          {!webglUnavailable && isLoading && pins.length === 0 && (
            <div className="pointer-events-none absolute top-3 left-3 z-10 rounded-full border border-border bg-surface/85 px-3.5 py-1.5 text-xs font-medium text-ink shadow-sm backdrop-blur-md">
              Loading resort snow pins…
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-4 py-3 text-xs text-ink-muted">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="font-medium text-ink-secondary">Powder Score:</span>
            {[9.2, 8.2, 7.0, 5.5].map((sample) => {
              const c = getPowderScoreColors(sample);
              return (
                <span key={c.label} className="inline-flex items-center gap-1.5 tabular-nums">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: c.bg }}
                    aria-hidden="true"
                  />
                  {c.label}
                </span>
              );
            })}
            {showSnotel && observations.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full border border-white"
                  style={{ backgroundColor: "#0d9488" }}
                  aria-hidden="true"
                />
                SNOTEL station
              </span>
            )}
            {showSnowLine && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink-secondary">Live Snow Line:</span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <span
                    className="h-2.5 w-2.5 rounded-xs"
                    style={{ backgroundColor: "#0ea5e9" }}
                    aria-hidden="true"
                  />
                  {formattedSnowLine}
                </span>
              </div>
            )}
            {showAspect && (
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-medium text-ink-secondary">Aspect:</span>
                {ASPECT_LEGEND.map((band) => (
                  <span key={band.label} className="inline-flex items-center gap-1">
                    <span
                      className="h-2.5 w-2.5 rounded-xs"
                      style={{ backgroundColor: band.color }}
                      aria-hidden="true"
                    />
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
                    <span
                      className="h-2.5 w-2.5 rounded-xs"
                      style={{ backgroundColor: band.color }}
                      aria-hidden="true"
                    />
                    {band.label}
                  </span>
                ))}
              </div>
            )}
          </div>
          <span className="tabular-nums">
            {pins.length} curated mountains • {snowWindow} consensus p50 • Click terrain for custom
            peak
          </span>
        </div>
      </Card>
    </section>
  );
}
