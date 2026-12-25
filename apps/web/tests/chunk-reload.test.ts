import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { isChunkLoadError, tryChunkReload } from "../src/lib/chunk-reload";

const CHUNK_RELOAD_KEY = "cirque:chunk-reload";
const CHUNK_RELOAD_WINDOW_MS = 15_000;
const NOW = new Date("2026-01-15T12:00:00.000Z");

interface FakeWindow {
  sessionStorage: Pick<Storage, "getItem" | "setItem">;
  location: { reload: () => void };
}

function installFakeWindow(options?: { throwOnStorage?: boolean; seed?: string }) {
  const store = new Map<string, string>();
  if (options?.seed !== undefined) {
    store.set(CHUNK_RELOAD_KEY, options.seed);
  }
  let reloadCount = 0;
  const fakeWindow: FakeWindow = {
    sessionStorage: {
      getItem: (key) => {
        if (options?.throwOnStorage) {
          throw new Error("SecurityError: sessionStorage is disabled");
        }
        return store.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (options?.throwOnStorage) {
          throw new Error("SecurityError: sessionStorage is disabled");
        }
        store.set(key, value);
      },
    },
    location: {
      reload: () => {
        reloadCount += 1;
      },
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  return {
    store,
    getReloadCount: () => reloadCount,
    restore: () => {
      if (original) {
        Object.defineProperty(globalThis, "window", original);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    },
  };
}

describe("tryChunkReload", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("returns false and does nothing during SSR (no window)", () => {
    expect(typeof window).toBe("undefined");
    expect(tryChunkReload()).toBe(false);
  });

  test("first call records the reload time in sessionStorage and reloads once", () => {
    setSystemTime(NOW);
    const env = installFakeWindow();
    try {
      expect(tryChunkReload()).toBe(true);
      expect(env.getReloadCount()).toBe(1);
      expect(env.store.get(CHUNK_RELOAD_KEY)).toBe(String(NOW.getTime()));
    } finally {
      env.restore();
    }
  });

  test("a second call inside the guard window does not reload again", () => {
    setSystemTime(NOW);
    const env = installFakeWindow();
    try {
      expect(tryChunkReload()).toBe(true);

      setSystemTime(new Date(NOW.getTime() + CHUNK_RELOAD_WINDOW_MS - 1));
      expect(tryChunkReload()).toBe(false);
      expect(env.getReloadCount()).toBe(1);
      // The guard timestamp is not refreshed by a suppressed attempt.
      expect(env.store.get(CHUNK_RELOAD_KEY)).toBe(String(NOW.getTime()));
    } finally {
      env.restore();
    }
  });

  test("reload is allowed again once the guard window has fully elapsed", () => {
    setSystemTime(NOW);
    const env = installFakeWindow();
    try {
      expect(tryChunkReload()).toBe(true);

      const later = NOW.getTime() + CHUNK_RELOAD_WINDOW_MS;
      setSystemTime(new Date(later));
      expect(tryChunkReload()).toBe(true);
      expect(env.getReloadCount()).toBe(2);
      expect(env.store.get(CHUNK_RELOAD_KEY)).toBe(String(later));
    } finally {
      env.restore();
    }
  });

  test("a stale timestamp from an earlier session does not block the reload", () => {
    setSystemTime(NOW);
    const env = installFakeWindow({ seed: String(NOW.getTime() - 60_000) });
    try {
      expect(tryChunkReload()).toBe(true);
      expect(env.getReloadCount()).toBe(1);
    } finally {
      env.restore();
    }
  });

  test("a corrupt stored timestamp does not permanently block recovery", () => {
    setSystemTime(NOW);
    const env = installFakeWindow({ seed: "not-a-number" });
    try {
      expect(tryChunkReload()).toBe(true);
      expect(env.getReloadCount()).toBe(1);
      expect(env.store.get(CHUNK_RELOAD_KEY)).toBe(String(NOW.getTime()));
    } finally {
      env.restore();
    }
  });

  test("still reloads when sessionStorage throws (private mode)", () => {
    const env = installFakeWindow({ throwOnStorage: true });
    try {
      expect(tryChunkReload()).toBe(true);
      expect(env.getReloadCount()).toBe(1);
      expect(env.store.size).toBe(0);
    } finally {
      env.restore();
    }
  });
});

describe("isChunkLoadError (non-Error inputs)", () => {
  test("matches a plain object carrying a chunk-load message", () => {
    expect(isChunkLoadError({ message: "Loading chunk 7 failed" })).toBe(true);
    expect(
      isChunkLoadError({ message: "error: importing a module script failed." }),
    ).toBe(true);
  });

  test("ignores objects whose message is unrelated, missing, or not a string", () => {
    expect(isChunkLoadError({ message: "Something else broke" })).toBe(false);
    expect(isChunkLoadError({ message: 42 })).toBe(false);
    expect(isChunkLoadError({ message: { text: "Loading chunk 7 failed" } })).toBe(false);
    expect(isChunkLoadError({})).toBe(false);
    expect(isChunkLoadError("")).toBe(false);
  });
});
