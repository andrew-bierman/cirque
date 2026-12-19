import { describe, expect, test } from "bun:test";
import type { TravelCorridorResponse } from "../src/lib/api";
import {
  corridorIdForResort,
  deriveTravelCorridorViewModel,
  hasVerifiedTravelData,
} from "../src/lib/travel-corridor";

function makeCorridorPayload(
  overrides: Partial<TravelCorridorResponse> = {},
): TravelCorridorResponse {
  return {
    corridor: {
      id: "little-cottonwood-canyon",
      name: "Little Cottonwood Canyon",
      provider: "udot",
      roadway: "SR-210",
    },
    checkedAt: "2026-12-19T14:00:00.000Z",
    road: {
      status: "unknown",
      observations: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    traction: {
      status: "unknown",
      publishedOrder: null,
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    closure: {
      status: "unknown",
      events: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    alerts: {
      status: "unknown",
      items: [],
      source: { url: "https://udottraffic.utah.gov", updatedAt: null },
    },
    ...overrides,
  };
}

describe("corridorIdForResort", () => {
  test("maps UDOT and Caltrans resorts and returns null for unmapped resorts", () => {
    expect(corridorIdForResort("alta")).toBe("little-cottonwood-canyon");
    expect(corridorIdForResort("snowbird")).toBe("little-cottonwood-canyon");
    expect(corridorIdForResort("brighton")).toBe("big-cottonwood-canyon");
    expect(corridorIdForResort("solitude")).toBe("big-cottonwood-canyon");
    expect(corridorIdForResort("palisades-tahoe")).toBe("donner-pass-i80");
    expect(corridorIdForResort("jackson-hole")).toBeNull();
    expect(corridorIdForResort("vail")).toBeNull();
  });
});

describe("hasVerifiedTravelData", () => {
  test("returns false for completely unknown or empty reported payloads", () => {
    expect(hasVerifiedTravelData(makeCorridorPayload())).toBe(false);

    const emptyReported = makeCorridorPayload({
      road: {
        status: "reported",
        observations: [],
        source: { url: "https://udottraffic.utah.gov", updatedAt: null },
      },
      alerts: {
        status: "reported",
        items: [],
        source: { url: "https://udottraffic.utah.gov", updatedAt: null },
      },
    });
    expect(hasVerifiedTravelData(emptyReported)).toBe(false);
  });

  test("returns true when any of road, traction, closure, or alerts has verified data", () => {
    expect(
      hasVerifiedTravelData(
        makeCorridorPayload({
          road: {
            status: "reported",
            observations: [
              {
                segment: "SR-210 Mouth to Alta",
                condition: "Snow packed",
                weather: "Snowing",
                restriction: "Traction law",
                updatedAt: "2026-12-19T13:55:00.000Z",
              },
            ],
            source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:55:00.000Z" },
          },
        }),
      ),
    ).toBe(true);

    expect(
      hasVerifiedTravelData(
        makeCorridorPayload({
          traction: {
            status: "required",
            publishedOrder: { devicesRequired: true, type: "chains_or_4wd", direction: "EB" },
            source: { url: "https://quickmap.dot.ca.gov", updatedAt: "2026-12-19T13:50:00.000Z" },
          },
        }),
      ),
    ).toBe(true);

    expect(
      hasVerifiedTravelData(
        makeCorridorPayload({
          closure: {
            status: "closed",
            events: [{ id: 1, scope: "full", direction: null, updatedAt: "2026-12-19T13:45:00.000Z" }],
            source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:45:00.000Z" },
          },
        }),
      ),
    ).toBe(true);

    expect(
      hasVerifiedTravelData(
        makeCorridorPayload({
          alerts: {
            status: "reported",
            items: [{ id: 9, message: "Avalanche control 06:00-08:00", updatedAt: "2026-12-19T13:40:00.000Z" }],
            source: { url: "https://www.cotrip.org", updatedAt: "2026-12-19T13:40:00.000Z" },
          },
        }),
      ),
    ).toBe(true);
  });
});

describe("deriveTravelCorridorViewModel", () => {
  test("derives UDOT badges, observations (capped at 6), and alerts (capped at 2)", () => {
    const observations = Array.from({ length: 8 }, (_, idx) => ({
      segment: `Segment ${idx + 1}`,
      condition: "Icy",
      weather: "Snow",
      restriction: idx === 0 ? "4WD/Chains" : null,
      updatedAt: "2026-12-19T13:50:00.000Z",
    }));
    const alerts = [
      { id: 1, message: "Alert 1", updatedAt: "2026-12-19T13:45:00.000Z" },
      { id: 2, message: "Alert 2", updatedAt: "2026-12-19T13:46:00.000Z" },
      { id: 3, message: "Alert 3", updatedAt: "2026-12-19T13:47:00.000Z" },
    ];

    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        road: {
          status: "reported",
          observations,
          source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:50:00.000Z" },
        },
        traction: {
          status: "required",
          publishedOrder: { devicesRequired: true, type: "4wd_or_snow_tires", direction: "both" },
          source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:50:00.000Z" },
        },
        closure: {
          status: "directional",
          events: [{ id: 10, scope: "lane", direction: "uphill", updatedAt: "2026-12-19T13:49:00.000Z" }],
          source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:49:00.000Z" },
        },
        alerts: {
          status: "reported",
          items: alerts,
          source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:48:00.000Z" },
        },
      }),
    );

    expect(vm.corridorName).toBe("Little Cottonwood Canyon");
    expect(vm.roadway).toBe("SR-210");
    expect(vm.sourceUrl).toBe("https://udottraffic.utah.gov");
    expect(vm.traction).toEqual({ label: "Traction Law Required", variant: "rose" });
    expect(vm.closure).toEqual({ label: "Directional Hold / Closure", variant: "rose" });
    expect(vm.showSampledScope).toBe(false);
    expect(vm.observations).toHaveLength(6);
    expect(vm.alerts).toHaveLength(2);
    expect(vm.updatedLabel).not.toBe("Timestamp unavailable");
  });

  test("handles Caltrans sampled checkpoints and not_required traction", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "donner-pass-i80",
          name: "Donner Pass",
          provider: "caltrans",
          roadway: "I-80",
        },
        road: {
          status: "unknown",
          observations: [],
          source: { url: "https://quickmap.dot.ca.gov", updatedAt: null },
        },
        traction: {
          status: "not_required",
          publishedOrder: null,
          scope: "sampled_checkpoints_only",
          source: { url: "https://quickmap.dot.ca.gov", updatedAt: "2026-12-19T14:05:00.000Z" },
        },
      }),
    );

    expect(vm.corridorName).toBe("Donner Pass");
    expect(vm.roadway).toBe("I-80");
    expect(vm.traction).toEqual({ label: "No Active Traction Order", variant: "glacier" });
    expect(vm.closure).toBeNull();
    expect(vm.showSampledScope).toBe(true);
    expect(vm.observations).toEqual([]);
    expect(vm.alerts).toEqual([]);
  });

  test("handles CDOT closed corridor and invalid timestamp fallback", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "i70-eisenhower",
          name: "Eisenhower Tunnel",
          provider: "cdot",
          roadway: "I-70",
        },
        checkedAt: "not-a-valid-date",
        road: {
          status: "unknown",
          observations: [],
          source: { url: "https://www.cotrip.org", updatedAt: null },
        },
        closure: {
          status: "closed",
          events: [{ id: 42, scope: "full", direction: "WB", updatedAt: null }],
          source: { url: "https://www.cotrip.org", updatedAt: null },
        },
      }),
    );

    expect(vm.corridorName).toBe("Eisenhower Tunnel");
    expect(vm.roadway).toBe("I-70");
    expect(vm.closure).toEqual({ label: "Road Closed", variant: "rose" });
    expect(vm.updatedLabel).toBe("Timestamp unavailable");
  });
});
