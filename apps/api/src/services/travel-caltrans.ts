import type { FetcherLike } from "../pipeline/fetch-types";
import type { TravelProvider, TravelResult } from "./travel-status";

export const CALTRANS_CHAIN_FEED = "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json";
export const CALTRANS_CHAIN_SNAPSHOT = "travel/caltrans/d3-chain-controls.json";
const QUICKMAP = "https://quickmap.dot.ca.gov/";
const FRESH_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
// Exact Caltrans indexes: the two named checkpoints, in both directions.
// Alternate equipment and roads elsewhere in District 3 are out of scope.
const CHECKPOINTS = new Map([
  ["3-PLA-80-69.01-W-202", { direction: "West", milepost: 170.37, name: "Kingvale" }],
  ["3-PLA-80-69.22-E-190", { direction: "East", milepost: 170.57, name: "Kingvale" }],
  ["3-NEV-80-R009.68L-W-201", { direction: "West", milepost: 180.95, name: "Donner Lake Interchange" }],
  ["3-NEV-80-R009R-E-191", { direction: "East", milepost: 180.12, name: "Donner Lake Interchange" }],
]);
const pt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Los_Angeles", dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
});
const iso = (ms: number) => new Date(ms).toISOString();
type Row = Record<string, unknown>;
const object = (v: unknown): Row | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Row : undefined;

function timestamp(row: Row | undefined, dateName: string, timeName: string): number | null {
  const date = row?.[dateName], time = row?.[timeName];
  if (typeof date !== "string" || typeof time !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return null;
  const wallTime = date + " " + time;
  const matches = ["-07:00", "-08:00"].map(zone => Date.parse(date + "T" + time + zone))
    .filter(ms => Number.isFinite(ms) && pt.format(new Date(ms)).replace(/[,\u00a0]/g, " ").replace(/ +/g, " ") === wallTime);
  // Fall-back duplicated times and impossible DST times stay unknown.
  return matches.length === 1 ? matches[0]! : null;
}

export function parseCaltransCheckpoints(payload: unknown, now: number) {
  const rows = object(payload)?.data;
  if (!Array.isArray(rows)) return null;
  const byId = new Map<string, Row[]>();
  for (const wrapper of rows) {
    const row = object(object(wrapper)?.cc);
    const id = row?.index;
    if (!row || typeof id !== "string" || !CHECKPOINTS.has(id)) continue;
    byId.set(id, [...(byId.get(id) ?? []), row]);
  }
  return [...CHECKPOINTS].flatMap(([id, point]) => {
    const matches = byId.get(id);
    const row = matches?.length === 1 ? matches[0] : undefined;
    const loc = object(row?.location);
    const statusData = object(row?.statusData);
    if (loc?.district !== "3" && loc?.district !== 3 || loc?.route !== "I-80" ||
        loc.direction !== point.direction || Number(loc.milepost) !== point.milepost || row?.inService !== "true") return [];
    const code = statusData?.status;
    if (typeof code !== "string" || !code || code.length > 30 || code === "Not Reported") return [];
    const recorded = timestamp(object(row.recordTimestamp), "recordDate", "recordTime");
    const changed = timestamp(object(statusData?.statusTimestamp), "statusDate", "statusTime");
    return [{
      id, ...point, code,
      updatedAt: recorded === null ? null : iso(recorded),
      statusChangedAt: changed === null || recorded === null || changed > recorded ? null : iso(changed),
      fresh: recorded !== null && recorded <= now && now - recorded <= FRESH_MS,
    }];
  });
}

export function createCaltransProvider(fetcher: FetcherLike, clock = Date.now): TravelProvider {
  let canary: { expires: number; promise: Promise<unknown> } | undefined;
  async function fetchCanary() {
    try {
      const response = await fetcher(CALTRANS_CHAIN_FEED, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok) return null;
      const text = await response.text();
      return text.length <= MAX_RESPONSE_BYTES ? JSON.parse(text) as unknown : null;
    } catch { return null; }
  }
  return {
    async read(corridor, env) {
      const now = clock();
      let payload: unknown = null;
      if (env.ENVIRONMENT === "development" && env.CALTRANS_CHAIN_CANARY === "true") {
        if (!canary || canary.expires <= now) canary = { expires: now + 60_000, promise: fetchCanary() };
        payload = await canary.promise;
      } else if (env.FORECAST_BUCKET) {
        try {
          const data = await env.FORECAST_BUCKET.get(CALTRANS_CHAIN_SNAPSHOT);
          // Web imports the API types with a minimal R2 declaration. Require
          // Workers' actual size metadata before reading a snapshot.
          if (data && "size" in data && typeof data.size === "number" &&
              Number.isFinite(data.size) && data.size >= 0 && data.size <= MAX_RESPONSE_BYTES) {
            payload = await data.json();
          }
        } catch { /* unavailable; never fall back to live per-request traffic */ }
      }
      const checkpoints = parseCaltransCheckpoints(payload, now) ?? [];
      // Point controls can show a current requirement somewhere, never that the
      // entire segment or either direction is clear. RC/HT aren't R-levels.
      const active = checkpoints.filter(cp => cp.fresh && /^R-[123]$/.test(cp.code));
      const latestFresh = checkpoints.filter(cp => cp.fresh).map(cp => cp.updatedAt!).sort().at(-1) ?? null;
      const source = { url: QUICKMAP, updatedAt: null };
      const unknown = "not_covered_by_chain_control_feed";
      const traction: TravelResult["traction"] = {
        status: active.length > 0 ? "required" : "unknown",
        scope: "sampled_checkpoints_only",
        checkpoints,
        publishedOrder: null,
        source: { url: CALTRANS_CHAIN_FEED, updatedAt: latestFresh },
        ...(active.length ? {} : { reason: checkpoints.length === 0 ? "no_qualified_snapshot_or_match"
          : latestFresh === null ? "stale_or_unverifiable_snapshot" : "checkpoint_data_cannot_establish_corridor_clearance" }),
      };
      return {
        corridor, checkedAt: iso(now), traction,
        road: { status: "unknown", observations: [], source, reason: unknown },
        closure: { status: "unknown", events: [], source, reason: unknown },
        alerts: { status: "unknown", items: [], source, reason: unknown },
      };
    },
  };
}
