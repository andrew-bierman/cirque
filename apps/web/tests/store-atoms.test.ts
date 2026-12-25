import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { PowderAlertRule } from "@cirque/contracts";
import { createStore } from "jotai";
import {
  USER_STATE_STORAGE_KEY,
  type UserStateV1,
  powderAlertRulesAtom,
  seasonAtom,
  selectedResortAtom,
  unitAtom,
  userStateAtom,
} from "../src/lib/store";

const RULE_ANY: PowderAlertRule = {
  id: "rule-any",
  resortSlug: null,
  minSnow24hCm: 15,
  minPowderScore: 7.5,
  isEnabled: true,
};

const RULE_ALTA: PowderAlertRule = {
  id: "rule-alta",
  resortSlug: "alta",
  minSnow24hCm: 30,
  minPowderScore: 9,
  isEnabled: false,
};

/** Installs a fake `window.localStorage` so the storage-backed atoms persist. */
function installFakeLocalStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
          map.set(key, value);
        },
        removeItem: (key: string) => {
          map.delete(key);
        },
      },
    },
  });
  return {
    map,
    readPersisted: (): UserStateV1 | null => {
      const raw = map.get(USER_STATE_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as UserStateV1) : null;
    },
    restore: () => {
      if (original) {
        Object.defineProperty(globalThis, "window", original);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    },
  };
}

/**
 * Returns a store with `userStateAtom` mounted. The storage-backed atom only
 * re-reads localStorage when it gains a subscriber, exactly as it does when the
 * first component mounts in the browser.
 */
function createMountedStore() {
  const store = createStore();
  const unsubscribe = store.sub(userStateAtom, () => {});
  return { store, unsubscribe };
}

afterEach(() => {
  setSystemTime();
});

describe("powderAlertRulesAtom", () => {
  test("defaults to a stable empty list when the user has no rules", () => {
    const store = createStore();
    const first = store.get(powderAlertRulesAtom);
    expect(first).toEqual([]);
    // A stable reference keeps subscribers from re-rendering on unrelated state changes.
    store.set(unitAtom, "metric");
    expect(store.get(powderAlertRulesAtom)).toBe(first);
  });

  test("accepts a direct value and an updater function", () => {
    const store = createStore();

    store.set(powderAlertRulesAtom, [RULE_ANY]);
    expect(store.get(powderAlertRulesAtom)).toEqual([RULE_ANY]);

    store.set(powderAlertRulesAtom, (prev) => [...prev, RULE_ALTA]);
    expect(store.get(powderAlertRulesAtom)).toEqual([RULE_ANY, RULE_ALTA]);

    store.set(powderAlertRulesAtom, (prev) =>
      prev.map((rule) => (rule.id === "rule-alta" ? { ...rule, isEnabled: true } : rule)),
    );
    expect(store.get(powderAlertRulesAtom)[1]?.isEnabled).toBe(true);

    store.set(powderAlertRulesAtom, (prev) => prev.filter((rule) => rule.id !== "rule-any"));
    expect(store.get(powderAlertRulesAtom).map((r) => r.id)).toEqual(["rule-alta"]);
  });

  test("the updater receives an empty list, not undefined, on first use", () => {
    const store = createStore();
    let received: PowderAlertRule[] | undefined;
    store.set(powderAlertRulesAtom, (prev) => {
      received = prev;
      return prev;
    });
    expect(received).toEqual([]);
  });

  test("updating rules stamps updatedAt and leaves the rest of the user state alone", () => {
    const store = createStore();
    store.set(unitAtom, "metric");
    const before = store.get(userStateAtom);

    setSystemTime(new Date("2026-02-01T08:00:00.000Z"));
    store.set(powderAlertRulesAtom, [RULE_ANY]);

    const after = store.get(userStateAtom);
    expect(after.updatedAt).toBe("2026-02-01T08:00:00.000Z");
    expect(after.preferences).toEqual(before.preferences);
    expect(after.savedMountains).toEqual(before.savedMountains);
    expect(after.schemaVersion).toBe(before.schemaVersion);
  });

  test("rules persist to localStorage and are restored by a fresh store", () => {
    const env = installFakeLocalStorage();
    try {
      const store = createStore();
      store.set(powderAlertRulesAtom, [RULE_ANY, RULE_ALTA]);
      expect(env.readPersisted()?.powderAlertRules).toEqual([RULE_ANY, RULE_ALTA]);

      const reloaded = createMountedStore();
      expect(reloaded.store.get(powderAlertRulesAtom)).toEqual([RULE_ANY, RULE_ALTA]);
      reloaded.unsubscribe();
    } finally {
      env.restore();
    }
  });

  test("corrupt persisted rules are dropped individually on load", () => {
    const persisted = {
      schemaVersion: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      preferences: { unit: "metric", theme: "dark", selectedResortSlug: "alta" },
      savedMountains: [],
      powderAlertRules: [
        RULE_ANY,
        { ...RULE_ALTA, minPowderScore: 99 },
        { id: "", resortSlug: null, minSnow24hCm: 1, minPowderScore: 1, isEnabled: true },
        "garbage",
      ],
    };
    const env = installFakeLocalStorage({
      [USER_STATE_STORAGE_KEY]: JSON.stringify(persisted),
    });
    try {
      const { store, unsubscribe } = createMountedStore();
      expect(store.get(powderAlertRulesAtom)).toEqual([RULE_ANY]);
      // The valid preferences alongside the bad rules survive.
      expect(store.get(unitAtom)).toBe("metric");
      unsubscribe();
    } finally {
      env.restore();
    }
  });
});

describe("seasonAtom", () => {
  test("defaults to winter when no season preference is stored", () => {
    const store = createStore();
    expect(store.get(userStateAtom).preferences.season).toBeUndefined();
    expect(store.get(seasonAtom)).toBe("winter");
  });

  test("accepts a direct value and an updater that sees the winter default", () => {
    const store = createStore();
    const seen: string[] = [];

    store.set(seasonAtom, (prev) => {
      seen.push(prev);
      return prev === "winter" ? "summer" : "winter";
    });
    expect(store.get(seasonAtom)).toBe("summer");

    store.set(seasonAtom, "winter");
    expect(store.get(seasonAtom)).toBe("winter");
    expect(seen).toEqual(["winter"]);
  });

  test("changing season stamps updatedAt and preserves the other preferences", () => {
    const store = createStore();
    store.set(unitAtom, "metric");
    store.set(selectedResortAtom, "chamonix");

    setSystemTime(new Date("2026-06-21T10:00:00.000Z"));
    store.set(seasonAtom, "summer");

    const state = store.get(userStateAtom);
    expect(state.updatedAt).toBe("2026-06-21T10:00:00.000Z");
    expect(state.preferences).toMatchObject({
      unit: "metric",
      selectedResortSlug: "chamonix",
      season: "summer",
    });
  });

  test("season persists to localStorage and an invalid stored season falls back to winter", () => {
    const env = installFakeLocalStorage();
    try {
      const store = createStore();
      store.set(seasonAtom, "summer");
      expect(env.readPersisted()?.preferences.season).toBe("summer");
      const reloaded = createMountedStore();
      expect(reloaded.store.get(seasonAtom)).toBe("summer");
      reloaded.unsubscribe();

      const persisted = env.readPersisted() as UserStateV1;
      env.map.set(
        USER_STATE_STORAGE_KEY,
        JSON.stringify({
          ...persisted,
          preferences: { ...persisted.preferences, season: "monsoon" },
        }),
      );
      const corrupted = createMountedStore();
      expect(corrupted.store.get(seasonAtom)).toBe("winter");
      // The rest of the stored preferences are kept.
      expect(corrupted.store.get(userStateAtom).preferences.unit).toBe(persisted.preferences.unit);
      corrupted.unsubscribe();
    } finally {
      env.restore();
    }
  });
});

describe("selectedResortAtom", () => {
  test("trims the slug and ignores blank selections", () => {
    const store = createStore();
    store.set(selectedResortAtom, "  niseko  ");
    expect(store.get(selectedResortAtom)).toBe("niseko");

    const before = store.get(userStateAtom);
    store.set(selectedResortAtom, "   ");
    store.set(selectedResortAtom, () => "");
    expect(store.get(selectedResortAtom)).toBe("niseko");
    expect(store.get(userStateAtom)).toBe(before);
  });
});
