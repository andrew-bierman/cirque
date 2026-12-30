import { describe, expect, test } from "bun:test";
import {
  type TravelCorridorPayload,
  corridorIdForResort,
  deriveTravelCorridorViewModel,
  hasVerifiedTravelData,
} from "../src/lib/travel-corridor";

function makeCorridorPayload(
  overrides: Partial<TravelCorridorPayload> = {},
): TravelCorridorPayload {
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
    expect(vm.corridorHeading).toBe("SR-210 Little Cottonwood Canyon");
    expect(vm.sourceUrl).toBe("https://udottraffic.utah.gov");
    expect(vm.traction).toEqual({ label: "Traction Law Required", variant: "rose" });
    expect(vm.closure).toEqual({ label: "Directional Hold / Closure", variant: "rose" });
    expect(vm.alertBadge).toEqual({ label: "3 Active Alerts", variant: "rose" });
    expect(vm.showSampledScope).toBe(false);
    expect(vm.observations).toHaveLength(6);
    expect(vm.alerts).toHaveLength(2);
    expect(vm.updatedLabel).not.toBe("Timestamp unavailable");
  });

  test("handles Caltrans sampled checkpoints, deduplicates roadway prefix, and not_required traction", () => {
    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "donner-pass-i80",
          name: "I-80 Donner Summit (Kingvale–Donner Lake)",
          provider: "caltrans",
          roadway: "I-80",
        },
        road: {
          status: "unknown",
          observations: [],
          source: { url: "https://quickmap.dot.ca.gov/", updatedAt: null },
        },
        traction: {
          status: "not_required",
          publishedOrder: null,
          scope: "sampled_checkpoints_only",
          source: { url: "https://quickmap.dot.ca.gov/", updatedAt: "2026-12-19T14:05:00.000Z" },
        },
      }),
    );

    expect(vm.corridorName).toBe("I-80 Donner Summit (Kingvale–Donner Lake)");
    expect(vm.roadway).toBe("I-80");
    expect(vm.corridorHeading).toBe("I-80 Donner Summit (Kingvale–Donner Lake)");
    expect(vm.traction).toEqual({ label: "No Active Traction Order", variant: "glacier" });
    expect(vm.closure).toBeNull();
    expect(vm.alertBadge).toBeNull();
    expect(vm.showSampledScope).toBe(true);
    expect(vm.observations).toEqual([]);
    expect(vm.alerts).toEqual([]);
  });

  test("handles CDOT i-70-vail-pass NWS COZ034 alert-only state and deduplicates I-70 prefix", () => {
    const payload = makeCorridorPayload({
      corridor: {
        id: "i-70-vail-pass",
        name: "I-70 Vail Pass & Eisenhower-Johnson Tunnel",
        provider: "cdot",
        roadway: "I-70",
      },
      road: {
        status: "unknown",
        observations: [],
        source: { url: "https://www.cotrip.org/list/conditions", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      traction: {
        status: "unknown",
        publishedOrder: null,
        source: { url: "https://www.cotrip.org/list/chain-laws", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      closure: {
        status: "unknown",
        events: [],
        source: { url: "https://www.cotrip.org/list/closures", updatedAt: null },
        reason: "no_qualified_keyless_feed",
      },
      alerts: {
        status: "reported",
        items: [
          {
            id: 701,
            message: "Winter Storm Warning for Summit County and Vail Pass",
            updatedAt: "2026-12-19T14:15:00.000Z",
          },
        ],
        source: {
          url: "https://api.weather.gov/alerts/active?zone=COZ034",
          updatedAt: "2026-12-19T14:15:00.000Z",
        },
      },
    });

    expect(hasVerifiedTravelData(payload)).toBe(true);
    const vm = deriveTravelCorridorViewModel(payload);
    expect(vm.corridorHeading).toBe("I-70 Vail Pass & Eisenhower-Johnson Tunnel");
    expect(vm.sourceUrl).toBe("https://www.cotrip.org/list/conditions");
    expect(vm.traction).toBeNull();
    expect(vm.closure).toBeNull();
    expect(vm.alertBadge).toEqual({ label: "Active Weather Alert", variant: "rose" });
    expect(vm.alerts).toHaveLength(1);
    expect(vm.showSampledScope).toBe(false);
  });

  test("handles Donner Pass CAZ072/CAZ133 alert-only state and fails closed when no_active_alerts_reported", () => {
    const alertOnly = makeCorridorPayload({
      corridor: {
        id: "donner-pass-i80",
        name: "I-80 Donner Summit (Kingvale–Donner Lake)",
        provider: "caltrans",
        roadway: "I-80",
      },
      road: {
        status: "unknown",
        observations: [],
        source: { url: "https://quickmap.dot.ca.gov/", updatedAt: null },
      },
      traction: {
        status: "unknown",
        publishedOrder: null,
        scope: "sampled_checkpoints_only",
        source: { url: "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json", updatedAt: null },
      },
      alerts: {
        status: "reported",
        items: [
          {
            id: 801,
            message: "Winter Weather Advisory for Greater Lake Tahoe Area",
            updatedAt: "2026-12-19T14:25:00.000Z",
          },
        ],
        source: {
          url: "https://api.weather.gov/alerts/active?zone=CAZ072,CAZ133",
          updatedAt: "2026-12-19T14:25:00.000Z",
        },
      },
    });

    expect(hasVerifiedTravelData(alertOnly)).toBe(true);
    const vm = deriveTravelCorridorViewModel(alertOnly);
    expect(vm.alertBadge).toEqual({ label: "Active Weather Alert", variant: "rose" });
    expect(vm.showSampledScope).toBe(false);

    const emptyAlerts = makeCorridorPayload({
      corridor: alertOnly.corridor,
      road: alertOnly.road,
      traction: alertOnly.traction,
      alerts: {
        status: "unknown",
        items: [],
        source: {
          url: "https://api.weather.gov/alerts/active?zone=CAZ072,CAZ133",
          updatedAt: null,
        },
        reason: "no_active_alerts_reported",
      },
    });
    expect(hasVerifiedTravelData(emptyAlerts)).toBe(false);
  });

  test("picks freshest valid section timestamp, rejects unsafe sourceUrl, and handles invalid timestamp fallback", () => {
    const freshest = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        road: {
          status: "reported",
          observations: [],
          source: { url: "javascript:alert(1)", updatedAt: "not-a-date" },
        },
        alerts: {
          status: "reported",
          items: [{ id: 1, message: "Blizzard Warning", updatedAt: "2026-12-19T14:30:00.000Z" }],
          source: {
            url: "https://api.weather.gov/alerts/active?zone=UTZ111",
            updatedAt: "2026-12-19T14:30:00.000Z",
          },
        },
      }),
    );
    expect(freshest.sourceUrl).toBeNull();
    expect(freshest.updatedLabel).not.toBe("Timestamp unavailable");

    const invalid = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "i-70-vail-pass",
          name: "I-70 Vail Pass & Eisenhower-Johnson Tunnel",
          provider: "cdot",
          roadway: "I-70",
        },
        checkedAt: "not-a-valid-date",
        road: {
          status: "unknown",
          observations: [],
          source: { url: "https://www.cotrip.org/list/conditions", updatedAt: null },
        },
        closure: {
          status: "closed",
          events: [{ id: 42, scope: "full", direction: "WB", updatedAt: null }],
          source: { url: "https://www.cotrip.org/list/closures", updatedAt: null },
        },
      }),
    );

    expect(invalid.corridorHeading).toBe("I-70 Vail Pass & Eisenhower-Johnson Tunnel");
    expect(invalid.closure).toEqual({ label: "Road Closed", variant: "rose" });
    expect(invalid.updatedLabel).toBe("Timestamp unavailable");
  });

  test("maps mt-superior to LCC, surfaces published traction order, fresh checkpoints, and closure details", () => {
    expect(corridorIdForResort("mt-superior")).toBe("little-cottonwood-canyon");

    const vm = deriveTravelCorridorViewModel(
      makeCorridorPayload({
        corridor: {
          id: "donner-pass-i80",
          name: "I-80 Donner Summit (Kingvale–Donner Lake)",
          provider: "caltrans",
          roadway: "I-80",
        },
        traction: {
          status: "required",
          publishedOrder: { devicesRequired: true, type: "chains_or_4wd", direction: "EB" },
          scope: "sampled_checkpoints_only",
          checkpoints: [
            {
              id: "cp-stale",
              name: "Nyack",
              direction: "EB",
              milepost: 155,
              code: "R-2",
              updatedAt: "2026-12-19T10:00:00.000Z",
              statusChangedAt: null,
              fresh: false,
            },
            {
              id: "cp-truckee",
              name: "Truckee",
              direction: "WB",
              milepost: 185,
              code: "R-0",
              updatedAt: "2026-12-19T14:00:00.000Z",
              statusChangedAt: null,
              fresh: true,
            },
            {
              id: "cp-kingvale",
              name: "Kingvale",
              direction: "EB",
              milepost: 165,
              code: "R-2",
              updatedAt: "2026-12-19T14:05:00.000Z",
              statusChangedAt: null,
              fresh: true,
            },
          ],
          source: { url: "https://quickmap.dot.ca.gov/", updatedAt: "2026-12-19T14:05:00.000Z" },
        },
        closure: {
          status: "directional",
          events: [{ id: 12, scope: "directional", direction: "EB", updatedAt: "2026-12-19T14:02:00.000Z" }],
          source: { url: "https://quickmap.dot.ca.gov/", updatedAt: "2026-12-19T14:02:00.000Z" },
        },
      }),
    );

    expect(vm.publishedOrderSummary).toBe("Chains or 4WD · EB");
    expect(vm.checkpoints).toEqual([
      {
        id: "cp-kingvale",
        name: "Kingvale",
        direction: "EB",
        milepost: 165,
        code: "R-2",
        isActiveRestriction: true,
      },
      {
        id: "cp-truckee",
        name: "Truckee",
        direction: "WB",
        milepost: 185,
        code: "R-0",
        isActiveRestriction: false,
      },
    ]);
    expect(vm.closureDetails).toEqual(["Directional closure · EB"]);
    expect(vm.hasHazard).toBe(true);
  });

  test("guards prototype properties in corridorIdForResort", () => {
    expect(corridorIdForResort("toString")).toBeNull();
    expect(corridorIdForResort("constructor")).toBeNull();
    expect(corridorIdForResort("__proto__")).toBeNull();
  });
});
