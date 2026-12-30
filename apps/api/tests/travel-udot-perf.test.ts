import { describe, expect, test } from "bun:test";
import { parseUdotTrafficEvents, parseUdotTravelTimes } from "../src/services/travel-udot";
import type { Corridor } from "../src/services/travel-status";

const LCC: Corridor = {
  id: "little-cottonwood-canyon",
  name: "Little Cottonwood Canyon",
  provider: "udot",
  roadway: "SR-210",
};

describe("travel-udot modular parsers", () => {
  test("fails closed immediately on duplicate OBJECTID_1 in travel times", () => {
    const now = Date.parse("2026-12-29T15:00:00Z");
    const payload = {
      features: [
        {
          attributes: {
            OBJECTID_1: 7,
            CANYON: "Little Cottonwood Canyon",
            Route_Name: "SR-210",
            DIRECTION: "Up",
            Current_Travel_Time__min_: 22,
            Free_Flow_Travel_Time__min_: 14,
            LATEST_LOCAL_DATETIME: now - 60_000,
          },
        },
        {
          attributes: {
            OBJECTID_1: 7,
            CANYON: "Little Cottonwood Canyon",
            Route_Name: "SR-210",
            DIRECTION: "Down",
            Current_Travel_Time__min_: 16,
            Free_Flow_Travel_Time__min_: 14,
            LATEST_LOCAL_DATETIME: now - 60_000,
          },
        },
      ],
    };

    const result = parseUdotTravelTimes(payload, LCC, now);
    expect(result.hasPayload).toBe(true);
    expect(result.hasFreshRows).toBe(false);
    expect(result.observations).toEqual([]);
  });

  test("fails closed immediately on duplicate OBJECTID in traffic events", () => {
    const now = Date.parse("2026-12-29T15:00:00Z");
    const payload = {
      features: [
        {
          attributes: {
            OBJECTID: 42,
            RoadwayName: "SR-210",
            Location: "Little Cottonwood",
            Description: "Avalanche control closure",
            IsFullClosure: 1,
            LastUpdated: "12/29/2026 02:30 PM",
          },
        },
        {
          attributes: {
            OBJECTID: 42,
            RoadwayName: "SR-210",
            Location: "Little Cottonwood",
            Description: "Traction law active",
            IsFullClosure: 0,
            LastUpdated: "12/29/2026 02:35 PM",
          },
        },
      ],
    };

    const result = parseUdotTrafficEvents(payload, LCC, now);
    expect(result.hasPayload).toBe(true);
    expect(result.closures).toEqual([]);
    expect(result.alerts).toEqual([]);
  });
});
