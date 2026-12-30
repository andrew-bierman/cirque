import { formatReading, formatTimeWithAge } from "@/lib/data-source";
import {
  type BasemapMode,
  type ClickedPointState,
  DEFAULT_3D_BEARING,
  DEFAULT_3D_PITCH,
  DEFAULT_SNOWLINE_M,
  type MapStormLeader,
  type RadarTimelineFrame,
  type RegionPreset,
  type ResortPinDatum,
  type SnowWindow,
  applyMapVisualState,
  attachClickedPointOverlay,
  createInitialMapStyle,
  createSnowPinMarker,
  escapeHtml,
  fetchRainViewerRadar,
  formatRadarTimeLabel,
  getPowderScoreColors,
  getSnowCmForWindow,
  matchesPreset,
  rankMapStormLeaders,
  sortFallbackPinsByStorm,
  stepRadarFrameIndex,
  summarizeRadarFrame,
  terrainElevationM,
} from "@/lib/map-helpers";
import {
  createGeoCircleRing,
  registerAspectProtocol,
  registerSlopeProtocol,
  registerSnowlineProtocol,
  supportsWebGL,
} from "@/lib/map-terrain";
import { getContinentForResort } from "@/lib/regions";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation, formatSnow, formatSwe, mToFt } from "@/lib/units";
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
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  type MapEventType,
  type MapMouseEvent,
  Marker,
  NavigationControl,
  Popup,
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
    if (!resort) return null;
    return {
      name: resort.name,
      latitude: resort.latitude,
      longitude: resort.longitude,
      preset: getContinentForResort(resort),
      isCustomPoint: false,
    };
  }, [activePointLocation, resorts, selectedSlug]);

  const forecastSnowLineM = useMemo(() => {
    const mid = activeForecast?.bands.mid;
    const candidate =
      mid?.hourly[0]?.snowLineM ??
      mid?.hourly[0]?.freezingLevelM ??
      mid?.daily[0]?.snowLineMinM;
    return typeof candidate === "number" && Number.isFinite(candidate)
      ? Math.round(candidate)
      : null;
  }, [activeForecast]);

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
  const resortMarkersRef = useRef<Marker[]>([]);
  const snotelMarkersRef = useRef<Marker[]>([]);

  const onSelectLocationRef = useRef(onSelectLocation);
  const onSelectResortRef = useRef(onSelectResort);
  // The map is built once, so the target it opens on is read through a ref: a later selection
  // must never re-create the map, and the reposition effect below handles it instead.
  const selectedTargetRef = useRef(selectedTarget);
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

  useEffect(() => { onSelectLocationRef.current = onSelectLocation; }, [onSelectLocation]);
  useEffect(() => { onSelectResortRef.current = onSelectResort; }, [onSelectResort]);
  useEffect(() => { selectedTargetRef.current = selectedTarget; }, [selectedTarget]);
  useEffect(() => { is3dRef.current = is3d; }, [is3d]);
  useEffect(() => { basemapRef.current = basemap; }, [basemap]);
  useEffect(() => { showSnowLineRef.current = showSnowLine; }, [showSnowLine]);
  useEffect(() => { showAspectRef.current = showAspect; }, [showAspect]);
  useEffect(() => { showSlopeAngleRef.current = showSlopeAngle; }, [showSlopeAngle]);
  useEffect(() => { showSkiRunsRef.current = showSkiRuns; }, [showSkiRuns]);
  useEffect(() => { liveSnowLineMRef.current = liveSnowLineM; }, [liveSnowLineM]);
  useEffect(() => { themeRef.current = theme; }, [theme]);
  useEffect(() => { unitRef.current = unit; }, [unit]);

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

  const pins: ResortPinDatum[] = useMemo(() => {
    const coordsBySlug = new Map<string, { latitude: number; longitude: number }>();
    for (const r of RESORTS_CATALOG) coordsBySlug.set(r.slug, { latitude: r.latitude, longitude: r.longitude });
    for (const r of resorts) coordsBySlug.set(r.slug, { latitude: r.latitude, longitude: r.longitude });
    return compareItems
      .map((item) => {
        const coords = coordsBySlug.get(item.slug);
        return coords ? { item, latitude: coords.latitude, longitude: coords.longitude } : null;
      })
      .filter((pin): pin is ResortPinDatum => pin !== null);
  }, [compareItems, resorts]);

  // Stations always belong to the selected resort
  const stationTimezone =
    resorts.find(({ slug }) => slug === selectedSlug)?.timezone ?? "UTC";

  const stationCoordsById = useMemo(() => {
    const coords = new Map<string, { latitude: number; longitude: number }>();
    for (const r of [...RESORTS_CATALOG, ...resorts]) {
      for (const st of r.stations) {
        coords.set(st.stationId.toUpperCase(), { latitude: st.latitude, longitude: st.longitude });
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
      for (const p of subset) bounds.extend([p.longitude, p.latitude]);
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
      for (const m of resortMarkersRef.current) m.remove();
      resortMarkersRef.current = [];
      for (const m of snotelMarkersRef.current) m.remove();
      snotelMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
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
    applyMapVisualState(map, { is3d, basemap, showSnowLine, showAspect, showSlopeAngle, showSkiRuns, theme });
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
  const activeRadarIdx =
    radarFrames.length > 0
      ? Math.min(radarFrameIdx ?? Math.max(0, radarFrames.findIndex((f) => f.isNowcast) - 1), radarFrames.length - 1)
      : 0;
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
    if (map.getLayer("radar-layer")) map.removeLayer("radar-layer");
    if (map.getSource("radar-source")) map.removeSource("radar-source");
    if (!showRadar || !activeRadarFrame?.tileUrl) return;
    map.addSource("radar-source", { type: "raster", tiles: [activeRadarFrame.tileUrl], tileSize: 256, maxzoom: 7, attribution: "&copy; RainViewer" });
    map.addLayer(
      { id: "radar-layer", type: "raster", source: "radar-source", paint: { "raster-opacity": 0.56, "raster-fade-duration": 180 } },
      map.getLayer("snow-halos-fill") ? "snow-halos-fill" : undefined,
    );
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

    const created: Marker[] = [];
    const pinCleanups: Array<() => void> = [];
    for (const obs of observations) {
      const coords = stationCoordsById.get(obs.stationId.toUpperCase());
      if (!coords) continue;
      const elevationFt = Math.round(mToFt(obs.elevationM));
      const elevationM = Math.round(obs.elevationM);
      const snowDepth = formatSnow(obs.snowDepthCm, unit);
      const sweDisplay = formatReading(
        obs,
        "sweMm",
        (sweMm) => `${formatSwe(sweMm, unit)}${unit === "imperial" ? ` (${Math.round(sweMm)} mm)` : ""}`,
      );

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cirque-snotel-pin-wrapper";
      btn.setAttribute("aria-label", `${obs.stationName} SNOTEL — ${snowDepth}`);
      btn.title = `${obs.stationName} (${snowDepth})`;
      const dot = document.createElement("span");
      dot.className = "cirque-snotel-pin";
      btn.append(dot);

      const popup = new Popup({ closeButton: true, closeOnClick: true, offset: 12, maxWidth: "240px" });
      const describeStation = () =>
        `<div class="cirque-map-popup">
          <p class="cirque-map-popup-title">${escapeHtml(obs.stationName)}</p>
          <p class="cirque-map-popup-meta tabular-nums">${elevationFt.toLocaleString("en-US")} ft / ${elevationM.toLocaleString("en-US")} m</p>
          <div class="cirque-map-popup-stats tabular-nums">
            <span>Snow Depth: <strong>${escapeHtml(snowDepth)}</strong></span>
            <span>SWE: <strong>${escapeHtml(sweDisplay)}</strong></span>
          </div>
          <p class="cirque-map-popup-meta tabular-nums">Read ${escapeHtml(formatTimeWithAge(obs.observedAt, stationTimezone, Date.now()))}</p>
        </div>`;
      const handlePinClick = (event: MouseEvent) => {
        event.stopPropagation();
        // Written when opened, so the reading's age is right
        popup.setLngLat([coords.longitude, coords.latitude]).setHTML(describeStation()).addTo(map);
      };
      btn.addEventListener("click", handlePinClick);
      pinCleanups.push(() => btn.removeEventListener("click", handlePinClick));

      const marker = new Marker({ element: btn, anchor: "center" }).setLngLat([coords.longitude, coords.latitude]).addTo(map);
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
      for (const cleanup of pinCleanups) cleanup();
      for (const m of created) m.remove();
      if (snotelMarkersRef.current === created) snotelMarkersRef.current = [];
    };
  }, [observations, showSnotel, stationCoordsById, stationTimezone, unit]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const m of resortMarkersRef.current) m.remove();
    resortMarkersRef.current = [];

    const haloFeatures: Array<{
      type: "Feature";
      properties: { fillColor: string; borderColor: string; fillOpacity: number; lineWidth: number };
      geometry: { type: "Polygon"; coordinates: [number, number][][] };
    }> = [];
    const createdMarkers: Marker[] = [];
    let hasSelectedMarkerInPins = false;

    const pushHalo = (lon: number, lat: number, snowCm: number | null, score: number | null, isCustom: boolean) => {
      if (!showSnowHalos || snowCm === null || snowCm < 1) return;
      const colors = score !== null ? getPowderScoreColors(score) : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };
      haloFeatures.push({
        type: "Feature",
        properties: { fillColor: colors.bg, borderColor: colors.border, fillOpacity: isCustom ? 0.1 : 0.06, lineWidth: isCustom ? 1.25 : 0.9 },
        geometry: { type: "Polygon", coordinates: [createGeoCircleRing(lon, lat, Math.min(8500, Math.max(2200, snowCm * 180)))] },
      });
    };

    for (const pin of pins) {
      const { item, latitude, longitude } = pin;
      const isSelected = !activePointLocation && item.slug === selectedSlug;
      if (isSelected) hasSelectedMarkerInPins = true;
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

    for (const resort of unavailableResorts) {
      const isSelected = !activePointLocation && resort.slug === selectedSlug;
      if (isSelected) hasSelectedMarkerInPins = true;
      createdMarkers.push(
        createSnowPinMarker({
          map,
          name: resort.name,
          latitude: resort.latitude,
          longitude: resort.longitude,
          snowCm: null,
          powderScore: null,
          hasNoForecast: true,
          snowWindow,
          unit,
          isSelected,
          onClick: () => onSelectResortRef.current(resort.slug),
        }),
      );
    }

    if (selectedTarget && (selectedTarget.isCustomPoint || !hasSelectedMarkerInPins)) {
      const midBand = activeForecast?.bands.mid ?? null;
      const snowCm = midBand ? getSnowCmForWindow(midBand, snowWindow) : null;
      const powderScore = midBand ? midBand.powderScore : null;
      pushHalo(selectedTarget.longitude, selectedTarget.latitude, snowCm, powderScore, selectedTarget.isCustomPoint);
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
          onClick: selectedTarget.isCustomPoint ? undefined : () => onSelectResortRef.current(selectedSlug),
        }),
      );
    }

    resortMarkersRef.current = createdMarkers;
    const haloSource = map.getSource("snow-halos") as GeoJSONSource | undefined;
    if (haloSource && typeof haloSource.setData === "function") {
      haloSource.setData({ type: "FeatureCollection", features: haloFeatures });
    }
    if (!hasFittedInitialRef.current && pins.length > 0) {
      hasFittedInitialRef.current = true;
      fitToPreset(regionPreset);
    }
    return () => {
      for (const m of createdMarkers) m.remove();
      if (resortMarkersRef.current === createdMarkers) resortMarkersRef.current = [];
    };
  }, [activeForecast, activePointLocation, fitToPreset, mapReady, pins, regionPreset, selectedSlug, selectedTarget, showSnowHalos, snowWindow, unavailableResorts, unit]);

  const handleSelectPreset = (preset: RegionPreset) => {
    setRegionPreset(preset);
    fitToPreset(preset);
  };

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
  const radarTimeLabel = useMemo(() => formatRadarTimeLabel(activeRadarFrame), [activeRadarFrame]);
  const radarFrameSummary = useMemo(
    () => summarizeRadarFrame(radarFrames, activeRadarIdx),
    [activeRadarIdx, radarFrames],
  );
  const filteredFallbackPins = useMemo(
    () => sortFallbackPinsByStorm(pins, regionPreset, snowWindow),
    [pins, regionPreset, snowWindow],
  );
  const stormLeaders = useMemo(
    () => rankMapStormLeaders(pins, regionPreset, snowWindow, 5),
    [pins, regionPreset, snowWindow],
  );
  const activeOverlayCount =
    Number(showSnowLine) +
    Number(showSlopeAngle) +
    Number(showAspect) +
    Number(showSkiRuns) +
    Number(showSnotel && observations.length > 0) +
    Number(showRadar && radarAvailable) +
    Number(showSnowHalos);
  const formattedSnowLine =
    forecastSnowLineM === null ? null : formatElevation(forecastSnowLineM, unit);
  const filteredUnavailableResorts = unavailableResorts.filter(
    (resort) => regionPreset === "all" || getContinentForResort(resort) === regionPreset,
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
    formattedSnowLine,
    handleSelectPreset,
    handleJumpToLeader,
    handleSelectRadarFrame,
    handleStepRadarFrame,
    handleResetNorth3d,
  };
}
