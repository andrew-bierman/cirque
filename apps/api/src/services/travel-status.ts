import type { Corridor, TravelResult } from "@cirque/contracts";
import type { Env } from "../types";
export { createUdotProvider } from "./travel-udot";
export type { Corridor, TravelResult } from "@cirque/contracts";

export const corridors: readonly Corridor[] = [
  {
    id: "donner-pass-i80",
    name: "I-80 Donner Summit (Kingvale–Donner Lake)",
    provider: "caltrans",
    roadway: "I-80",
  },
  {
    id: "little-cottonwood-canyon",
    name: "Little Cottonwood Canyon",
    provider: "udot",
    roadway: "SR-210",
  },
  {
    id: "big-cottonwood-canyon",
    name: "Big Cottonwood Canyon",
    provider: "udot",
    roadway: "SR-190",
  },
  {
    id: "i-70-vail-pass",
    name: "I-70 Vail Pass & Eisenhower-Johnson Tunnel",
    provider: "cdot",
    roadway: "I-70",
  },
];

export interface TravelProvider {
  read(corridor: Corridor, env: Env): Promise<TravelResult>;
}

const COTRIP = "https://www.cotrip.org";

export function createCdotProvider(clock = Date.now): TravelProvider {
  return {
    async read(corridor) {
      const now = clock();
      const reason = "no_qualified_keyless_feed";
      return {
        corridor,
        checkedAt: new Date(now).toISOString(),
        road: {
          status: "unknown",
          observations: [],
          source: { url: `${COTRIP}/list/conditions`, updatedAt: null },
          reason,
        },
        traction: {
          status: "unknown",
          publishedOrder: null,
          source: { url: `${COTRIP}/list/chain-laws`, updatedAt: null },
          reason,
        },
        closure: {
          status: "unknown",
          events: [],
          source: { url: `${COTRIP}/list/closures`, updatedAt: null },
          reason,
        },
        alerts: {
          status: "unknown",
          items: [],
          source: { url: `${COTRIP}/list/alerts`, updatedAt: null },
          reason,
        },
      };
    },
  };
}
