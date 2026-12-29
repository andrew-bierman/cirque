import { beforeEach, describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import type { FetcherLike } from "../src/pipeline/fetch-types";
import { getOrFetchObservationsWithStatus } from "../src/pipeline/service";
import { clearInMemoryCaches } from "../src/storage/cache";

describe("observations request coalescing", () => {
  beforeEach(() => {
    clearInMemoryCaches();
  });

  it("coalesces concurrent cache misses for the same resort", async () => {
    const alta = getResortBySlug("alta");
    expect(alta).toBeDefined();

    let upstreamCalls = 0;
    const fetchFn: FetcherLike = async () => {
      upstreamCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const [a, b, c] = await Promise.all([
      getOrFetchObservationsWithStatus(alta!, {}, { fetchFn }),
      getOrFetchObservationsWithStatus(alta!, {}, { fetchFn }),
      getOrFetchObservationsWithStatus(alta!, {}, { fetchFn }),
    ]);

    expect(a.observations.resortSlug).toBe("alta");
    expect(b.observations.resortSlug).toBe("alta");
    expect(c.observations.resortSlug).toBe("alta");
    // 1 single batch of upstream station fetches, not 3x duplicate fan-outs
    expect(upstreamCalls).toBeGreaterThanOrEqual(1);
    expect(upstreamCalls).toBeLessThanOrEqual(2);
  });
});
