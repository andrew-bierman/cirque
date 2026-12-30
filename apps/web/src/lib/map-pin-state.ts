import type { SnowWindow } from "@/lib/map-helpers";
import type { UnitSystem } from "@/lib/units";

/**
 * Everything a resort pin renders, in a form that is cheap to compare.
 *
 * The map used to tear down and rebuild every marker whenever any of its inputs
 * changed (a unit switch, a snow-window toggle, a new selection). With a typical
 * comparison set that is dozens of DOM nodes, listeners and popups per change.
 * Keeping a fingerprinted description of each pin lets the map update only the
 * pins whose visible content actually changed.
 */
export interface PinState {
  /** Stable identity of the pin, e.g. `resort:chamrousse` or `target:custom`. */
  key: string;
  name: string;
  latitude: number;
  longitude: number;
  snowCm: number | null;
  powderScore: number | null;
  /** The resort has no current forecast, so the pin shows no number. */
  hasNoForecast: boolean;
  snowWindow: SnowWindow;
  unit: UnitSystem;
  isSelected: boolean;
  isCustomPoint: boolean;
}

/** Fields that change what the pin looks like. Click handlers are excluded on purpose. */
export function pinFingerprint(state: PinState): string {
  return [
    state.name,
    state.latitude,
    state.longitude,
    state.snowCm,
    state.powderScore,
    state.hasNoForecast ? "1" : "0",
    state.snowWindow,
    state.unit,
    state.isSelected ? "1" : "0",
    state.isCustomPoint ? "1" : "0",
  ].join("|");
}

export interface PinDiff {
  /** Pins that have to be created. */
  added: PinState[];
  /** Pins that already exist but whose content changed. */
  updated: PinState[];
  /** Keys of pins that are no longer shown. */
  removed: string[];
  /** Keys of pins that are unchanged and can be left alone. */
  unchanged: string[];
}

/**
 * Diffs the pins that should be on the map against the fingerprints of the pins
 * that already are. `previous` maps a pin key to the fingerprint it was last
 * rendered with.
 */
export function diffPinStates(
  previous: ReadonlyMap<string, string>,
  next: readonly PinState[],
): PinDiff {
  const diff: PinDiff = { added: [], updated: [], removed: [], unchanged: [] };
  const seen = new Set<string>();

  for (const state of next) {
    if (seen.has(state.key)) continue;
    seen.add(state.key);
    const fingerprint = pinFingerprint(state);
    const existing = previous.get(state.key);
    if (existing === undefined) {
      diff.added.push(state);
    } else if (existing === fingerprint) {
      diff.unchanged.push(state.key);
    } else {
      diff.updated.push(state);
    }
  }

  for (const key of previous.keys()) {
    if (!seen.has(key)) diff.removed.push(key);
  }

  return diff;
}
