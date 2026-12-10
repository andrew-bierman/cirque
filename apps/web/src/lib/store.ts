import { RESORTS_CATALOG, type SearchLocationResult } from "@cirque/contracts";
import { atom } from "jotai";
import { atomWithStorage, createJSONStorage } from "jotai/utils";
import type { ThemeMode } from "./theme";
import type { UnitSystem } from "./units";

export type SavedMountain =
  | {
      kind: "curated";
      slug: string;
      name: string;
      region: string;
      country: string;
    }
  | {
      kind: "point";
      id: string;
      name: string;
      latitude: number;
      longitude: number;
      elevationM: number;
      region?: string;
      country?: string;
      timezone?: string;
    };

interface SyncStringStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, newValue: string) => void;
  removeItem: (key: string) => void;
}

interface SyncValueStorage<Value> {
  getItem: (key: string, initialValue: Value) => Value;
  setItem: (key: string, newValue: Value) => void;
  removeItem: (key: string) => void;
}

function getSafeLocalStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

const noopStringStorage: SyncStringStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function getSafeStringStorage(): SyncStringStorage {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return noopStringStorage;
  }
  return {
    getItem(key: string): string | null {
      try {
        return storage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key: string, newValue: string): void {
      try {
        storage.setItem(key, newValue);
      } catch {
        // Ignore storage quota or private-mode restrictions.
      }
    },
    removeItem(key: string): void {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

function isSavedMountain(value: unknown): value is SavedMountain {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === "curated") {
    return (
      typeof candidate.slug === "string" &&
      typeof candidate.name === "string" &&
      typeof candidate.region === "string" &&
      typeof candidate.country === "string"
    );
  }
  if (candidate.kind === "point") {
    return (
      typeof candidate.id === "string" &&
      typeof candidate.name === "string" &&
      typeof candidate.latitude === "number" &&
      typeof candidate.longitude === "number" &&
      typeof candidate.elevationM === "number"
    );
  }
  return false;
}

const jsonSavedMountainsStorage = createJSONStorage<SavedMountain[]>(getSafeStringStorage);

const savedMountainsStorage: SyncValueStorage<SavedMountain[]> = {
  getItem(key: string, initialValue: SavedMountain[]): SavedMountain[] {
    const parsed = jsonSavedMountainsStorage.getItem(key, initialValue);
    return Array.isArray(parsed) ? parsed.filter(isSavedMountain) : initialValue;
  },
  setItem(key: string, newValue: SavedMountain[]): void {
    jsonSavedMountainsStorage.setItem(key, newValue);
  },
  removeItem(key: string): void {
    jsonSavedMountainsStorage.removeItem(key);
  },
  ...(jsonSavedMountainsStorage.subscribe
    ? { subscribe: jsonSavedMountainsStorage.subscribe }
    : {}),
};

function createValidatedStringStorage<T extends string>(
  validate: (raw: string) => T | null,
): SyncValueStorage<T> {
  return {
    getItem(key: string, initialValue: T): T {
      const raw = getSafeStringStorage().getItem(key);
      if (raw === null) {
        return initialValue;
      }
      try {
        const parsed = raw.startsWith('"') ? (JSON.parse(raw) as unknown) : raw;
        if (typeof parsed === "string") {
          return validate(parsed) ?? initialValue;
        }
      } catch {
        // Ignore malformed legacy values.
      }
      return initialValue;
    },
    setItem(key: string, newValue: T): void {
      getSafeStringStorage().setItem(key, newValue);
    },
    removeItem(key: string): void {
      getSafeStringStorage().removeItem(key);
    },
  };
}

/** Computes a stable identifier for a searched global point location. */
export function createSavedPointId(
  loc: Pick<SearchLocationResult, "latitude" | "longitude">,
): string {
  return `${loc.latitude.toFixed(4)},${loc.longitude.toFixed(4)}`;
}

/** Returns a collision-free identifier across curated resorts and custom points. */
export function getSavedMountainId(mountain: SavedMountain): string {
  return mountain.kind === "curated"
    ? `curated:${mountain.slug}`
    : `point:${mountain.id}`;
}

/** Checks whether a curated resort or custom point is saved locally. */
export function isMountainSaved(
  saved: SavedMountain[],
  target: SavedMountain,
): boolean {
  const targetId = getSavedMountainId(target);
  return saved.some((item) => getSavedMountainId(item) === targetId);
}

/** Adds or removes a mountain from a saved list without mutating the input array. */
export function toggleSavedMountainList(
  saved: SavedMountain[],
  target: SavedMountain,
): SavedMountain[] {
  const targetId = getSavedMountainId(target);
  if (saved.some((item) => getSavedMountainId(item) === targetId)) {
    return saved.filter((item) => getSavedMountainId(item) !== targetId);
  }
  return [...saved, target];
}

export const savedMountainsAtom = atomWithStorage<SavedMountain[]>(
  "cirque.saved-mountains",
  [],
  savedMountainsStorage,
  { getOnInit: true },
);

export const unitAtom = atomWithStorage<UnitSystem>(
  "cirque.unit-system",
  "imperial",
  createValidatedStringStorage<UnitSystem>((raw) =>
    raw === "imperial" || raw === "metric" ? raw : null,
  ),
  { getOnInit: true },
);

export const themeAtom = atomWithStorage<ThemeMode>(
  "cirque.theme",
  "light",
  createValidatedStringStorage<ThemeMode>((raw) =>
    raw === "light" || raw === "dark" ? raw : null,
  ),
  { getOnInit: true },
);

export const selectedResortAtom = atomWithStorage<string>(
  "cirque.selected-resort",
  RESORTS_CATALOG[0]?.slug ?? "alta",
  createValidatedStringStorage<string>((raw) => {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }),
  { getOnInit: true },
);

export const toggleSavedMountainAtom = atom(
  null,
  (get, set, target: SavedMountain) => {
    set(
      savedMountainsAtom,
      toggleSavedMountainList(get(savedMountainsAtom), target),
    );
  },
);
