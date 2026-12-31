import { describe, expect, jest, test } from "bun:test";
import { getCirqueCollections } from "@/lib/collections";
import {
  QUERY_CACHE_MAX_AGE_MS,
  QUERY_CACHE_STORAGE_KEY,
  QUERY_PERSIST_THROTTLE_MS,
  type SyncStorageLike,
  createCirqueQueryClient,
  createQueryPersister,
  createSafeLocalStorage,
  formatCachedAgeLabel,
  isValidPersistedClient,
} from "@/lib/query-persistence";

function createMemoryStorage(options?: {
  throwOnSet?: boolean;
}): SyncStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("query-persistence", () => {
  test("createSafeLocalStorage returns undefined when null is passed and swallows quota errors", () => {
    expect(createSafeLocalStorage(null)).toBeUndefined();

    const quotaStorage = createSafeLocalStorage(
      createMemoryStorage({ throwOnSet: true }),
    );
    expect(quotaStorage).toBeDefined();
    expect(() => quotaStorage?.setItem("k", "v")).not.toThrow();
    expect(quotaStorage?.getItem("k")).toBeNull();
  });

  test("createCirqueQueryClient sets offlineFirst and 24h gcTime", () => {
    const client = createCirqueQueryClient();
    const defaults = client.getDefaultOptions().queries;
    expect(defaults?.networkMode).toBe("offlineFirst");
    expect(defaults?.gcTime).toBe(QUERY_CACHE_MAX_AGE_MS);
    expect(QUERY_CACHE_MAX_AGE_MS).toBe(1000 * 60 * 60 * 24);
  });

  test("createQueryPersister persists and restores dehydrated client state", async () => {
    jest.useFakeTimers();
    try {
      const backing = createMemoryStorage();
      const persister = createQueryPersister(backing);
      const sampleClient = {
        timestamp: Date.now(),
        buster: "",
        clientState: {
          mutations: [],
          queries: [],
        },
      };

      await persister.persistClient(sampleClient);
      // Writes are throttled: nothing reaches storage until the throttle window elapses.
      jest.advanceTimersByTime(QUERY_PERSIST_THROTTLE_MS - 1);
      expect(backing.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
      jest.advanceTimersByTime(1);
      expect(backing.getItem(QUERY_CACHE_STORAGE_KEY)).not.toBeNull();

      const restored = await persister.restoreClient();
      expect(restored?.timestamp).toBe(sampleClient.timestamp);

      await persister.removeClient();
      expect(backing.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("createSafeLocalStorage swallows getItem and removeItem failures", () => {
    const fail = () => {
      throw new Error("SecurityError: storage is disabled");
    };
    const safe = createSafeLocalStorage({
      getItem: fail,
      setItem: fail,
      removeItem: fail,
    });
    expect(safe).toBeDefined();
    expect(safe?.getItem("k")).toBeNull();
    expect(() => safe?.removeItem("k")).not.toThrow();
    expect(() => safe?.setItem("k", "v")).not.toThrow();
  });

  test("createSafeLocalStorage passes reads, writes, and removals through to a healthy storage", () => {
    const backing = createMemoryStorage();
    const safe = createSafeLocalStorage(backing);
    safe?.setItem("k", "v");
    expect(backing.getItem("k")).toBe("v");
    expect(safe?.getItem("k")).toBe("v");
    safe?.removeItem("k");
    expect(backing.getItem("k")).toBeNull();
  });

  test("createSafeLocalStorage is undefined during SSR when no storage is injected", () => {
    expect(typeof window).toBe("undefined");
    expect(createSafeLocalStorage()).toBeUndefined();
  });

  test("isValidPersistedClient accepts a well-formed dehydrated client", () => {
    expect(
      isValidPersistedClient({
        timestamp: 1_700_000_000_000,
        buster: "real-data-only",
        clientState: {
          mutations: [],
          queries: [
            {
              queryHash: '["resort","alta"]',
              queryKey: ["resort", "alta"],
              state: { status: "success", dataUpdatedAt: 1_700_000_000_000 },
              dehydratedAt: 1_700_000_000_000,
            },
          ],
        },
      }),
    ).toBe(true);
  });

  test("isValidPersistedClient rejects malformed payloads", () => {
    const valid = {
      timestamp: 1_700_000_000_000,
      buster: "real-data-only",
      clientState: { mutations: [], queries: [] },
    };
    expect(isValidPersistedClient(null)).toBe(false);
    expect(isValidPersistedClient("not an object")).toBe(false);
    expect(isValidPersistedClient({ ...valid, timestamp: Number.NaN })).toBe(
      false,
    );
    expect(isValidPersistedClient({ ...valid, timestamp: 0 })).toBe(false);
    expect(isValidPersistedClient({ ...valid, buster: 42 })).toBe(false);
    expect(isValidPersistedClient({ ...valid, clientState: null })).toBe(false);
    expect(
      isValidPersistedClient({
        ...valid,
        clientState: { mutations: [], queries: {} },
      }),
    ).toBe(false);
    expect(
      isValidPersistedClient({
        ...valid,
        clientState: {
          mutations: [],
          queries: [
            { queryHash: "x", queryKey: ["a"], state: {}, dehydratedAt: 1 },
          ],
        },
      }),
    ).toBe(true);
    expect(
      isValidPersistedClient({
        ...valid,
        clientState: {
          mutations: [],
          queries: [{ queryHash: "x", queryKey: ["a"], state: {} }],
        },
      }),
    ).toBe(false);
    expect(
      isValidPersistedClient({
        ...valid,
        clientState: { mutations: [{ state: null }], queries: [] },
      }),
    ).toBe(false);
  });

  test("createQueryPersister drops corrupt or wrong-schema stored payloads on restore", async () => {
    const backing = createMemoryStorage();
    const persister = createQueryPersister(backing);

    backing.setItem(QUERY_CACHE_STORAGE_KEY, "{truncated");
    expect(await persister.restoreClient()).toBeUndefined();

    backing.setItem(
      QUERY_CACHE_STORAGE_KEY,
      JSON.stringify({
        timestamp: 1,
        buster: "x",
        clientState: { mutations: [], queries: "nope" },
      }),
    );
    expect(await persister.restoreClient()).toBeUndefined();

    backing.setItem(
      QUERY_CACHE_STORAGE_KEY,
      JSON.stringify({
        timestamp: 1_700_000_000_000,
        buster: "real-data-only",
        clientState: { mutations: [], queries: [] },
      }),
    );
    expect((await persister.restoreClient())?.buster).toBe("real-data-only");
  });

  test("formatCachedAgeLabel switches units exactly at the minute, hour, and day boundaries", () => {
    const now = 1_700_000_000_000;
    const SECOND = 1000;
    const MINUTE = 60 * SECOND;
    const HOUR = 60 * MINUTE;
    expect(formatCachedAgeLabel(now, now)).toBe("Cached just now");
    expect(formatCachedAgeLabel(now - 59 * SECOND, now)).toBe(
      "Cached just now",
    );
    expect(formatCachedAgeLabel(now - 60 * SECOND, now)).toBe("Cached 1m ago");
    expect(formatCachedAgeLabel(now - 59 * MINUTE, now)).toBe("Cached 59m ago");
    expect(formatCachedAgeLabel(now - 60 * MINUTE, now)).toBe("Cached 1h ago");
    expect(formatCachedAgeLabel(now - (60 * MINUTE - 1), now)).toBe(
      "Cached 59m ago",
    );
    expect(formatCachedAgeLabel(now - 23 * HOUR, now)).toBe("Cached 23h ago");
    expect(formatCachedAgeLabel(now - (24 * HOUR - 1), now)).toBe(
      "Cached 23h ago",
    );
    expect(formatCachedAgeLabel(now - 24 * HOUR, now)).toBe("Cached 1d ago");
  });

  test("formatCachedAgeLabel clamps a future timestamp and rejects invalid ones", () => {
    const now = 1_700_000_000_000;
    // Clock skew: data "from the future" is treated as fresh rather than negative.
    expect(formatCachedAgeLabel(now + 5 * 60_000, now)).toBe("Cached just now");
    expect(formatCachedAgeLabel(Number.NaN, now)).toBe("Cached");
    expect(formatCachedAgeLabel(-1, now)).toBe("Cached");
    expect(formatCachedAgeLabel(Number.POSITIVE_INFINITY, now)).toBe("Cached");
  });

  test("formatCachedAgeLabel formats elapsed cache ages cleanly", () => {
    const now = 1_700_000_000_000;
    expect(formatCachedAgeLabel(0, now)).toBe("Cached");
    expect(formatCachedAgeLabel(now - 20_000, now)).toBe("Cached just now");
    expect(formatCachedAgeLabel(now - 14 * 60_000, now)).toBe("Cached 14m ago");
    expect(formatCachedAgeLabel(now - 3 * 3_600_000, now)).toBe(
      "Cached 3h ago",
    );
    expect(formatCachedAgeLabel(now - 2 * 24 * 3_600_000, now)).toBe(
      "Cached 2d ago",
    );
  });
});

describe("TanStack DB collections", () => {
  test("getCirqueCollections memoizes per QueryClient and isolates across clients", () => {
    const clientA = createCirqueQueryClient();
    const clientB = createCirqueQueryClient();

    const colA1 = getCirqueCollections(clientA);
    const colA2 = getCirqueCollections(clientA);
    const colB = getCirqueCollections(clientB);

    expect(colA1).toBe(colA2);
    expect(colA1.compareResorts).not.toBe(colB.compareResorts);
    expect(colA1.dashboardLeaders).toBeDefined();
    expect(colA1.resortsCatalog).toBeDefined();
  });
});
