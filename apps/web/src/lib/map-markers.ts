import { formatReading, formatTimeWithAge } from "@/lib/data-source";
import {
  type RegionPreset,
  type ResortPinDatum,
  type SnowPinMarker,
  type SnowWindow,
  createSnowPinMarker,
  escapeHtml,
  getPowderScoreColors,
  getSnowCmForWindow,
} from "@/lib/map-helpers";
import { type PinState, diffPinStates, pinFingerprint } from "@/lib/map-pin-state";
import { createGeoCircleRing } from "@/lib/map-terrain";
import { getContinentForResort } from "@/lib/regions";
import { type UnitSystem, formatSnow, formatSwe, mToFt } from "@/lib/units";
import {
  type CompareResortItem,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
  type SnotelObservation,
} from "@cirque/contracts";
import { type GeoJSONSource, type Map as MapLibreMap, Marker, Popup } from "maplibre-gl";

/** A resort pin currently on the map, together with the content fingerprint it was last rendered with. */
export interface ResortPinEntry {
  marker: Marker;
  update: SnowPinMarker["update"];
  fingerprint: string;
}

export interface SelectedMapTarget {
  name: string;
  latitude: number;
  longitude: number;
  preset: RegionPreset;
  isCustomPoint: boolean;
}

interface LatLngCoord {
  latitude: number;
  longitude: number;
}

// Precomputed once at module load for the static curated catalog so map mounts avoid re-indexing.
const CATALOG_COORDS_BY_SLUG = new Map<string, LatLngCoord>();
const CATALOG_RESORTS_BY_SLUG = new Map<string, Resort>();
const CATALOG_STATION_COORDS_BY_ID = new Map<string, LatLngCoord>();

for (let i = 0; i < RESORTS_CATALOG.length; i++) {
  const resort = RESORTS_CATALOG[i]!;
  CATALOG_RESORTS_BY_SLUG.set(resort.slug, resort);
  CATALOG_COORDS_BY_SLUG.set(resort.slug, {
    latitude: resort.latitude,
    longitude: resort.longitude,
  });
  for (let s = 0; s < resort.stations.length; s++) {
    const st = resort.stations[s]!;
    CATALOG_STATION_COORDS_BY_ID.set(st.stationId.toUpperCase(), {
      latitude: st.latitude,
      longitude: st.longitude,
    });
  }
}

export function resolveSelectedMapTarget(
  activePointLocation: { name: string; latitude: number; longitude: number } | null,
  resorts: readonly Resort[],
  selectedSlug: string,
): SelectedMapTarget | null {
  if (activePointLocation) {
    return {
      name: activePointLocation.name,
      latitude: activePointLocation.latitude,
      longitude: activePointLocation.longitude,
      preset: "all",
      isCustomPoint: true,
    };
  }
  const resort =
    resorts.find((r) => r.slug === selectedSlug) ?? CATALOG_RESORTS_BY_SLUG.get(selectedSlug);
  if (!resort) return null;
  return {
    name: resort.name,
    latitude: resort.latitude,
    longitude: resort.longitude,
    preset: getContinentForResort(resort),
    isCustomPoint: false,
  };
}

export function extractForecastSnowLineM(activeForecast: ForecastResponse | null): number | null {
  const mid = activeForecast?.bands.mid;
  const candidate =
    mid?.hourly[0]?.snowLineM ??
    mid?.hourly[0]?.freezingLevelM ??
    mid?.daily[0]?.snowLineMinM;
  return typeof candidate === "number" && Number.isFinite(candidate) ? Math.round(candidate) : null;
}

export function buildResortPins(
  compareItems: readonly CompareResortItem[],
  resorts: readonly Resort[],
): ResortPinDatum[] {
  const coordsBySlug =
    resorts === RESORTS_CATALOG
      ? CATALOG_COORDS_BY_SLUG
      : (() => {
          const merged = new Map<string, LatLngCoord>(CATALOG_COORDS_BY_SLUG);
          for (let i = 0; i < resorts.length; i++) {
            const r = resorts[i]!;
            merged.set(r.slug, { latitude: r.latitude, longitude: r.longitude });
          }
          return merged;
        })();

  const result: ResortPinDatum[] = [];
  for (let i = 0; i < compareItems.length; i++) {
    const item = compareItems[i]!;
    const coords = coordsBySlug.get(item.slug);
    if (coords) {
      result.push({ item, latitude: coords.latitude, longitude: coords.longitude });
    }
  }
  return result;
}

export function buildStationCoordsById(resorts: readonly Resort[]): ReadonlyMap<string, LatLngCoord> {
  if (resorts === RESORTS_CATALOG) {
    return CATALOG_STATION_COORDS_BY_ID;
  }
  const coords = new Map<string, LatLngCoord>(CATALOG_STATION_COORDS_BY_ID);
  for (let i = 0; i < resorts.length; i++) {
    const stations = resorts[i]!.stations;
    for (let s = 0; s < stations.length; s++) {
      const st = stations[s]!;
      coords.set(st.stationId.toUpperCase(), { latitude: st.latitude, longitude: st.longitude });
    }
  }
  return coords;
}

export function countActiveMapOverlays(state: {
  showSnowLine: boolean;
  showSlopeAngle: boolean;
  showAspect: boolean;
  showSkiRuns: boolean;
  showSnotel: boolean;
  observationsCount: number;
  showRadar: boolean;
  radarAvailable: boolean;
  showSnowHalos: boolean;
}): number {
  return (
    Number(state.showSnowLine) +
    Number(state.showSlopeAngle) +
    Number(state.showAspect) +
    Number(state.showSkiRuns) +
    Number(state.showSnotel && state.observationsCount > 0) +
    Number(state.showRadar && state.radarAvailable) +
    Number(state.showSnowHalos)
  );
}

/** Creates SNOTEL observation markers and popups on the map, returning markers + cleanup. */
export function createSnotelMapMarkers(params: {
  map: MapLibreMap;
  observations: readonly SnotelObservation[];
  stationCoordsById: ReadonlyMap<string, LatLngCoord>;
  stationTimezone: string;
  unit: UnitSystem;
}): { markers: Marker[]; cleanup: () => void } {
  const { map, observations, stationCoordsById, stationTimezone, unit } = params;
  const created: Marker[] = [];
  const pinCleanups: Array<() => void> = [];

  for (let i = 0; i < observations.length; i++) {
    const obs = observations[i]!;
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

    const marker = new Marker({ element: btn, anchor: "center" })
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

  return {
    markers: created,
    cleanup: () => {
      for (let i = 0; i < pinCleanups.length; i++) pinCleanups[i]!();
      for (let i = 0; i < created.length; i++) created[i]!.remove();
    },
  };
}

/**
 * Reconciles resort markers in-place using `diffPinStates` and refreshes the `snow-halos`
 * GeoJSON source. Returns whether any snow halo features are currently displayed.
 */
export function reconcileResortPinsAndHalos(params: {
  map: MapLibreMap;
  registry: Map<string, ResortPinEntry>;
  pins: readonly ResortPinDatum[];
  unavailableResorts: readonly Resort[];
  selectedSlug: string;
  activePointLocation: { name: string; latitude: number; longitude: number } | null;
  selectedTarget: SelectedMapTarget | null;
  activeForecast: ForecastResponse | null;
  snowWindow: SnowWindow;
  unit: UnitSystem;
  showSnowHalos: boolean;
  hadHalosPreviously: boolean;
  onSelectResort: (slug: string) => void;
}): boolean {
  const {
    map,
    registry,
    pins,
    unavailableResorts,
    selectedSlug,
    activePointLocation,
    selectedTarget,
    activeForecast,
    snowWindow,
    unit,
    showSnowHalos,
    hadHalosPreviously,
    onSelectResort,
  } = params;

  const haloFeatures: Array<{
    type: "Feature";
    properties: { fillColor: string; borderColor: string; fillOpacity: number; lineWidth: number };
    geometry: { type: "Polygon"; coordinates: [number, number][][] };
  }> = [];
  let hasSelectedMarkerInPins = false;

  const pushHalo = (
    lon: number,
    lat: number,
    snowCm: number | null,
    score: number | null,
    isCustom: boolean,
  ) => {
    if (!showSnowHalos || snowCm === null || snowCm < 1) return;
    const colors =
      score !== null ? getPowderScoreColors(score) : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };
    haloFeatures.push({
      type: "Feature",
      properties: {
        fillColor: colors.bg,
        borderColor: colors.border,
        fillOpacity: isCustom ? 0.1 : 0.06,
        lineWidth: isCustom ? 1.25 : 0.9,
      },
      geometry: {
        type: "Polygon",
        coordinates: [createGeoCircleRing(lon, lat, Math.min(8500, Math.max(2200, snowCm * 180)))],
      },
    });
  };

  const desired: PinState[] = [];
  const handlers = new Map<string, () => void>();

  for (let i = 0; i < pins.length; i++) {
    const { item, latitude, longitude } = pins[i]!;
    const isSelected = !activePointLocation && item.slug === selectedSlug;
    if (isSelected) hasSelectedMarkerInPins = true;
    const snowCm = getSnowCmForWindow(item, snowWindow);
    pushHalo(longitude, latitude, snowCm, item.powderScore, false);
    const key = `resort:${item.slug}`;
    desired.push({
      key,
      name: item.name,
      latitude,
      longitude,
      snowCm,
      powderScore: item.powderScore,
      hasNoForecast: false,
      snowWindow,
      unit,
      isSelected,
      isCustomPoint: false,
    });
    handlers.set(key, () => onSelectResort(item.slug));
  }

  for (let i = 0; i < unavailableResorts.length; i++) {
    const resort = unavailableResorts[i]!;
    const isSelected = !activePointLocation && resort.slug === selectedSlug;
    if (isSelected) hasSelectedMarkerInPins = true;
    const key = `missing:${resort.slug}`;
    desired.push({
      key,
      name: resort.name,
      latitude: resort.latitude,
      longitude: resort.longitude,
      snowCm: null,
      powderScore: null,
      hasNoForecast: true,
      snowWindow,
      unit,
      isSelected,
      isCustomPoint: false,
    });
    handlers.set(key, () => onSelectResort(resort.slug));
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
    const key = selectedTarget.isCustomPoint ? "target:custom" : `target:${selectedSlug}`;
    desired.push({
      key,
      name: selectedTarget.name,
      latitude: selectedTarget.latitude,
      longitude: selectedTarget.longitude,
      snowCm,
      powderScore,
      hasNoForecast: false,
      snowWindow,
      unit,
      isSelected: true,
      isCustomPoint: selectedTarget.isCustomPoint,
    });
    if (!selectedTarget.isCustomPoint) {
      handlers.set(key, () => onSelectResort(selectedSlug));
    }
  }

  const previous = new Map<string, string>();
  for (const [key, entry] of registry) previous.set(key, entry.fingerprint);
  const diff = diffPinStates(previous, desired);

  for (let i = 0; i < diff.removed.length; i++) {
    const key = diff.removed[i]!;
    const entry = registry.get(key);
    if (!entry) continue;
    entry.marker.remove();
    registry.delete(key);
  }

  for (let i = 0; i < diff.added.length; i++) {
    const state = diff.added[i]!;
    const created = createSnowPinMarker({
      map,
      name: state.name,
      latitude: state.latitude,
      longitude: state.longitude,
      snowCm: state.snowCm,
      powderScore: state.powderScore,
      hasNoForecast: state.hasNoForecast,
      snowWindow: state.snowWindow,
      unit: state.unit,
      isSelected: state.isSelected,
      isCustomPoint: state.isCustomPoint,
      onClick: handlers.get(state.key),
    });
    registry.set(state.key, {
      marker: created.marker,
      update: created.update,
      fingerprint: pinFingerprint(state),
    });
  }

  for (let i = 0; i < diff.updated.length; i++) {
    const state = diff.updated[i]!;
    const entry = registry.get(state.key);
    if (!entry) continue;
    entry.update({
      name: state.name,
      latitude: state.latitude,
      longitude: state.longitude,
      snowCm: state.snowCm,
      powderScore: state.powderScore,
      hasNoForecast: state.hasNoForecast,
      snowWindow: state.snowWindow,
      unit: state.unit,
      isSelected: state.isSelected,
      isCustomPoint: state.isCustomPoint,
    });
    entry.fingerprint = pinFingerprint(state);
  }

  const hasHalosNow = haloFeatures.length > 0;
  if (hasHalosNow || hadHalosPreviously) {
    const haloSource = map.getSource("snow-halos") as GeoJSONSource | undefined;
    if (haloSource && typeof haloSource.setData === "function") {
      haloSource.setData({ type: "FeatureCollection", features: haloFeatures });
    }
  }
  return hasHalosNow;
}
