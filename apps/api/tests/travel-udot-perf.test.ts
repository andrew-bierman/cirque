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

  test("parses quoted and unquoted UDOT bulletin rows accurately via single-pass CSV fast path", async () => {
    const { getUdotBulletinOrder } = await import("../src/services/travel-udot-parsers");
    const csv = [
      "County,Location Reference,Roadway,MP Start,MP End,Direction,Traction Devices Required,Restriction Type",
      "\"Salt Lake, Summit\",Little Cottonwood Canyon,SR-210,0,14,Up/Down,Yes,4WD or Chains",
      "Salt Lake,Big Cottonwood Canyon,SR-190,0,15,Both,No,None",
    ].join("\n");

    expect(getUdotBulletinOrder(csv, LCC)).toEqual({
      devicesRequired: true,
      type: "4WD or Chains",
      direction: "Up/Down",
    });
    expect(
      getUdotBulletinOrder(csv, {
        id: "big-cottonwood-canyon",
        name: "Big Cottonwood Canyon",
        provider: "udot",
        roadway: "SR-190",
      }),
    ).toEqual({
      devicesRequired: false,
      type: "None",
      direction: "Both",
    });
  });
});
