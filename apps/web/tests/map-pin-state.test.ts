import { describe, expect, test } from "bun:test";
import { type PinState, diffPinStates, pinFingerprint } from "../src/lib/map-pin-state";

function state(overrides: Partial<PinState> = {}): PinState {
  return {
    key: "resort:chamrousse",
    name: "Chamrousse",
    latitude: 45.1,
    longitude: 5.9,
    snowCm: 120,
    powderScore: 8.4,
    hasNoForecast: false,
    snowWindow: "48h",
    unit: "metric",
    isSelected: false,
    isCustomPoint: false,
    ...overrides,
  };
}

describe("pinFingerprint", () => {
  test("is stable for the same content", () => {
    expect(pinFingerprint(state())).toBe(pinFingerprint(state()));
  });

  test("changes when the unit changes", () => {
    expect(pinFingerprint(state({ unit: "imperial" }))).not.toBe(pinFingerprint(state()));
  });

  test("changes when the snow window changes", () => {
    expect(pinFingerprint(state({ snowWindow: "7d" }))).not.toBe(pinFingerprint(state()));
  });

  test("changes when the selection changes", () => {
    expect(pinFingerprint(state({ isSelected: true }))).not.toBe(pinFingerprint(state()));
  });

  test("changes when the snow depth changes", () => {
    expect(pinFingerprint(state({ snowCm: 121 }))).not.toBe(pinFingerprint(state()));
  });
});

describe("diffPinStates", () => {
  test("reports every pin as added when nothing is on the map yet", () => {
    const diff = diffPinStates(new Map(), [state(), state({ key: "resort:chamreuse" })]);
    expect(diff.added).toHaveLength(2);
    expect(diff.updated).toHaveLength(0);
    expect(diff.removed).toHaveLength(0);
    expect(diff.unchanged).toHaveLength(0);
  });

  test("leaves unchanged pins alone", () => {
    const previous = new Map([["resort:chamrousse", pinFingerprint(state())]]);
    const diff = diffPinStates(previous, [state()]);
    expect(diff.added).toHaveLength(0);
    expect(diff.updated).toHaveLength(0);
    expect(diff.unchanged).toEqual(["resort:chamrousse"]);
  });

  test("marks a pin as updated when only its unit changed", () => {
    const previous = new Map([["resort:chamrousse", pinFingerprint(state())]]);
    const diff = diffPinStates(previous, [state({ unit: "imperial" })]);
    expect(diff.added).toHaveLength(0);
    expect(diff.updated.map((s) => s.key)).toEqual(["resort:chamrousse"]);
    expect(diff.unchanged).toHaveLength(0);
  });

  test("reports pins that are gone as removed", () => {
    const previous = new Map([
      ["resort:chamrousse", pinFingerprint(state())],
      ["resort:chamreuse", pinFingerprint(state({ key: "resort:chamreuse" }))],
    ]);
    const diff = diffPinStates(previous, [state()]);
    expect(diff.removed).toEqual(["resort:chamreuse"]);
    expect(diff.unchanged).toEqual(["resort:chamrousse"]);
  });

  test("a unit switch only updates the pins, it never recreates them", () => {
    const pins = [state({ key: "resort:a" }), state({ key: "resort:b" })];
    const previous = new Map(pins.map((p) => [p.key, pinFingerprint(p)]));
    const diff = diffPinStates(previous, pins.map((p) => ({ ...p, unit: "imperial" as const })));
    expect(diff.added).toHaveLength(0);
    expect(diff.removed).toHaveLength(0);
    expect(diff.updated).toHaveLength(2);
  });

  test("ignores duplicate keys", () => {
    const diff = diffPinStates(new Map(), [state(), state({ snowCm: 999 })]);
    expect(diff.added).toHaveLength(1);
    expect(diff.added[0]?.snowCm).toBe(120);
  });
});
