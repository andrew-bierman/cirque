import {
  type BasemapMode,
  type ClickedPointState,
  DEFAULT_3D_BEARING,
  DEFAULT_3D_PITCH,
  DEFAULT_SNOWLINE_M,
  type MapStormLeader,
  type MapVisualState,
  type RadarTimelineFrame,
  type RegionPreset,
  type ResortPinDatum,
  type SnowWindow,
  applyMapVisualState,
  attachClickedPointOverlay,
  createInitialMapStyle,
  fetchRainViewerRadar,
  formatRadarTimeLabel,
  matchesPreset,
  rankMapStormLeaders,
  sortFallbackPinsByStorm,
  stepRadarFrameIndex,
  summarizeRadarFrame,
  syncMapRadarLayer,
  terrainElevationM,
} from "@/lib/map-helpers";
import {
  type ResortPinEntry,
  buildResortPins,
  buildStationCoordsById,
  countActiveMapOverlays,
  createSnotelMapMarkers,
  extractForecastSnowLineM,
  reconcileResortPinsAndHalos,
  resolveSelectedMapTarget,
} from "@/lib/map-markers";
import {
  CLEAR_ALL_OVERLAYS,
  type MapLayerPresetId,
  type MapOverlayVisibility,
  getActiveMapPreset,
  resolveMapPresetState,
} from "@/lib/map-presets";
import {
  registerAspectProtocol,
  registerSlopeProtocol,
  registerSnowlineProtocol,
  supportsWebGL,
} from "@/lib/map-terrain";
import { getContinentForResort } from "@/lib/regions";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation } from "@/lib/units";
import type {
  CompareResortItem,
  ForecastResponse,
  Resort,
  SearchLocationResult,
  SnotelObservation,
} from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  LngLatBounds,
  Map as MapLibreMap,
  type MapEventType,
  type MapMouseEvent,
  type Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface UseMapControllerOptions {
  resorts: Resort[];
  compareItems: CompareResortItem[];
  unavailableResorts: Resort[];
  observations: SnotelObservation[];
  unit: UnitSystem;
  theme: ThemeMode;
  selectedSlug: string;
  activePointLocation: { name: string; latitude: number; longitude: number } | null;
  activeForecast: ForecastResponse | null;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
}

const EMPTY_RADAR_FRAMES: RadarTimelineFrame[] = [];
const EMPTY_FALLBACK_PINS: ResortPinDatum[] = [];

function resolveActiveRadarIndex(
  radarFrames: readonly RadarTimelineFrame[],
  radarFrameIdx: number | null,
): number {
  if (radarFrames.length === 0) return 0;
  const fallbackIdx = Math.max(0, radarFrames.findIndex((f) => f.isNowcast) - 1);
  return Math.min(radarFrameIdx ?? fallbackIdx, radarFrames.length - 1);
}

/** Manages MapLibre GL 3D terrain state, overlays, radar loop, SNOTEL pins, and point inspection. */
export function useMapController({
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
}: UseMapControllerOptions) {
  const selectedTarget = useMemo(
    () => resolveSelectedMapTarget(activePointLocation, resorts, selectedSlug),
    [activePointLocation, resorts, selectedSlug],
  );

  const forecastSnowLineM = useMemo(
    () => extractForecastSnowLineM(activeForecast),
    [activeForecast],
  );

  // The map style needs a height even while the layer is off for want of a forecast
  const liveSnowLineM = forecastSnowLineM ?? DEFAULT_SNOWLINE_M;

  const [snowWindow, setSnowWindow] = useState<SnowWindow>("48h");
  const [is3d, setIs3d] = useState(true);
  const [hasCustomBearing, setHasCustomBearing] = useState(
    () => Math.abs(DEFAULT_3D_BEARING) > 0.25,
  );
  const [basemap, setBasemap] = useState<BasemapMode>("winter");
  const [wantsSnowLine, setShowSnowLine] = useState(false);
  const showSnowLine = wantsSnowLine && forecastSnowLineM !== null;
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
  const [mapReady, setMapReady] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const layersOverlayRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const snotelMarkersRef = useRef<Marker[]>([]);
  const resortPinRegistryRef = useRef<Map<string, ResortPinEntry>>(new Map());
  const resortPinMapRef = useRef<MapLibreMap | null>(null);
  const hadHalosRef = useRef(false);

  const onSelectLocationRef = useRef(onSelectLocation);
  const onSelectResortRef = useRef(onSelectResort);
  const selectedTargetRef = useRef(selectedTarget);
  const hasFittedInitialRef = useRef(false);
  const hasPositionedTargetRef = useRef(false);
  const prevIs3dRef = useRef(is3d);
  const prevSnowLineMRef = useRef(liveSnowLineM);
  const prevVisualStateRef = useRef<MapVisualState | null>(null);
  const loadedRadarTileUrlRef = useRef<string | null>(null);
  const regionPresetRef = useRef(regionPreset);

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
    onSelectResortRef.current = onSelectResort;
    selectedTargetRef.current = selectedTarget;
    regionPresetRef.current = regionPreset;
    is3dRef.current = is3d;
    basemapRef.current = basemap;
    showSnowLineRef.current = showSnowLine;
    showAspectRef.current = showAspect;
    showSlopeAngleRef.current = showSlopeAngle;
    showSkiRunsRef.current = showSkiRuns;
    liveSnowLineMRef.current = liveSnowLineM;
    themeRef.current = theme;
    unitRef.current = unit;
  }, [
    basemap,
    is3d,
    liveSnowLineM,
    onSelectLocation,
    onSelectResort,
    regionPreset,
    selectedTarget,
    showAspect,
    showSkiRuns,
    showSlopeAngle,
    showSnowLine,
    theme,
    unit,
  ]);

  useEffect(() => {
    if (!layersOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLayersOpen(false);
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

  const pins = useMemo(() => buildResortPins(compareItems, resorts), [compareItems, resorts]);

  // Stations always belong to the selected resort
  const stationTimezone = useMemo(
    () => resorts.find(({ slug }) => slug === selectedSlug)?.timezone ?? "UTC",
    [resorts, selectedSlug],
  );

  const stationCoordsById = useMemo(() => buildStationCoordsById(resorts), [resorts]);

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
          center: [subset[0]!.longitude, subset[0]!.latitude],
          zoom: 10.5,
          pitch: targetPitch,
          bearing: targetBearing,
          duration: 750,
        });
        return;
      }

      const bounds = new LngLatBounds();
      for (let i = 0; i < subset.length; i++) {
        const p = subset[i]!;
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

    const pinRegistry = resortPinRegistryRef.current;

    registerSlopeProtocol();
    registerAspectProtocol();
    registerSnowlineProtocol();
    setWorkerUrl(maplibreWorkerUrl);

    let map: MapLibreMap;
    try {
      const initialTarget = selectedTargetRef.current;
      const initialCenter: [number, number] =
        initialTarget !== null ? [initialTarget.longitude, initialTarget.latitude] : [-111.638, 40.588];
      map = new MapLibreMap({
        container: el,
        style: createInitialMapStyle(themeRef.current, liveSnowLineMRef.current),
        center: initialCenter,
        zoom: initialTarget !== null ? 10.5 : 2,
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
    prevVisualStateRef.current = null;
    loadedRadarTileUrlRef.current = null;
    hadHalosRef.current = false;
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
      const initialVisualState: MapVisualState = {
        is3d: is3dRef.current,
        basemap: basemapRef.current,
        showSnowLine: showSnowLineRef.current,
        showAspect: showAspectRef.current,
        showSlopeAngle: showSlopeAngleRef.current,
        showSkiRuns: showSkiRunsRef.current,
        theme: themeRef.current,
      };
      applyMapVisualState(map, initialVisualState, null);
      prevVisualStateRef.current = initialVisualState;
    };
    map.on("load", handleLoad);

    const syncBearingState = () => setHasCustomBearing(Math.abs(map.getBearing()) > 0.25);
    map.on("rotate", syncBearingState);
    map.on("moveend", syncBearingState);

    const handleMapClick = (event: MapMouseEvent) => {
      const target = event.originalEvent.target as HTMLElement | null;
      if (target?.closest(".cirque-map-pin-wrapper, .cirque-snotel-pin-wrapper, .maplibregl-popup, .maplibregl-ctrl")) {
        return;
      }
      const elevationM = terrainElevationM(
        map.queryTerrainElevation(event.lngLat),
        map.getTerrain()?.exaggeration,
      );
      setClickedPoint({ lat: event.lngLat.lat, lng: event.lngLat.lng, elevationM });
    };
    map.on("click", handleMapClick);

    const handleMapError = (event: MapEventType["error"]) => {
      const message = event?.error?.message?.toLowerCase() ?? "";
      if (message.includes("webgl") || message.includes("context") || message.includes("failed to initialize")) {
        setWebglUnavailable(true);
      }
    };
    map.on("error", handleMapError);

    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => map.resize()) : null;
    resizeObserver?.observe(el);
    const timer = window.setTimeout(() => map.resize(), 60);

    return () => {
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      map.off("load", handleLoad);
      map.off("rotate", syncBearingState);
      map.off("moveend", syncBearingState);
      map.off("click", handleMapClick);
      map.off("error", handleMapError);
      for (const entry of pinRegistry.values()) entry.marker.remove();
      pinRegistry.clear();
      resortPinMapRef.current = null;
      for (const m of snotelMarkersRef.current) m.remove();
      snotelMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
      prevVisualStateRef.current = null;
      loadedRadarTileUrlRef.current = null;
      hadHalosRef.current = false;
      setMapReady(false);
      hasFittedInitialRef.current = false;
      hasPositionedTargetRef.current = false;
    };
  }, [webglUnavailable]);

  const targetLatitude = selectedTarget?.latitude;
  const targetLongitude = selectedTarget?.longitude;
  const targetPreset = selectedTarget?.preset;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || targetLatitude === undefined || targetLongitude === undefined || !targetPreset) return;
    setRegionPreset(targetPreset);
    hasFittedInitialRef.current = true;
    const pitch = is3dRef.current ? DEFAULT_3D_PITCH : 0;
    const bearing = is3dRef.current ? DEFAULT_3D_BEARING : 0;

    if (!hasPositionedTargetRef.current) {
      hasPositionedTargetRef.current = true;
      map.jumpTo({ center: [targetLongitude, targetLatitude], zoom: 10.5, pitch, bearing });
      return;
    }
    map.flyTo({ center: [targetLongitude, targetLatitude], zoom: 10.5, pitch, bearing, duration: 750 });
  }, [selectedSlug, targetLatitude, targetLongitude, targetPreset]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const nextState: MapVisualState = {
      is3d,
      basemap,
      showSnowLine,
      showAspect,
      showSlopeAngle,
      showSkiRuns,
      theme,
    };
    applyMapVisualState(map, nextState, prevVisualStateRef.current);
    prevVisualStateRef.current = nextState;
    if (prevIs3dRef.current !== is3d) {
      prevIs3dRef.current = is3d;
      map.easeTo({ pitch: is3d ? DEFAULT_3D_PITCH : 0, bearing: is3d ? DEFAULT_3D_BEARING : 0, duration: 550 });
    }
  }, [basemap, is3d, mapReady, showAspect, showSkiRuns, showSlopeAngle, showSnowLine, theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || prevSnowLineMRef.current === liveSnowLineM) return;
    prevSnowLineMRef.current = liveSnowLineM;
    const tileUrl = `snowline://{z}/{x}/{y}?elev=${liveSnowLineM}`;
    const source = map.getSource("snow-line") as { setTiles?: (tiles: string[]) => void } | undefined;
    if (source && typeof source.setTiles === "function") {
      source.setTiles([tileUrl]);
      return;
    }
    if (map.getLayer("snow-line-layer")) map.removeLayer("snow-line-layer");
    if (map.getSource("snow-line")) map.removeSource("snow-line");
    map.addSource("snow-line", { type: "raster", tiles: [tileUrl], tileSize: 256, maxzoom: 15, attribution: "&copy; Cirque Live Snow Line" });
    map.addLayer(
      {
        id: "snow-line-layer",
        type: "raster",
        source: "snow-line",
        layout: { visibility: showSnowLineRef.current ? "visible" : "none" },
        paint: { "raster-opacity": 0.8, "raster-resampling": "linear" },
      },
      map.getLayer("aspect-shading-layer") ? "aspect-shading-layer" : undefined,
    );
  }, [liveSnowLineM, mapReady]);

  const radarFrames = radarQuery.data?.frames ?? EMPTY_RADAR_FRAMES;
  const activeRadarIdx = resolveActiveRadarIndex(radarFrames, radarFrameIdx);
  const activeRadarFrame = radarFrames[activeRadarIdx] ?? null;

  useEffect(() => {
    if (!isPlayingRadar || !showRadar || radarFrames.length <= 1) return;
    const id = window.setInterval(() => {
      setRadarFrameIdx((prev) => ((prev ?? 0) + 1) % radarFrames.length);
    }, 850);
    return () => window.clearInterval(id);
  }, [isPlayingRadar, showRadar, radarFrames.length]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    loadedRadarTileUrlRef.current = syncMapRadarLayer(map, {
      showRadar,
      tileUrl: activeRadarFrame?.tileUrl ?? null,
      loadedTileUrl: loadedRadarTileUrlRef.current,
    });
  }, [activeRadarFrame?.tileUrl, mapReady, showRadar]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !clickedPoint) return;
    return attachClickedPointOverlay(
      map,
      clickedPoint,
      unitRef,
      (loc) => onSelectLocationRef.current(loc),
      () => setClickedPoint(null),
    );
  }, [clickedPoint]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const m of snotelMarkersRef.current) m.remove();
    snotelMarkersRef.current = [];
    if (!showSnotel || observations.length === 0) return;

    const { markers, cleanup } = createSnotelMapMarkers({
      map,
      observations,
      stationCoordsById,
      stationTimezone,
      unit,
    });
    snotelMarkersRef.current = markers;
    return () => {
      cleanup();
      if (snotelMarkersRef.current === markers) snotelMarkersRef.current = [];
    };
  }, [observations, showSnotel, stationCoordsById, stationTimezone, unit]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (resortPinMapRef.current !== map) {
      for (const entry of resortPinRegistryRef.current.values()) entry.marker.remove();
      resortPinRegistryRef.current.clear();
      resortPinMapRef.current = map;
      hadHalosRef.current = false;
    }

    hadHalosRef.current = reconcileResortPinsAndHalos({
      map,
      registry: resortPinRegistryRef.current,
      pins,
      unavailableResorts,
      selectedSlug,
      activePointLocation,
      selectedTarget,
      activeForecast,
      snowWindow,
      unit,
      showSnowHalos,
      hadHalosPreviously: hadHalosRef.current,
      onSelectResort: (slug) => onSelectResortRef.current(slug),
    });

    if (!hasFittedInitialRef.current && pins.length > 0) {
      hasFittedInitialRef.current = true;
      fitToPreset(regionPresetRef.current);
    }
  }, [
    activeForecast,
    activePointLocation,
    fitToPreset,
    mapReady,
    pins,
    selectedSlug,
    selectedTarget,
    showSnowHalos,
    snowWindow,
    unavailableResorts,
    unit,
  ]);

  const handleSelectPreset = useCallback(
    (preset: RegionPreset) => {
      setRegionPreset(preset);
      fitToPreset(preset);
    },
    [fitToPreset],
  );

  const handleSelectSnowWindow = useCallback((next: string) => {
    setSnowWindow(next as SnowWindow);
  }, []);

  const handleTogglePlayRadar = useCallback(() => setIsPlayingRadar((prev) => !prev), []);
  const handleToggle3d = useCallback(() => setIs3d((prev) => !prev), []);
  const handleToggleLayersOpen = useCallback(() => setLayersOpen((prev) => !prev), []);
  const handleCloseLayers = useCallback(() => setLayersOpen(false), []);
  const handleToggleSnowLine = useCallback(() => setShowSnowLine((prev) => !prev), []);
  const handleToggleSlopeAngle = useCallback(() => setShowSlopeAngle((prev) => !prev), []);
  const handleToggleAspect = useCallback(() => setShowAspect((prev) => !prev), []);
  const handleToggleSkiRuns = useCallback(() => setShowSkiRuns((prev) => !prev), []);
  const handleToggleSnotel = useCallback(() => setShowSnotel((prev) => !prev), []);
  const handleToggleRadar = useCallback(() => setShowRadar((prev) => !prev), []);
  const handleToggleSnowHalos = useCallback(() => setShowSnowHalos((prev) => !prev), []);

  const handleJumpToLeader = useCallback(
    (leader: MapStormLeader) => {
      const map = mapRef.current;
      if (map) {
        map.flyTo({
          center: [leader.longitude, leader.latitude],
          zoom: 10.5,
          pitch: is3dRef.current ? DEFAULT_3D_PITCH : 0,
          bearing: is3dRef.current ? DEFAULT_3D_BEARING : 0,
          duration: 750,
        });
      }
      if (activePointLocation !== null || leader.slug !== selectedSlug) {
        onSelectResortRef.current(leader.slug);
      }
    },
    [activePointLocation, selectedSlug],
  );

  const handleSelectRadarFrame = useCallback(
    (nextIdx: number) => {
      if (radarFrames.length === 0) return;
      setIsPlayingRadar(false);
      setRadarFrameIdx(Math.max(0, Math.min(radarFrames.length - 1, Math.trunc(nextIdx))));
    },
    [radarFrames.length],
  );

  const handleStepRadarFrame = useCallback(
    (delta: number) => {
      if (radarFrames.length <= 1) return;
      setIsPlayingRadar(false);
      setRadarFrameIdx((prev) =>
        stepRadarFrameIndex(prev ?? activeRadarIdx, delta, radarFrames.length),
      );
    },
    [activeRadarIdx, radarFrames.length],
  );

  const handleResetNorth3d = useCallback(() => {
    const map = mapRef.current;
    if (!is3dRef.current) {
      prevIs3dRef.current = true;
      setIs3d(true);
    }
    if (map) {
      map.easeTo({ pitch: DEFAULT_3D_PITCH, bearing: 0, duration: 550 });
    }
    setHasCustomBearing(false);
  }, []);

  const radarAvailable = radarFrames.length > 0;
  const applyOverlayVisibility = useCallback((next: MapOverlayVisibility) => {
    setShowSnowLine(next.showSnowLine);
    setShowSlopeAngle(next.showSlopeAngle);
    setShowAspect(next.showAspect);
    setShowSkiRuns(next.showSkiRuns);
    setShowSnotel(next.showSnotel);
    setShowRadar(next.showRadar);
    setShowSnowHalos(next.showSnowHalos);
    if (!next.showRadar) {
      setIsPlayingRadar(false);
    }
  }, []);

  const hasSnowLine = forecastSnowLineM !== null;
  const hasSnotel = observations.length > 0;

  const handleApplyLayerPreset = useCallback(
    (presetId: MapLayerPresetId) => {
      applyOverlayVisibility(
        resolveMapPresetState(presetId, {
          hasSnowLine,
          hasSnotel,
          radarAvailable,
        }),
      );
    },
    [applyOverlayVisibility, hasSnowLine, hasSnotel, radarAvailable],
  );

  const handleClearAllOverlays = useCallback(() => {
    applyOverlayVisibility(CLEAR_ALL_OVERLAYS);
  }, [applyOverlayVisibility]);

  const activeLayerPreset = useMemo(
    () =>
      getActiveMapPreset(
        {
          showSnowLine,
          showSlopeAngle,
          showAspect,
          showSkiRuns,
          showSnotel,
          showRadar,
          showSnowHalos,
        },
        { hasSnowLine, hasSnotel, radarAvailable },
      ),
    [
      hasSnowLine,
      hasSnotel,
      radarAvailable,
      showAspect,
      showRadar,
      showSkiRuns,
      showSlopeAngle,
      showSnowHalos,
      showSnowLine,
      showSnotel,
    ],
  );

  const radarTimeLabel = useMemo(() => formatRadarTimeLabel(activeRadarFrame), [activeRadarFrame]);
  const radarFrameSummary = useMemo(
    () => summarizeRadarFrame(radarFrames, activeRadarIdx),
    [activeRadarIdx, radarFrames],
  );
  // Skip sorting all fallback pins on WebGL-capable browsers where the fallback list is never rendered.
  const filteredFallbackPins = useMemo(
    () =>
      webglUnavailable ? sortFallbackPinsByStorm(pins, regionPreset, snowWindow) : EMPTY_FALLBACK_PINS,
    [pins, regionPreset, snowWindow, webglUnavailable],
  );
  const stormLeaders = useMemo(
    () => rankMapStormLeaders(pins, regionPreset, snowWindow, 5),
    [pins, regionPreset, snowWindow],
  );
  const activeOverlayCount = countActiveMapOverlays({
    showSnowLine,
    showSlopeAngle,
    showAspect,
    showSkiRuns,
    showSnotel,
    observationsCount: observations.length,
    showRadar,
    radarAvailable,
    showSnowHalos,
  });
  const formattedSnowLine =
    forecastSnowLineM === null ? null : formatElevation(forecastSnowLineM, unit);
  const filteredUnavailableResorts = useMemo(
    () =>
      regionPreset === "all"
        ? unavailableResorts
        : unavailableResorts.filter((resort) => getContinentForResort(resort) === regionPreset),
    [regionPreset, unavailableResorts],
  );

  return {
    containerRef,
    layersOverlayRef,
    pins,
    filteredFallbackPins,
    filteredUnavailableResorts,
    stormLeaders,
    snowWindow,
    setSnowWindow,
    is3d,
    setIs3d,
    hasCustomBearing,
    basemap,
    setBasemap,
    showSnowLine,
    setShowSnowLine,
    showAspect,
    setShowAspect,
    showSlopeAngle,
    setShowSlopeAngle,
    showSkiRuns,
    setShowSkiRuns,
    showSnotel,
    setShowSnotel,
    showRadar,
    setShowRadar,
    showSnowHalos,
    setShowSnowHalos,
    layersOpen,
    setLayersOpen,
    isPlayingRadar,
    setIsPlayingRadar,
    regionPreset,
    webglUnavailable,
    radarQueryPending: radarQuery.isPending,
    radarAvailable,
    radarTimeLabel,
    radarFrameCount: radarFrames.length,
    activeRadarIdx,
    radarFrameSummary,
    activeOverlayCount,
    activeLayerPreset,
    formattedSnowLine,
    handleSelectPreset,
    handleSelectSnowWindow,
    handleTogglePlayRadar,
    handleToggle3d,
    handleToggleLayersOpen,
    handleCloseLayers,
    handleToggleSnowLine,
    handleToggleSlopeAngle,
    handleToggleAspect,
    handleToggleSkiRuns,
    handleToggleSnotel,
    handleToggleRadar,
    handleToggleSnowHalos,
    handleJumpToLeader,
    handleSelectRadarFrame,
    handleStepRadarFrame,
    handleResetNorth3d,
    handleApplyLayerPreset,
    handleClearAllOverlays,
  };
}
