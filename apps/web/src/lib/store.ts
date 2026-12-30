import {
  type PowderAlertRule,
  RESORTS_CATALOG,
  type SavedMountain,
  type SearchLocationResult,
  type SeasonMode,
  type UserStateV1,
  createDefaultUserState,
  dedupeSavedMountains,
  getSavedMountainKey,
  migrateUserState,
  parseImportedUserState,
  serializeUserState,
} from "@cirque/contracts";
import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { DEFAULT_DASHBOARD_STORAGE_KEY } from "./preferences";
import { type ThemeMode, getSystemTheme } from "./theme";
import type { UnitSystem } from "./units";

export type { SavedMountain, SeasonMode, UserStateV1 };
export { parseImportedUserState, serializeUserState };

export const USER_STATE_STORAGE_KEY = "cirque.user-state";

export const LEGACY_USER_STATE_KEYS = {
  savedMountains: "cirque.saved-mountains",
  unit: "cirque.unit-system",
  theme: "cirque.theme",
  selectedResort: "cirque.selected-resort",
} as const;

export interface SyncStringStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, newValue: string) => void;
  removeItem: (key: string) => void;
}

export interface UserStateStorageAdapter {
  getItem: (key: string, initialValue: UserStateV1) => UserStateV1;
  setItem: (key: string, newValue: UserStateV1) => void;
  removeItem: (key: string) => void;
  subscribe?: (
    key: string,
    callback: (value: UserStateV1) => void,
    initialValue: UserStateV1,
  ) => () => void;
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

function parseLegacyJsonOrString(raw: string | null): unknown {
  if (raw === null) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function readLegacySnapshot(
  storage: SyncStringStorage,
  defaultResortSlug: string,
) {
  return {
    savedMountains: parseLegacyJsonOrString(
      storage.getItem(LEGACY_USER_STATE_KEYS.savedMountains),
    ),
    unit: parseLegacyJsonOrString(storage.getItem(LEGACY_USER_STATE_KEYS.unit)),
    theme: parseLegacyJsonOrString(storage.getItem(LEGACY_USER_STATE_KEYS.theme)),
    selectedResortSlug: parseLegacyJsonOrString(
      storage.getItem(LEGACY_USER_STATE_KEYS.selectedResort),
    ),
    defaultResortSlug,
  };
}

/**
 * Tracks `UserStateV1` snapshots constructed by our typed preference atoms so `setItem`
 * can skip redundant full-tree Zod `migrateUserState` parsing while still validating
 * any external or untrusted state passed directly to `createUserStateStorage().setItem`.
 */
const trustedUserStates = new WeakSet<UserStateV1>();

function markTrustedUserState(state: UserStateV1): UserStateV1 {
  trustedUserStates.add(state);
  return state;
}

/**
 * Creates a versioned, Zod-validated storage adapter for `UserStateV1`.
 * Defaults to browser `localStorage`, and accepts any synchronous storage
 * implementation for tests or future sync backends.
 */
export function createUserStateStorage(
  getStorage: () => SyncStringStorage = getSafeStringStorage,
  defaultResortSlug = RESORTS_CATALOG[0]?.slug ?? "alta",
): UserStateStorageAdapter {
  return {
    getItem(key: string, initialValue: UserStateV1): UserStateV1 {
      const storage = getStorage();
      const rawEnvelope = storage.getItem(key);
      if (rawEnvelope !== null) {
        try {
          const parsed = JSON.parse(rawEnvelope) as unknown;
          const migrated = migrateUserState(parsed, { defaultResortSlug });
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            (parsed as Record<string, unknown>).schemaVersion !== migrated.schemaVersion
          ) {
            storage.setItem(key, serializeUserState(migrated));
          }
          return markTrustedUserState(migrated);
        } catch {
          return initialValue;
        }
      }

      const legacy = readLegacySnapshot(storage, defaultResortSlug);
      const hasLegacyData =
        legacy.savedMountains !== undefined ||
        legacy.unit !== undefined ||
        legacy.theme !== undefined ||
        legacy.selectedResortSlug !== undefined;

      if (!hasLegacyData) {
        return markTrustedUserState({
          ...initialValue,
          preferences: {
            ...initialValue.preferences,
            theme: getSystemTheme(),
          },
        });
      }

      const migrated = migrateUserState(null, legacy);
      storage.setItem(key, serializeUserState(migrated));
      return markTrustedUserState(migrated);
    },
    setItem(key: string, newValue: UserStateV1): void {
      const storage = getStorage();
      const validated = trustedUserStates.has(newValue)
        ? newValue
        : migrateUserState(newValue, { defaultResortSlug });
      storage.setItem(key, serializeUserState(validated));
    },
    removeItem(key: string): void {
      getStorage().removeItem(key);
    },
    subscribe(
      key: string,
      callback: (value: UserStateV1) => void,
      initialValue: UserStateV1,
    ): () => void {
      if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
        return () => {};
      }
      const handler = (event: StorageEvent) => {
        if (event.key !== key) {
          return;
        }
        if (event.newValue === null) {
          callback(initialValue);
          return;
        }
        const parsed = parseImportedUserState(event.newValue, { defaultResortSlug });
        if (parsed) {
          callback(parsed);
        }
      };
      window.addEventListener("storage", handler);
      return () => window.removeEventListener("storage", handler);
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
  return getSavedMountainKey(mountain);
}

/** Checks whether a curated resort or custom point is saved locally. */
export function isMountainSaved(
  saved: SavedMountain[],
  target: SavedMountain,
): boolean {
  const targetId = getSavedMountainKey(target);
  return saved.some((item) => getSavedMountainKey(item) === targetId);
}

/** Adds or removes a mountain from a saved list without mutating the input array. */
export function toggleSavedMountainList(
  saved: SavedMountain[],
  target: SavedMountain,
): SavedMountain[] {
  const targetId = getSavedMountainKey(target);
  if (saved.some((item) => getSavedMountainKey(item) === targetId)) {
    return saved.filter((item) => getSavedMountainKey(item) !== targetId);
  }
  const withTimestamp: SavedMountain = target.savedAt
    ? target
    : { ...target, savedAt: new Date().toISOString() };
  return dedupeSavedMountains([...saved, withTimestamp]);
}

const DEFAULT_RESORT_SLUG = RESORTS_CATALOG[0]?.slug ?? "alta";

export const userStateAtom = atomWithStorage<UserStateV1>(
  USER_STATE_STORAGE_KEY,
  createDefaultUserState(DEFAULT_RESORT_SLUG),
  createUserStateStorage(getSafeStringStorage, DEFAULT_RESORT_SLUG),
  { getOnInit: true },
);

type SetStateAction<Value> = Value | ((prev: Value) => Value);

function resolveNextValue<Value>(
  action: SetStateAction<Value>,
  prev: Value,
): Value {
  return typeof action === "function"
    ? (action as (prev: Value) => Value)(prev)
    : action;
}

export const savedMountainsAtom = atom(
  (get) => get(userStateAtom).savedMountains,
  (get, set, action: SetStateAction<SavedMountain[]>) => {
    const current = get(userStateAtom);
    const next = dedupeSavedMountains(
      resolveNextValue(action, current.savedMountains),
    );
    set(userStateAtom, {
      ...current,
      updatedAt: new Date().toISOString(),
      savedMountains: next,
    });
  },
);

const NO_POWDER_ALERT_RULES: PowderAlertRule[] = [];

export const powderAlertRulesAtom = atom(
  (get) => get(userStateAtom).powderAlertRules ?? NO_POWDER_ALERT_RULES,
  (get, set, action: SetStateAction<PowderAlertRule[]>) => {
    const current = get(userStateAtom);
    set(userStateAtom, {
      ...current,
      updatedAt: new Date().toISOString(),
      powderAlertRules: resolveNextValue(
        action,
        current.powderAlertRules ?? NO_POWDER_ALERT_RULES,
      ),
    });
  },
);

export const unitAtom = atom(
  (get) => get(userStateAtom).preferences.unit,
  (get, set, action: SetStateAction<UnitSystem>) => {
    const current = get(userStateAtom);
    const next = resolveNextValue(action, current.preferences.unit);
    if (next === current.preferences.unit) {
      return;
    }
    const nextState: UserStateV1 = {
      ...current,
      updatedAt: new Date().toISOString(),
      preferences: {
        ...current.preferences,
        unit: next,
      },
    };
    if (trustedUserStates.has(current) && (next === "imperial" || next === "metric")) {
      markTrustedUserState(nextState);
    }
    set(userStateAtom, nextState);
  },
);

export const themeAtom = atom(
  (get) => get(userStateAtom).preferences.theme,
  (get, set, action: SetStateAction<ThemeMode>) => {
    const current = get(userStateAtom);
    const next = resolveNextValue(action, current.preferences.theme);
    if (next === current.preferences.theme) {
      return;
    }
    const nextState: UserStateV1 = {
      ...current,
      updatedAt: new Date().toISOString(),
      preferences: {
        ...current.preferences,
        theme: next,
      },
    };
    if (trustedUserStates.has(current) && (next === "light" || next === "dark")) {
      markTrustedUserState(nextState);
    }
    set(userStateAtom, nextState);
  },
);

export const selectedResortAtom = atom(
  (get) => get(userStateAtom).preferences.selectedResortSlug,
  (get, set, action: SetStateAction<string>) => {
    const current = get(userStateAtom);
    const next = resolveNextValue(action, current.preferences.selectedResortSlug).trim();
    if (!next || next === current.preferences.selectedResortSlug) {
      return;
    }
    const nextState: UserStateV1 = {
      ...current,
      updatedAt: new Date().toISOString(),
      preferences: {
        ...current.preferences,
        selectedResortSlug: next,
      },
    };
    if (trustedUserStates.has(current)) {
      markTrustedUserState(nextState);
    }
    set(userStateAtom, nextState);
  },
);

export const seasonAtom = atom(
  (get) => get(userStateAtom).preferences.season ?? "winter",
  (get, set, action: SetStateAction<SeasonMode>) => {
    const current = get(userStateAtom);
    const next = resolveNextValue(
      action,
      current.preferences.season ?? "winter",
    );
    if (next === current.preferences.season) {
      return;
    }
    const nextState: UserStateV1 = {
      ...current,
      updatedAt: new Date().toISOString(),
      preferences: {
        ...current.preferences,
        season: next,
      },
    };
    if (trustedUserStates.has(current) && (next === "winter" || next === "summer")) {
      markTrustedUserState(nextState);
    }
    set(userStateAtom, nextState);
  },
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

export function createDefaultToDashboardStorage(
  getStorage: () => SyncStringStorage = getSafeStringStorage,
) {
  return {
    getItem(key: string, _initialValue: boolean): boolean {
      return getStorage().getItem(key) === "true";
    },
    setItem(key: string, newValue: boolean): void {
      const storage = getStorage();
      if (newValue) {
        storage.setItem(key, "true");
      } else {
        storage.removeItem(key);
      }
    },
    removeItem(key: string): void {
      getStorage().removeItem(key);
    },
    subscribe(
      key: string,
      callback: (value: boolean) => void,
      _initialValue: boolean,
    ): () => void {
      if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
        return () => {};
      }
      const handler = (event: StorageEvent) => {
        if (event.key !== key) {
          return;
        }
        callback(event.newValue === "true");
      };
      window.addEventListener("storage", handler);
      return () => window.removeEventListener("storage", handler);
    },
  };
}

export const defaultToDashboardAtom = atomWithStorage<boolean>(
  DEFAULT_DASHBOARD_STORAGE_KEY,
  false,
  createDefaultToDashboardStorage(getSafeStringStorage),
  { getOnInit: true },
);
