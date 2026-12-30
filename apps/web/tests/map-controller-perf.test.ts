import { describe, expect, test } from "bun:test";
import { RESORTS_CATALOG } from "@cirque/contracts";
import type { Map as MapLibreMap } from "maplibre-gl";
import { getFixtureCompare, getFixtureForecast } from "../src/lib/fixtures";
import {
  type MapVisualState,
  applyMapVisualState,
  syncMapRadarLayer,
} from "../src/lib/map-helpers";
import {
  buildResortPins,
  buildStationCoordsById,
  countActiveMapOverlays,
  extractForecastSnowLineM,
  resolveSelectedMapTarget,
} from "../src/lib/map-markers";

function createFakeMap(opts: { supportsSetTiles?: boolean } = {}) {
  const layers = new Set<string>([
    "basemap-winter-layer",
    "basemap-satellite-layer",
    "basemap-topo-layer",
    "snow-line-layer",
    "aspect-shading-layer",
    "slope-angle-layer",
    "ski-runs-layer",
    "terrain-hillshade",
    "snow-halos-fill",
  ]);
  const sources = new Map<string, { tiles: string[]; setTiles?: (t: string[]) => void }>();
  const layoutCalls: Array<[string, string, unknown]> = [];
  const paintCalls: Array<[string, string, unknown]> = [];
  const terrainCalls: unknown[] = [];
  const skyCalls: unknown[] = [];
  const removeLayerCalls: string[] = [];
  const removeSourceCalls: string[] = [];
  const setTilesCalls: string[][] = [];

  const map = {
    getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, spec: { tiles?: string[] }) => {
      const entry: { tiles: string[]; setTiles?: (t: string[]) => void } = {
        tiles: spec.tiles ?? [],
      };
      if (opts.supportsSetTiles !== false) {
        entry.setTiles = (nextTiles: string[]) => {
          entry.tiles = nextTiles;
          setTilesCalls.push(nextTiles);
        };
      }
      sources.set(id, entry);
    },
    addLayer: (spec: { id: string }) => {
      layers.add(spec.id);
    },
    removeLayer: (id: string) => {
      layers.delete(id);
      removeLayerCalls.push(id);
    },
    removeSource: (id: string) => {
      sources.delete(id);
      removeSourceCalls.push(id);
    },
    setLayoutProperty: (id: string, prop: string, val: unknown) => {
      layoutCalls.push([id, prop, val]);
    },
    setPaintProperty: (id: string, prop: string, val: unknown) => {
      paintCalls.push([id, prop, val]);
    },
    setTerrain: (val: unknown) => {
      terrainCalls.push(val);
    },
    setSky: (val: unknown) => {
      skyCalls.push(val);
    },
  };

  return {
    map: map as unknown as MapLibreMap,
    layoutCalls,
    paintCalls,
    terrainCalls,
    skyCalls,
    removeLayerCalls,
    removeSourceCalls,
    setTilesCalls,
    resetCounters: () => {
      layoutCalls.length = 0;
      paintCalls.length = 0;
      terrainCalls.length = 0;
      skyCalls.length = 0;
      removeLayerCalls.length = 0;
      removeSourceCalls.length = 0;
      setTilesCalls.length = 0;
    },
  };
}

describe("Wave 37 map controller, radar reuse, and incremental visual-state diffing", () => {
  test("applyMapVisualState diffs against previous state and only mutates changed properties", () => {
    const fake = createFakeMap();
    const initial: MapVisualState = {
      is3d: true,
      basemap: "winter",
      showSnowLine: false,
      showAspect: false,
      showSlopeAngle: false,
      showSkiRuns: false,
      theme: "dark",
    };

    applyMapVisualState(fake.map, initial, null);
    expect(fake.layoutCalls).toHaveLength(7);
    expect(fake.paintCalls).toHaveLength(5);
    expect(fake.terrainCalls).toHaveLength(1);
    expect(fake.skyCalls).toHaveLength(1);

    // Toggling a single overlay (showSkiRuns) should issue ONLY 1 setLayoutProperty call
    fake.resetCounters();
    const withRuns: MapVisualState = { ...initial, showSkiRuns: true };
    applyMapVisualState(fake.map, withRuns, initial);
    expect(fake.layoutCalls).toEqual([["ski-runs-layer", "visibility", "visible"]]);
    expect(fake.paintCalls).toHaveLength(0);
    expect(fake.terrainCalls).toHaveLength(0);
    expect(fake.skyCalls).toHaveLength(0);

    // Switching theme should update hillshade + sky, without touching layer visibility or terrain
    fake.resetCounters();
    const lightTheme: MapVisualState = { ...withRuns, theme: "light" };
    applyMapVisualState(fake.map, lightTheme, withRuns);
    expect(fake.layoutCalls).toHaveLength(0);
    expect(fake.paintCalls).toHaveLength(5);
    expect(fake.terrainCalls).toHaveLength(0);
    expect(fake.skyCalls).toHaveLength(1);
  });

  test("syncMapRadarLayer reuses source via setTiles and visibility toggles without layer teardown", () => {
    const fake = createFakeMap({ supportsSetTiles: true });

    let loaded = syncMapRadarLayer(fake.map, {
      showRadar: true,
      tileUrl: "https://tiles.example/frame-0/{z}/{x}/{y}.png",
      loadedTileUrl: null,
    });
    expect(loaded).toBe("https://tiles.example/frame-0/{z}/{x}/{y}.png");
    expect(fake.removeLayerCalls).toHaveLength(0);
    expect(fake.removeSourceCalls).toHaveLength(0);

    // Advancing radar frame uses in-place setTiles with ZERO removeLayer/removeSource calls
    fake.resetCounters();
    loaded = syncMapRadarLayer(fake.map, {
      showRadar: true,
      tileUrl: "https://tiles.example/frame-1/{z}/{x}/{y}.png",
      loadedTileUrl: loaded,
    });
    expect(loaded).toBe("https://tiles.example/frame-1/{z}/{x}/{y}.png");
    expect(fake.setTilesCalls).toEqual([["https://tiles.example/frame-1/{z}/{x}/{y}.png"]]);
    expect(fake.removeLayerCalls).toHaveLength(0);
    expect(fake.removeSourceCalls).toHaveLength(0);

    // Hiding radar flips visibility to none without removing source/layer
    fake.resetCounters();
    loaded = syncMapRadarLayer(fake.map, {
      showRadar: false,
      tileUrl: "https://tiles.example/frame-1/{z}/{x}/{y}.png",
      loadedTileUrl: loaded,
    });
    expect(loaded).toBe("https://tiles.example/frame-1/{z}/{x}/{y}.png");
    expect(fake.layoutCalls).toEqual([["radar-layer", "visibility", "none"]]);
    expect(fake.removeLayerCalls).toHaveLength(0);

    // Re-enabling on the same frame skips redundant setTiles and flips visibility back to visible
    fake.resetCounters();
    loaded = syncMapRadarLayer(fake.map, {
      showRadar: true,
      tileUrl: "https://tiles.example/frame-1/{z}/{x}/{y}.png",
      loadedTileUrl: loaded,
    });
    expect(loaded).toBe("https://tiles.example/frame-1/{z}/{x}/{y}.png");
    expect(fake.setTilesCalls).toHaveLength(0);
    expect(fake.layoutCalls).toEqual([["radar-layer", "visibility", "visible"]]);

    // Fallback when setTiles is unavailable still cleanly swaps source/layer
    const legacy = createFakeMap({ supportsSetTiles: false });
    let legacyLoaded = syncMapRadarLayer(legacy.map, {
      showRadar: true,
      tileUrl: "https://tiles.example/a.png",
      loadedTileUrl: null,
    });
    legacyLoaded = syncMapRadarLayer(legacy.map, {
      showRadar: true,
      tileUrl: "https://tiles.example/b.png",
      loadedTileUrl: legacyLoaded,
    });
    expect(legacyLoaded).toBe("https://tiles.example/b.png");
    expect(legacy.removeLayerCalls).toEqual(["radar-layer"]);
    expect(legacy.removeSourceCalls).toEqual(["radar-source"]);
  });

  test("map-markers pure helpers reuse static catalog indices and resolve targets accurately", () => {
    const compare = getFixtureCompare();
    const pins = buildResortPins(compare, RESORTS_CATALOG);
    expect(pins.length).toBeGreaterThan(0);

    const coordsA = buildStationCoordsById(RESORTS_CATALOG);
    const coordsB = buildStationCoordsById(RESORTS_CATALOG);
    expect(coordsA).toBe(coordsB);

    const altaTarget = resolveSelectedMapTarget(null, RESORTS_CATALOG, "alta");
    expect(altaTarget).toMatchObject({
      name: "Alta Ski Area",
      preset: "north-america",
      isCustomPoint: false,
    });

    const customTarget = resolveSelectedMapTarget(
      { name: "Mt. Superior", latitude: 40.59, longitude: -111.67 },
      RESORTS_CATALOG,
      "alta",
    );
    expect(customTarget).toEqual({
      name: "Mt. Superior",
      latitude: 40.59,
      longitude: -111.67,
      preset: "all",
      isCustomPoint: true,
    });

    const forecast = getFixtureForecast("alta");
    expect(extractForecastSnowLineM(forecast)).toBeTypeOf("number");
    expect(extractForecastSnowLineM(null)).toBeNull();

    expect(
      countActiveMapOverlays({
        showSnowLine: true,
        showSlopeAngle: false,
        showAspect: true,
        showSkiRuns: false,
        showSnotel: true,
        observationsCount: 2,
        showRadar: true,
        radarAvailable: false,
        showSnowHalos: true,
      }),
    ).toBe(4);
  });
});
