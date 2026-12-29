import type { Corridor, TravelResult } from "@cirque/contracts";
import type { FetcherLike } from "../pipeline/fetch-types";
import { createScopedTtlCache } from "../routes/runtime";
import type { Env } from "../types";
import {
  isNwsSnapshotFresh,
  parseNwsZoneAlerts,
  readTravelR2Snapshot,
  refreshNwsZoneAlertsSnapshot,
} from "./travel-nws";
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
const CDOT_NWS_REFRESH_COALESCE_MS = 60_000;

/**
 * NOAA/NWS public-domain forecast zone covering both Vail Pass (39.5303, -106.2170)
 * and Eisenhower-Johnson Memorial Tunnel (39.6805, -105.9154).
 */
export const NWS_COZ034_ALERTS_FEED =
  "https://api.weather.gov/alerts/active?zone=COZ034";
export const CDOT_NWS_SNAPSHOT = "travel/cdot/nws-coz034-alerts.json";

export async function refreshCdotNwsSnapshot(
  env: Env,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<unknown> {
  return refreshNwsZoneAlertsSnapshot(
    env,
    NWS_COZ034_ALERTS_FEED,
    CDOT_NWS_SNAPSHOT,
    fetcher,
  );
}

export function createCdotProvider(
  fetcher: FetcherLike = (input, init) => fetch(input, init),
  clock = Date.now,
): TravelProvider {
  const readCachedRefresh = createScopedTtlCache<unknown>(
    CDOT_NWS_REFRESH_COALESCE_MS,
    { isEmpty: (value) => value === null },
  );

  return {
    async read(corridor, env) {
      const now = clock();
      const reason = "no_qualified_keyless_feed";

      let nwsPayload: unknown = null;
      if (env.FORECAST_BUCKET) {
        const snap = await readTravelR2Snapshot(env, CDOT_NWS_SNAPSHOT);
        nwsPayload = snap.payload;
        if (
          !isNwsSnapshotFresh(nwsPayload, snap.uploadedMs, now) &&
          typeof env.FORECAST_BUCKET.put === "function"
        ) {
          const refreshed = await readCachedRefresh(now, () =>
            refreshCdotNwsSnapshot(env, fetcher),
          );
          if (refreshed !== null) nwsPayload = refreshed;
        }
      }

      const nws = parseNwsZoneAlerts(nwsPayload, now);
      const alerts: TravelResult["alerts"] =
        nws.items.length > 0
          ? {
              status: "reported",
              items: nws.items,
              source: {
                url: NWS_COZ034_ALERTS_FEED,
                updatedAt: nws.latestUpdatedAt,
              },
            }
          : {
              status: "unknown",
              items: [],
              source: {
                url:
                  nwsPayload !== null
                    ? NWS_COZ034_ALERTS_FEED
                    : `${COTRIP}/list/alerts`,
                updatedAt: null,
              },
              reason:
                nwsPayload !== null ? "no_active_alerts_reported" : reason,
            };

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
        alerts,
      };
    },
  };
}
