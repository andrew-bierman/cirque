import type { FetcherLike } from "../pipeline/fetch-types";
import type { Env } from "../types";

export interface Corridor {
  id: string;
  name: string;
  provider: string;
  roadway: string;
}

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

const TRAFFIC = "https://www.udottraffic.utah.gov";
const CANYON_NOTICES = "https://cottonwoodcanyons.udot.utah.gov/road-information/";
// Embedded by UDOT's official /roadrestrictions page. No upstream row timestamps.
const TRACTION_CSV =
  "https://docs.google.com/spreadsheets/d/1JjdTh7ahRjev_j_sgNoU6T9eQFqbvjcQKRvXPZBZ6rc/pub?output=csv";
const BULLETIN_CACHE_MS = 60_000;
const normalize = (s: string | undefined) => s?.trim().toLowerCase() ?? "";

type Source = { url: string; updatedAt: string | null };
type Observation = { segment: string; condition: string; weather: string | null; restriction: string | null; updatedAt: string | null };
type ClosureEvent = { id: number; scope: "both_directions" | "directional" | "unknown"; direction: string | null; updatedAt: string | null };
type PublishedOrder = { devicesRequired: boolean; type: string; direction: string | null };
type Alert = { id: number; message: string; updatedAt: string };

export interface TravelResult {
  corridor: Corridor;
  checkedAt: string;
  road: { status: "reported" | "unknown"; observations: Observation[]; source: Source; reason?: string };
  traction: {
    status: "required" | "not_required" | "unknown";
    publishedOrder: PublishedOrder | null;
    scope?: "sampled_checkpoints_only";
    checkpoints?: { id: string; name: string; direction: string; milepost: number; code: string; updatedAt: string | null; statusChangedAt: string | null; fresh: boolean }[];
    source: Source;
    reason?: string;
  };
  closure: { status: "closed" | "directional" | "unknown"; events: ClosureEvent[]; source: Source; reason?: string };
  alerts: { status: "reported" | "unknown"; items: Alert[]; source: Source; reason?: string };
}

export interface TravelProvider {
  read(corridor: Corridor, env: Env): Promise<TravelResult>;
}

function parseCsvLine(line: string): string[] {
  // The published bulletin includes quoted comma-separated county names.
  return (line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g) ?? [])
    .map(part => part.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));
}

function getOrder(csv: string, corridor: Corridor): PublishedOrder | null {
  const rows = csv.split(/\r?\n/).map(parseCsvLine);
  if (!rows.some(row => [1, 2, 5, 6, 7].every((col, i) =>
    normalize(row[col]) === ["location reference", "roadway", "direction", "traction devices required", "restriction type"][i],
  ))) return null;
  const matches = rows.filter(row => normalize(row[1]) === normalize(corridor.name)
    && normalize(row[2]) === normalize(corridor.roadway));
  const row = matches.length === 1 ? matches[0] : undefined;
  const requires = normalize(row?.[6]);
  const type = row?.[7]?.trim();
  if (!type || requires !== "yes" && requires !== "no" || (requires === "yes") === (normalize(type) === "none")) {
    return null;
  }
  return { devicesRequired: requires === "yes", type, direction: row?.[5]?.trim() || null };
}

export function createUdotProvider(fetcher: FetcherLike, clock = Date.now): TravelProvider {
  let cached: { expires: number; result: Promise<string | null> } | undefined;
  async function loadBulletin(): Promise<string | null> {
    try {
      const response = await fetcher(TRACTION_CSV, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return null;
      return await response.text();
    } catch {
      return null;
    }
  }
  return {
    async read(corridor, env) {
      const now = clock();
      // Local compatibility canary only until the publisher's production reuse and
      // update expectations are confirmed. No credential or alternate private API.
      const canary = env.ENVIRONMENT === "development" && env.UDOT_BULLETIN_CANARY === "true";
      if (canary && (!cached || cached.expires <= now)) {
        cached = { expires: now + BULLETIN_CACHE_MS, result: loadBulletin() };
      }
      const csv = canary ? await cached?.result ?? null : null;
      const order = csv === null ? null : getOrder(csv, corridor);
      const unknown = "no_qualified_keyless_feed";
      return {
        corridor,
        checkedAt: new Date(now).toISOString(),
        road: {
          status: "unknown", observations: [],
          source: { url: TRAFFIC + "/roadconditions", updatedAt: null }, reason: unknown,
        },
        traction: {
          status: "unknown", publishedOrder: order,
          source: { url: TRAFFIC + "/roadrestrictions", updatedAt: null },
          reason: !canary ? "no_qualified_timestamped_bulletin"
            : csv === null ? "feed_unavailable"
            : order ? "source_timestamp_not_published" : "no_unambiguous_match",
        },
        closure: {
          status: "unknown", events: [], source: { url: CANYON_NOTICES, updatedAt: null }, reason: unknown,
        },
        alerts: {
          status: "unknown", items: [], source: { url: CANYON_NOTICES, updatedAt: null }, reason: unknown,
        },
      };
    },
  };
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
          source: { url: `${COTRIP}/list/conditions`, updatedAt: null },
          reason,
        },
        closure: {
          status: "unknown",
          events: [],
          source: { url: `${COTRIP}/map`, updatedAt: null },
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
