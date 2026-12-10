import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import {
  type CompareResortItem,
  type ForecastResponse,
  RESORTS_CATALOG,
  type Resort,
} from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { CloudRain, LocateFixed, Pause, Play, Radio } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface MapPointLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export interface MapViewProps {
  resorts: Resort[];
  compareItems: CompareResortItem[];
  isLoading: boolean;
  unit: UnitSystem;
  theme: ThemeMode;
  selectedSlug: string;
  activePointLocation?: MapPointLocation | null;
  activeForecast?: ForecastResponse | null;
  onSelectResort: (slug: string) => void;
}

type SnowWindow = "24h" | "48h" | "7d";
type RegionPreset =
  | "all"
  | "wasatch"
  | "north-america"
  | "europe"
  | "japan"
  | "southern-hemisphere";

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

const TOPO_ATTRIBUTION = "&copy; OpenStreetMap contributors, &copy; OpenTopoMap (CC-BY-SA)";
const TOPO_URL = "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png";
const OSM_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const RAINVIEWER_URL = "https://api.rainviewer.com/public/weather-maps.json";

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
    return { bg: "#d97706", border: "#fbbf24", label: "Good (6.5+)" };
  }
  return { bg: "#475569", border: "#94a3b8", label: "Moderate (<6.5)" };
}

function getRegionPresetForResort(
  resort: Pick<Resort, "region" | "country" | "latitude">,
): RegionPreset {
  if (resort.region === "Utah Wasatch") return "wasatch";
  if (resort.country === "US" || resort.country === "CA") return "north-america";
  if (["FR", "AT", "CH", "IT", "SE"].includes(resort.country)) return "europe";
  if (resort.country === "JP") return "japan";
  if (["CL", "NZ", "AU"].includes(resort.country) || resort.latitude < 0) {
    return "southern-hemisphere";
  }
  return "all";
}

function matchesPreset(resort: ResortPinDatum, preset: RegionPreset): boolean {
  if (preset === "all") return true;
  if (preset === "wasatch") return resort.item.region === "Utah Wasatch";
  if (preset === "north-america") {
    return resort.item.country === "US" || resort.item.country === "CA";
  }
  if (preset === "europe") {
    return ["FR", "AT", "CH", "IT", "SE"].includes(resort.item.country);
  }
  if (preset === "japan") {
    return resort.item.country === "JP";
  }
  return ["CL", "NZ", "AU"].includes(resort.item.country) || resort.latitude < 0;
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

interface PinRenderOptions {
  markersLayer: L.LayerGroup;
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

function addSnowPinMarker({
  markersLayer,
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
}: PinRenderOptions): void {
  const snowLabel = snowCm !== null ? formatSnow(snowCm, unit) : null;
  const colors =
    powderScore !== null
      ? getPowderScoreColors(powderScore)
      : { bg: "#0284c7", border: "#38bdf8", label: "Selected" };

  if (snowCm !== null && snowCm >= 1) {
    const radiusMeters = Math.min(28000, Math.max(4500, snowCm * 480));
    L.circle([latitude, longitude], {
      radius: radiusMeters,
      color: colors.border,
      weight: isCustomPoint ? 1.5 : 1,
      opacity: isCustomPoint ? 0.65 : 0.55,
      fillColor: colors.bg,
      fillOpacity: isCustomPoint ? 0.22 : 0.18,
      interactive: false,
    }).addTo(markersLayer);
  }

  const badgeText = snowLabel ?? (isCustomPoint ? "Peak" : "Selected");
  const markerPrefix = isCustomPoint ? "◆ " : "";
  const selectedRingStyle = isSelected
    ? `box-shadow: 0 0 0 2px ${colors.bg}, 0 6px 18px rgba(2, 132, 199, 0.48);`
    : "";
  const iconHtml = `
    <div class="cirque-map-pin ${isSelected ? "cirque-map-pin-selected" : ""}" style="
      background: ${colors.bg};
      border: 2px solid ${isSelected ? "#ffffff" : colors.border};
      ${selectedRingStyle}
      color: #ffffff;
    ">
      <span class="cirque-map-pin-snow">${escapeHtml(badgeText)}</span>
      <span class="cirque-map-pin-name">${markerPrefix}${escapeHtml(name)}</span>
    </div>
  `;

  const icon = L.divIcon({
    className: "cirque-map-pin-wrapper",
    html: iconHtml,
    iconSize: [0, 0],
    iconAnchor: [0, 14],
  });

  const marker = L.marker([latitude, longitude], {
    icon,
    keyboard: true,
    zIndexOffset: isSelected ? 1000 : 0,
    title: snowLabel ? `${name} — ${snowLabel} (${snowWindow})` : name,
  });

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
    tooltipLines.push(`<span>${latitude.toFixed(3)}°, ${longitude.toFixed(3)}°</span>`);
  }

  marker.bindTooltip(
    `<div style="font-family: inherit; font-size: 12px; line-height: 1.4;">
      ${tooltipLines.join("<br/>")}
    </div>`,
    { direction: "top", offset: [0, -14], opacity: 0.96 },
  );

  if (onClick) {
    marker.on("click", onClick);
  }

  marker.addTo(markersLayer);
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

export function MapView({
  resorts,
  compareItems,
  isLoading,
  unit,
  theme,
  selectedSlug,
  activePointLocation = null,
  activeForecast = null,
  onSelectResort,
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
      preset: getRegionPresetForResort(resort),
      isCustomPoint: false,
    };
  }, [activePointLocation, resorts, selectedSlug]);

  const [snowWindow, setSnowWindow] = useState<SnowWindow>("48h");
  const [showRadar, setShowRadar] = useState(true);
  const [isPlayingRadar, setIsPlayingRadar] = useState(false);
  const [radarFrameIdx, setRadarFrameIdx] = useState<number | null>(null);
  const [regionPreset, setRegionPreset] = useState<RegionPreset>(
    () => selectedTarget?.preset ?? "wasatch",
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const basemapLayerRef = useRef<L.TileLayer | null>(null);
  const radarLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const hasFittedInitialRef = useRef(false);
  const hasPositionedTargetRef = useRef(false);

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

  const fitToPreset = useCallback(
    (preset: RegionPreset) => {
      const map = mapRef.current;
      if (!map || pins.length === 0) return;

      const targets = pins.filter((p) => matchesPreset(p, preset));
      const subset = targets.length > 0 ? targets : pins;

      if (subset.length === 1) {
        map.setView([subset[0].latitude, subset[0].longitude], 10, { animate: true });
        return;
      }

      const bounds = L.latLngBounds(
        subset.map((p) => [p.latitude, p.longitude] as [number, number]),
      );
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: preset === "wasatch" ? 11 : 6 });
    },
    [pins],
  );

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [40.6, -111.6],
      zoom: 9,
      zoomControl: true,
      worldCopyJump: true,
    });

    const markersLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    markersLayerRef.current = markersLayer;

    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 60);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            map.invalidateSize();
          })
        : null;
    resizeObserver?.observe(el);

    return () => {
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      basemapLayerRef.current = null;
      radarLayerRef.current = null;
      markersLayerRef.current = null;
      hasFittedInitialRef.current = false;
      hasPositionedTargetRef.current = false;
    };
  }, []);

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

    if (!hasPositionedTargetRef.current) {
      hasPositionedTargetRef.current = true;
      map.setView([targetLatitude, targetLongitude], 10, { animate: false });
      return;
    }

    map.flyTo([targetLatitude, targetLongitude], 10, { duration: 0.75 });
  }, [selectedSlug, targetLatitude, targetLongitude, targetName, targetPreset]);

  // Update free alpine basemap when theme changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (basemapLayerRef.current) {
      map.removeLayer(basemapLayerRef.current);
    }

    const layer =
      theme === "dark"
        ? L.tileLayer(OSM_URL, {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19,
            className: "cirque-basemap-dark",
          })
        : L.tileLayer(TOPO_URL, {
            attribution: TOPO_ATTRIBUTION,
            subdomains: "abc",
            maxZoom: 17,
          });
    layer.addTo(map);
    layer.bringToBack();
    basemapLayerRef.current = layer;
  }, [theme]);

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

  // Update RainViewer radar tile overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (radarLayerRef.current) {
      map.removeLayer(radarLayerRef.current);
      radarLayerRef.current = null;
    }

    if (!showRadar || !activeRadarFrame?.tileUrl) {
      return;
    }

    const radarLayer = L.tileLayer(activeRadarFrame.tileUrl, {
      opacity: 0.56,
      maxNativeZoom: 7,
      maxZoom: 19,
      attribution: "&copy; RainViewer",
    });
    radarLayer.addTo(map);
    radarLayerRef.current = radarLayer;
  }, [activeRadarFrame?.tileUrl, showRadar]);

  // Update resort markers and predictive snowfall-intensity halos
  useEffect(() => {
    const markersLayer = markersLayerRef.current;
    if (!markersLayer) return;

    markersLayer.clearLayers();

    let hasSelectedMarkerInPins = false;

    for (const pin of pins) {
      const { item, latitude, longitude } = pin;
      const isSelected = !activePointLocation && item.slug === selectedSlug;
      if (isSelected) {
        hasSelectedMarkerInPins = true;
      }

      addSnowPinMarker({
        markersLayer,
        name: item.name,
        latitude,
        longitude,
        snowCm: getSnowCmForWindow(item, snowWindow),
        powderScore: item.powderScore,
        snowWindow,
        unit,
        isSelected,
        onClick: () => onSelectResort(item.slug),
      });
    }

    if (selectedTarget && (selectedTarget.isCustomPoint || !hasSelectedMarkerInPins)) {
      const midBand = activeForecast?.bands.mid ?? null;
      addSnowPinMarker({
        markersLayer,
        name: selectedTarget.name,
        latitude: selectedTarget.latitude,
        longitude: selectedTarget.longitude,
        snowCm: midBand ? getSnowCmForWindow(midBand, snowWindow) : null,
        powderScore: midBand ? midBand.powderScore : null,
        snowWindow,
        unit,
        isSelected: true,
        isCustomPoint: selectedTarget.isCustomPoint,
        onClick: selectedTarget.isCustomPoint ? undefined : () => onSelectResort(selectedSlug),
      });
    }

    if (!hasFittedInitialRef.current && pins.length > 0) {
      hasFittedInitialRef.current = true;
      fitToPreset(regionPreset);
    }
  }, [
    activeForecast,
    activePointLocation,
    fitToPreset,
    onSelectResort,
    pins,
    regionPreset,
    selectedSlug,
    selectedTarget,
    snowWindow,
    unit,
  ]);

  const handleSelectPreset = (preset: RegionPreset) => {
    setRegionPreset(preset);
    fitToPreset(preset);
  };

  const radarAvailable = radarFrames.length > 0;
  const radarTimeLabel = useMemo(() => {
    const ts = activeRadarFrame?.frameTime;
    if (!ts) return null;
    try {
      const formatted = new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(ts * 1000));
      return activeRadarFrame.isNowcast ? `Forecast ${formatted}` : formatted;
    } catch {
      return null;
    }
  }, [activeRadarFrame]);

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Predictive Snow &amp; Radar Map
          </h1>
          <p className="text-xs text-ink-muted sm:text-sm">
            Forecasted snowfall halos, live + nowcast radar, and mountain pins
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

          {radarAvailable && showRadar && (
            <Button
              variant="outline"
              size="md"
              onClick={() => setIsPlayingRadar((prev) => !prev)}
              aria-label={isPlayingRadar ? "Pause radar loop" : "Play radar nowcast loop"}
            >
              {isPlayingRadar ? (
                <Pause className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              {isPlayingRadar ? "Pause" : "Play Loop"}
            </Button>
          )}

          <Button
            variant={showRadar && radarAvailable ? "primary" : "outline"}
            size="md"
            onClick={() => setShowRadar((prev) => !prev)}
            aria-pressed={showRadar}
            title={
              radarAvailable
                ? "Toggle RainViewer live precipitation radar overlay"
                : "RainViewer radar unavailable offline"
            }
          >
            <CloudRain className="h-4 w-4" aria-hidden="true" />
            Radar {showRadar ? "On" : "Off"}
          </Button>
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
                ["wasatch", "Utah Wasatch"],
                ["north-america", "North America"],
                ["europe", "Europe"],
                ["japan", "Japan"],
                ["southern-hemisphere", "South America & Oceania"],
                ["all", "Global"],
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

          <div className="flex items-center gap-2">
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
          </div>
        </div>

        <div className="relative h-[420px] w-full sm:h-[520px]">
          <div
            ref={containerRef}
            className="h-full w-full"
            aria-label="Interactive resort snow map"
          />
          {isLoading && pins.length === 0 && (
            <div className="pointer-events-none absolute top-3 left-1/2 z-[1000] -translate-x-1/2 rounded-full border border-border bg-surface/85 px-3.5 py-1.5 text-xs font-medium text-ink shadow-sm backdrop-blur-md">
              Loading resort snow pins…
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-4 py-3 text-xs text-ink-muted">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-medium text-ink-secondary">Powder Score:</span>
            {[9.2, 8.2, 7.0, 5.5].map((sample) => {
              const c = getPowderScoreColors(sample);
              return (
                <span key={c.label} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: c.bg }}
                    aria-hidden="true"
                  />
                  {c.label}
                </span>
              );
            })}
          </div>
          <span className={cn("tabular-nums")}>
            {pins.length} curated mountains • {snowWindow} consensus p50
          </span>
        </div>
      </Card>
    </section>
  );
}
