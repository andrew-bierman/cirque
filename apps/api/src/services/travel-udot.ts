import type { FetcherLike } from "../pipeline/fetch-types";
import { createScopedTtlCache } from "../routes/runtime";
import type { Env } from "../types";
import {
  fetchQualifiedFeaturesJson,
  isNwsSnapshotFresh,
  putTravelR2Text,
  readTravelR2Snapshot,
  refreshNwsZoneAlertsSnapshot,
} from "./travel-nws";
import type { TravelProvider, TravelResult } from "./travel-status";
import {
  type ParsedUdotTravelTimes,
  getUdotBulletinOrder,
  isEventsSnapshotFresh,
  parseNwsUtz111Alerts,
  parseUdotTrafficEvents,
  parseUdotTravelTimes,
} from "./travel-udot-parsers";

export {
  isEventsSnapshotFresh,
  parseNwsUtz111Alerts,
  parseUdotTrafficEvents,
  parseUdotTravelTimes,
} from "./travel-udot-parsers";

const TRAFFIC = "https://www.udottraffic.utah.gov";
export const UDOT_CANYON_NOTICES =
  "https://cottonwoodcanyons.udot.utah.gov/road-information/";
// Embedded by UDOT's official /roadrestrictions page. No upstream row timestamps.
export const UDOT_TRACTION_CSV =
  "https://docs.google.com/spreadsheets/d/1JjdTh7ahRjev_j_sgNoU6T9eQFqbvjcQKRvXPZBZ6rc/pub?output=csv";

const UDOT_EVENTS_WHERE = [
  ...[
    "SR-210",
    "SR 210",
    "SR210",
    "SR-190",
    "SR 190",
    "SR190",
    "COTTONWOOD",
  ].map((term) => `UPPER(RoadwayName) LIKE '%${term}%'`),
  ...[
    "SR-210",
    "SR 210",
    "SR210",
    "SR-190",
    "SR 190",
    "SR190",
    "COTTONWOOD",
    "ALTA",
    "SNOWBIRD",
    "BRIGHTON",
    "SOLITUDE",
  ].flatMap((term) => [
    `UPPER(Location) LIKE '%${term}%'`,
    `UPPER(Description) LIKE '%${term}%'`,
  ]),
].join(" OR ");

export const UDOT_RTR_FEED =
  "https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Roads_To_Recreation_Data_Public_View/FeatureServer/0/query?where=CANYON%20IN%20(%27Little%20Cottonwood%20Canyon%27,%27Big%20Cottonwood%20Canyon%27)&outFields=OBJECTID_1,Route_Name,CANYON,DIRECTION,Current_Travel_Time__min_,Free_Flow_Travel_Time__min_,Delay_Factor,Distance__miles_,LATEST_LOCAL_DATETIME&returnGeometry=false&f=json";
export const UDOT_EVENTS_FEED = `https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Traffic_Events_View/FeatureServer/0/query?where=${encodeURIComponent(UDOT_EVENTS_WHERE)}&outFields=OBJECTID,County,Description,Direction,EventCategory,EventSubType,Reason,IsFullClosure,LaneImpact,LastUpdated,Location,RoadwayName,Severity,SourceId,StartTime,EndTime&returnGeometry=false&f=json`;
export const NWS_UTZ111_ALERTS_FEED =
  "https://api.weather.gov/alerts/active?zone=UTZ111";

export const UDOT_RTR_SNAPSHOT = "travel/udot/cottonwood-travel-times.json";
export const UDOT_EVENTS_SNAPSHOT = "travel/udot/traffic-events.json";
export const UDOT_NWS_SNAPSHOT = "travel/udot/nws-utz111-alerts.json";

const BULLETIN_CACHE_MS = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

async function refreshSingleUdotFeed(
  env: Env,
  feedUrl: string,
  snapshotKey: string,
  fetcher: FetcherLike,
): Promise<unknown> {
  const res = await fetchQualifiedFeaturesJson(fetcher, feedUrl);
  if (!res) return null;
  await putTravelR2Text(env, snapshotKey, res.rawText);
  return res.payload;
}

export async function refreshUdotTravelSnapshots(
  env: Env,
  fetcher: FetcherLike = (input, init) => fetch(input, init),
): Promise<{ rtr: unknown; events: unknown; nws: unknown }> {
  const [rtr, events, nws] = await Promise.all([
    refreshSingleUdotFeed(env, UDOT_RTR_FEED, UDOT_RTR_SNAPSHOT, fetcher),
    refreshSingleUdotFeed(env, UDOT_EVENTS_FEED, UDOT_EVENTS_SNAPSHOT, fetcher),
    refreshNwsZoneAlertsSnapshot(env, NWS_UTZ111_ALERTS_FEED, UDOT_NWS_SNAPSHOT, fetcher),
  ]);

  return { rtr, events, nws };
}

export function createUdotProvider(
  fetcher: FetcherLike,
  clock = Date.now,
): TravelProvider {
  const readCachedBulletin = createScopedTtlCache<string | null>(
    BULLETIN_CACHE_MS,
  );
  const readCachedRtrRefresh = createScopedTtlCache<unknown>(BULLETIN_CACHE_MS, {
    isEmpty: (value) => value === null,
  });
  const readCachedEventsRefresh = createScopedTtlCache<unknown>(BULLETIN_CACHE_MS, {
    isEmpty: (value) => value === null,
  });
  const readCachedNwsRefresh = createScopedTtlCache<unknown>(BULLETIN_CACHE_MS, {
    isEmpty: (value) => value === null,
  });

  async function loadBulletin(): Promise<string | null> {
    try {
      const response = await fetcher(UDOT_TRACTION_CSV, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      return await response.text();
    } catch {
      return null;
    }
  }

  return {
    async read(corridor, env) {
      const now = clock();
      const canary =
        env.ENVIRONMENT === "development" &&
        env.UDOT_BULLETIN_CANARY === "true";
      const csv = canary ? await readCachedBulletin(now, loadBulletin) : null;
      const canaryOrder = csv === null ? null : getUdotBulletinOrder(csv, corridor);

      let rtrPayload: unknown = null;
      let eventsPayload: unknown = null;
      let nwsPayload: unknown = null;
      let cachedRtr: ParsedUdotTravelTimes | null = null;

      if (env.FORECAST_BUCKET) {
        const [rtrSnap, eventsSnap, nwsSnap] = await Promise.all([
          readTravelR2Snapshot(env, UDOT_RTR_SNAPSHOT),
          readTravelR2Snapshot(env, UDOT_EVENTS_SNAPSHOT),
          readTravelR2Snapshot(env, UDOT_NWS_SNAPSHOT),
        ]);
        rtrPayload = rtrSnap.payload;
        eventsPayload = eventsSnap.payload;
        nwsPayload = nwsSnap.payload;

        const initialRtr = parseUdotTravelTimes(rtrPayload, corridor, now);
        const eventsFresh = isEventsSnapshotFresh(
          eventsPayload,
          eventsSnap.uploadedMs,
          now,
        );
        const nwsFresh = isNwsSnapshotFresh(
          nwsPayload,
          nwsSnap.uploadedMs,
          now,
        );
        const needRtr = !initialRtr.hasFreshRows;
        const needEvents = !eventsFresh;
        const needNws = !nwsFresh;
        if (
          (needRtr || needEvents || needNws) &&
          typeof env.FORECAST_BUCKET.put === "function"
        ) {
          const [refreshedRtr, refreshedEvents, refreshedNws] = await Promise.all([
            needRtr
              ? readCachedRtrRefresh(now, () =>
                  refreshSingleUdotFeed(env, UDOT_RTR_FEED, UDOT_RTR_SNAPSHOT, fetcher),
                )
              : Promise.resolve(null),
            needEvents
              ? readCachedEventsRefresh(now, () =>
                  refreshSingleUdotFeed(env, UDOT_EVENTS_FEED, UDOT_EVENTS_SNAPSHOT, fetcher),
                )
              : Promise.resolve(null),
            needNws
              ? readCachedNwsRefresh(now, () =>
                  refreshNwsZoneAlertsSnapshot(
                    env,
                    NWS_UTZ111_ALERTS_FEED,
                    UDOT_NWS_SNAPSHOT,
                    fetcher,
                  ),
                )
              : Promise.resolve(null),
          ]);
          if (refreshedRtr !== null) {
            rtrPayload = refreshedRtr;
          } else {
            cachedRtr = initialRtr;
          }
          if (refreshedEvents !== null) eventsPayload = refreshedEvents;
          if (refreshedNws !== null) nwsPayload = refreshedNws;
        } else {
          // Warm cache hit: reuse initialRtr directly instead of re-parsing the same payload twice.
          cachedRtr = initialRtr;
        }
      }

      const rtr = cachedRtr ?? parseUdotTravelTimes(rtrPayload, corridor, now);
      const events = parseUdotTrafficEvents(eventsPayload, corridor, now);
      const nws = parseNwsUtz111Alerts(nwsPayload, now);

      const road: TravelResult["road"] = rtr.hasFreshRows
        ? {
            status: "reported",
            observations: rtr.observations,
            source: {
              url: UDOT_CANYON_NOTICES,
              updatedAt: rtr.latestUpdatedAt,
            },
          }
        : {
            status: "unknown",
            observations: [],
            source: { url: `${TRAFFIC}/roadconditions`, updatedAt: null },
            reason: !env.FORECAST_BUCKET
              ? "no_qualified_keyless_feed"
              : rtr.hasPayload
                ? "stale_or_unverifiable_snapshot"
                : "no_qualified_snapshot_or_match",
          };

      const hasFullClosure = events.closures.some(
        (c) => c.scope === "both_directions" || c.scope === "unknown",
      );
      const closure: TravelResult["closure"] =
        events.closures.length > 0
          ? {
              status: hasFullClosure ? "closed" : "directional",
              events: events.closures,
              source: {
                url: UDOT_CANYON_NOTICES,
                updatedAt: events.closureUpdatedAt,
              },
            }
          : {
              status: "unknown",
              events: [],
              source: { url: UDOT_CANYON_NOTICES, updatedAt: null },
              reason: events.hasPayload
                ? "no_active_closure_reported"
                : "no_qualified_keyless_feed",
            };

      let combinedAlerts: TravelResult["alerts"]["items"];
      if (events.alerts.length === 0) {
        combinedAlerts = nws.items;
      } else if (nws.items.length === 0) {
        combinedAlerts =
          events.alerts.length <= 1
            ? events.alerts
            : [...events.alerts].sort((a, b) =>
                a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : 0,
              );
      } else {
        combinedAlerts = [...events.alerts, ...nws.items].sort((a, b) =>
          a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : 0,
        );
      }
      const latestAlertAt = combinedAlerts[0]?.updatedAt ?? null;
      const alerts: TravelResult["alerts"] =
        combinedAlerts.length > 0
          ? {
              status: "reported",
              items: combinedAlerts,
              source: {
                url:
                  events.alerts.length > 0
                    ? UDOT_CANYON_NOTICES
                    : NWS_UTZ111_ALERTS_FEED,
                updatedAt: latestAlertAt,
              },
            }
          : {
              status: "unknown",
              items: [],
              source: { url: UDOT_CANYON_NOTICES, updatedAt: null },
              reason:
                events.hasPayload || nwsPayload !== null
                  ? "no_active_alerts_reported"
                  : "no_qualified_keyless_feed",
            };

      const traction: TravelResult["traction"] =
        events.tractionOrder !== null
          ? {
              status: "required",
              publishedOrder: events.tractionOrder,
              source: {
                url: UDOT_CANYON_NOTICES,
                updatedAt: events.tractionUpdatedAt,
              },
            }
          : {
              status: "unknown",
              publishedOrder: canaryOrder,
              source: { url: `${TRAFFIC}/roadrestrictions`, updatedAt: null },
              reason: !canary
                ? "no_qualified_timestamped_bulletin"
                : csv === null
                  ? "feed_unavailable"
                  : canaryOrder
                    ? "source_timestamp_not_published"
                    : "no_unambiguous_match",
            };

      return {
        corridor,
        checkedAt: iso(now),
        road,
        traction,
        closure,
        alerts,
      };
    },
  };
}
