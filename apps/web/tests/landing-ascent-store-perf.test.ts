import { describe, expect, test } from "bun:test";
import type { CompareResortItem, ObservationsResponse } from "@cirque/contracts";
import { createStore } from "jotai";
import { selectTopStormLeaders } from "../src/lib/landing-utils";
import { pickPrimaryObservation } from "../src/lib/observation-utils";
import { getFixtureCompare } from "../src/lib/fixtures";
import {
  USER_STATE_STORAGE_KEY,
  createUserStateStorage,
  seasonAtom,
  selectedResortAtom,
  themeAtom,
  unitAtom,
  userStateAtom,
} from "../src/lib/store";
import {
  computeAscentVisualMetrics,
  getActiveStageKey,
  getElevationChapters,
  getNextAscentStageIndex,
} from "../src/lib/use-elevation-ascent";

describe("Wave 36 landing ascent, storm leaders, store no-ops, and observation selection", () => {
  test("getElevationChapters returns cached stable references per unit and stage helpers handle all keys", () => {
    expect(getElevationChapters("imperial")).toBe(getElevationChapters("imperial"));
    expect(getElevationChapters("metric")).toBe(getElevationChapters("metric"));
    expect(getElevationChapters("imperial")).not.toBe(getElevationChapters("metric"));

    expect(getActiveStageKey(0)).toBe("base");
    expect(getActiveStageKey(0.339)).toBe("base");
    expect(getActiveStageKey(0.34)).toBe("mid");
    expect(getActiveStageKey(0.719)).toBe("mid");
    expect(getActiveStageKey(0.72)).toBe("summit");
    expect(getActiveStageKey(1)).toBe("summit");

    expect(getNextAscentStageIndex(0, "ArrowRight", 3)).toBe(1);
    expect(getNextAscentStageIndex(2, "ArrowRight", 3)).toBe(0);
    expect(getNextAscentStageIndex(0, "ArrowLeft", 3)).toBe(2);
    expect(getNextAscentStageIndex(1, "Home", 3)).toBe(0);
    expect(getNextAscentStageIndex(0, "End", 3)).toBe(2);
    expect(getNextAscentStageIndex(1, "Enter", 3)).toBeNull();

    expect(computeAscentVisualMetrics(0.5, false)).toEqual({
      summitParallaxY: -9,
      midParallaxY: -5,
      baseParallaxY: -2,
      contourDashOffset: 130,
      beaconY: 205,
      railScale: 0.525,
    });
    expect(computeAscentVisualMetrics(0.5, true)).toEqual({
      summitParallaxY: 0,
      midParallaxY: 0,
      baseParallaxY: 0,
      contourDashOffset: 0,
      beaconY: 205,
      railScale: 0.525,
    });
  });

  test("selectTopStormLeaders matches full sort top-K with tie-breaking on powderScore", () => {
    const base = getFixtureCompare()[0] as CompareResortItem;
    const items: CompareResortItem[] = [
      { ...base, slug: "a", snow48h: { p10Cm: 5, p50Cm: 10, p90Cm: 15 }, powderScore: 6.5 },
      { ...base, slug: "b", snow48h: { p10Cm: 20, p50Cm: 35, p90Cm: 45 }, powderScore: 8.2 },
      { ...base, slug: "c", snow48h: { p10Cm: 20, p50Cm: 35, p90Cm: 45 }, powderScore: 9.1 },
      { ...base, slug: "d", snow48h: { p10Cm: 10, p50Cm: 25, p90Cm: 30 }, powderScore: 7.4 },
      { ...base, slug: "e", snow48h: { p10Cm: 30, p50Cm: 50, p90Cm: 65 }, powderScore: 9.6 },
    ];
    const top3 = selectTopStormLeaders(items, 3);
    expect(top3.map((i) => i.slug)).toEqual(["e", "c", "b"]);
    expect(selectTopStormLeaders([], 3)).toEqual([]);
    expect(selectTopStormLeaders(items, 0)).toEqual([]);
  });

  test("pickPrimaryObservation selects highest 24h snow (tie-breaking on snowDepth), else deepest base", () => {
    const makeStation = (id: string, snow24hCm: number, snowDepthCm: number) => ({
      stationId: id,
      stationName: id,
      network: "SNOTEL" as const,
      elevationM: 2900,
      observedAt: "2026-12-29T18:00:00Z",
      snowDepthCm,
      sweMm: 300,
      snow24hCm,
      snow72hCm: snow24hCm,
      tempC: -6,
    });
    const makeObs = (stations: ObservationsResponse["stations"]): ObservationsResponse => ({
      resortSlug: "alta",
      resortName: "Alta",
      updatedAt: "2026-12-29T18:00:00Z",
      stations,
    });

    expect(pickPrimaryObservation(undefined)).toBeNull();
    expect(pickPrimaryObservation(makeObs([]))).toBeNull();
    expect(pickPrimaryObservation(makeObs([makeStation("zero", 0, 0)]))).toBeNull();

    expect(
      pickPrimaryObservation(
        makeObs([makeStation("shallow", 0, 90), makeStation("deep", 0, 180)]),
      )?.stationId,
    ).toBe("deep");

    expect(
      pickPrimaryObservation(
        makeObs([
          makeStation("deep-dry", 0, 220),
          makeStation("snow-a", 18, 120),
          makeStation("snow-b", 18, 160),
          makeStation("snow-small", 10, 200),
        ]),
      )?.stationId,
    ).toBe("snow-b");
  });

  test("preference atoms short-circuit no-op writes and storage still validates untrusted writes", () => {
    const store = createStore();
    store.set(unitAtom, "metric");
    store.set(themeAtom, "dark");
    store.set(selectedResortAtom, "snowbird");
    store.set(seasonAtom, "summer");

    const snapshot = store.get(userStateAtom);

    // Repeating identical values must not create a new userState snapshot or stamp updatedAt
    store.set(unitAtom, "metric");
    store.set(themeAtom, "dark");
    store.set(selectedResortAtom, "  snowbird ");
    store.set(seasonAtom, "summer");
    expect(store.get(userStateAtom)).toBe(snapshot);

    // Direct untrusted writes to createUserStateStorage().setItem still run full Zod migration
    const backing = new Map<string, string>();
    const storage = createUserStateStorage(() => ({
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v);
      },
      removeItem: (k) => {
        backing.delete(k);
      },
    }));

    storage.setItem(USER_STATE_STORAGE_KEY, {
      ...snapshot,
      preferences: {
        ...snapshot.preferences,
        unit: "invalid-unit" as unknown as "metric",
      },
    });
    const persisted = JSON.parse(backing.get(USER_STATE_STORAGE_KEY)!) as {
      preferences: { unit: string };
    };
    expect(persisted.preferences.unit).toBe("imperial");
  });
});
