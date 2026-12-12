import { describe, expect, test } from "bun:test";
import { getCirqueCollections } from "@/lib/collections";
import {
  QUERY_CACHE_MAX_AGE_MS,
  QUERY_CACHE_STORAGE_KEY,
  type SyncStorageLike,
  createCirqueQueryClient,
  createQueryPersister,
  createSafeLocalStorage,
  formatCachedAgeLabel,
} from "@/lib/query-persistence";

function createMemoryStorage(options?: { throwOnSet?: boolean }): SyncStorageLike {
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

    const quotaStorage = createSafeLocalStorage(createMemoryStorage({ throwOnSet: true }));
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
    // Allow throttled persister to flush if needed, or check immediate/restored value.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(backing.getItem(QUERY_CACHE_STORAGE_KEY)).not.toBeNull();
    const restored = await persister.restoreClient();
    expect(restored?.timestamp).toBe(sampleClient.timestamp);
  });

  test("formatCachedAgeLabel formats elapsed cache ages cleanly", () => {
    const now = 1_700_000_000_000;
    expect(formatCachedAgeLabel(0, now)).toBe("Cached");
    expect(formatCachedAgeLabel(now - 20_000, now)).toBe("Cached just now");
    expect(formatCachedAgeLabel(now - 14 * 60_000, now)).toBe("Cached 14m ago");
    expect(formatCachedAgeLabel(now - 3 * 3_600_000, now)).toBe("Cached 3h ago");
    expect(formatCachedAgeLabel(now - 2 * 24 * 3_600_000, now)).toBe("Cached 2d ago");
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
