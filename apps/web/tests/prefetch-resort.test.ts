import { describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import {
  RESORT_PREFETCH_COOLDOWN_MS,
  RESORT_PREFETCH_STALE_TIME_MS,
  prefetchResortForecast,
} from "../src/lib/prefetch-resort";

function createFakeQueryClient() {
  const calls: Array<{ queryKey: unknown[]; staleTime?: number }> = [];
  const client = {
    prefetchQuery: async (opts: { queryKey: unknown[]; staleTime?: number }) => {
      calls.push({ queryKey: opts.queryKey, staleTime: opts.staleTime });
    },
  } as unknown as QueryClient;
  return { client, calls };
}

describe("prefetchResortForecast", () => {
  test("prefetches forecast, observations, and alerts with 10m staleTime and enforces 60s cooldown", () => {
    const { client, calls } = createFakeQueryClient();

    expect(prefetchResortForecast(client, "alta", { now: 1_000, isOnline: true })).toBe(true);
    expect(calls).toEqual([
      { queryKey: ["forecast", "alta"], staleTime: RESORT_PREFETCH_STALE_TIME_MS },
      { queryKey: ["observations", "alta"], staleTime: RESORT_PREFETCH_STALE_TIME_MS },
      { queryKey: ["alerts", "alta"], staleTime: RESORT_PREFETCH_STALE_TIME_MS },
    ]);

    // Repeat hover within cooldown does not fire redundant prefetches.
    expect(
      prefetchResortForecast(client, "alta", {
        now: 1_000 + RESORT_PREFETCH_COOLDOWN_MS - 1,
        isOnline: true,
      }),
    ).toBe(false);
    expect(calls).toHaveLength(3);

    // After cooldown expires, prefetch runs again.
    expect(
      prefetchResortForecast(client, "alta", {
        now: 1_000 + RESORT_PREFETCH_COOLDOWN_MS,
        isOnline: true,
      }),
    ).toBe(true);
    expect(calls).toHaveLength(6);
  });

  test("skips prefetch when offline or when slug is blank", () => {
    const { client, calls } = createFakeQueryClient();

    expect(prefetchResortForecast(client, "alta", { now: 5_000, isOnline: false })).toBe(false);
    expect(prefetchResortForecast(client, "   ", { now: 5_000, isOnline: true })).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("isolates cooldown state per QueryClient and supports forecast-only mode", () => {
    const a = createFakeQueryClient();
    const b = createFakeQueryClient();

    expect(
      prefetchResortForecast(a.client, "snowbird", {
        now: 10_000,
        isOnline: true,
        includeSecondary: false,
      }),
    ).toBe(true);
    expect(a.calls).toEqual([
      { queryKey: ["forecast", "snowbird"], staleTime: RESORT_PREFETCH_STALE_TIME_MS },
    ]);

    expect(
      prefetchResortForecast(b.client, "snowbird", {
        now: 10_000,
        isOnline: true,
        includeSecondary: false,
      }),
    ).toBe(true);
    expect(b.calls).toHaveLength(1);
  });
});
