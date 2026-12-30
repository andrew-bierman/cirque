import { describe, expect, it } from "bun:test";
import {
  CLEAR_ALL_OVERLAYS,
  MAP_LAYER_PRESETS,
  type MapOverlayAvailability,
  formatUnitPreview,
  getActiveMapPreset,
  resolveMapPresetState,
} from "../src/lib/map-presets";

const ALL_AVAILABLE: MapOverlayAvailability = {
  hasSnowLine: true,
  hasSnotel: true,
  radarAvailable: true,
};

describe("map layer presets", () => {
  it("resolves Storm, Backcountry, and Resort presets with full availability", () => {
    expect(resolveMapPresetState("storm", ALL_AVAILABLE)).toEqual({
      showSnowLine: false,
      showSlopeAngle: false,
      showAspect: false,
      showSkiRuns: false,
      showSnotel: true,
      showRadar: true,
      showSnowHalos: true,
    });

    expect(resolveMapPresetState("backcountry", ALL_AVAILABLE)).toEqual({
      showSnowLine: true,
      showSlopeAngle: true,
      showAspect: true,
      showSkiRuns: false,
      showSnotel: true,
      showRadar: false,
      showSnowHalos: false,
    });

    expect(resolveMapPresetState("resort", ALL_AVAILABLE)).toEqual({
      showSnowLine: true,
      showSlopeAngle: false,
      showAspect: false,
      showSkiRuns: true,
      showSnotel: true,
      showRadar: false,
      showSnowHalos: false,
    });
  });

  it("gates unavailable feeds (snow line, SNOTEL, radar) when resolving presets", () => {
    const partial: MapOverlayAvailability = {
      hasSnowLine: false,
      hasSnotel: false,
      radarAvailable: false,
    };

    expect(resolveMapPresetState("storm", partial)).toEqual({
      showSnowLine: false,
      showSlopeAngle: false,
      showAspect: false,
      showSkiRuns: false,
      showSnotel: false,
      showRadar: false,
      showSnowHalos: true,
    });

    expect(resolveMapPresetState("backcountry", partial)).toEqual({
      showSnowLine: false,
      showSlopeAngle: true,
      showAspect: true,
      showSkiRuns: false,
      showSnotel: false,
      showRadar: false,
      showSnowHalos: false,
    });
  });

  it("detects active preset across full and partial feed availability and returns null when customized", () => {
    for (const preset of MAP_LAYER_PRESETS) {
      const resolved = resolveMapPresetState(preset.id, ALL_AVAILABLE);
      expect(getActiveMapPreset(resolved, ALL_AVAILABLE)).toBe(preset.id);
    }

    // Even if user leaves unavailable feeds toggled true in state, effective match holds.
    const partial: MapOverlayAvailability = {
      hasSnowLine: false,
      hasSnotel: false,
      radarAvailable: true,
    };
    expect(
      getActiveMapPreset(
        {
          showSnowLine: true,
          showSlopeAngle: true,
          showAspect: true,
          showSkiRuns: false,
          showSnotel: true,
          showRadar: false,
          showSnowHalos: false,
        },
        partial,
      ),
    ).toBe("backcountry");

    // Default cleared overlays match no preset.
    expect(getActiveMapPreset(CLEAR_ALL_OVERLAYS, ALL_AVAILABLE)).toBeNull();

    // Custom combination (e.g., Backcountry + Radar) returns null.
    expect(
      getActiveMapPreset(
        { ...resolveMapPresetState("backcountry", ALL_AVAILABLE), showRadar: true },
        ALL_AVAILABLE,
      ),
    ).toBeNull();
  });

  it("exposes clear-all overlay state with all toggles disabled", () => {
    expect(Object.values(CLEAR_ALL_OVERLAYS).every((flag) => flag === false)).toBe(true);
  });
});

describe("formatUnitPreview", () => {
  it("formats canonical imperial and metric preview readouts", () => {
    expect(formatUnitPreview("imperial")).toBe('12" · 28°F · 10,000 ft · 25 mph');
    expect(formatUnitPreview("metric")).toBe("30 cm · -2°C · 3,048 m · 40 kph");
  });
});
