import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { FEEDS_PORT } from "./ports";

/**
 * Stands in for every third-party feed the API reads, at `/feed/<host>/<path>`. Payloads copy the
 * shape of real answers, with times relative to now.
 *
 * `POST /modes` with `{ feed: mode }` changes how a feed behaves, `POST /reset` restores all of
 * them, and `GET /log` lists the requests received, including any to a host it does not know.
 */
export type FeedName = "open-meteo" | "geocoding" | "snotel" | "nws" | "udot" | "caltrans";
export type FeedMode =
  | "ok"
  | "down"
  | "slow"
  | "malformed"
  | "storm"
  | "light-snow"
  | `silent:${string}`;
export interface FeedLog {
  requests: string[];
  /** Every feed asked for since the run began. The API keeps some answers between tests. */
  feedsUsed: string[];
  unknown: string[];
}

const HOUR_MS = 3_600_000;
/** Longer than any timeout the API sets on a feed. */
const SLOW_MS = 12_000;
const FEED_BY_HOST: Record<string, FeedName> = {
  "api.open-meteo.com": "open-meteo",
  "geocoding-api.open-meteo.com": "geocoding",
  "wcc.sc.egov.usda.gov": "snotel",
  "api.weather.gov": "nws",
  "services.arcgis.com": "udot",
  "cottonwoodcanyons.udot.utah.gov": "udot",
  "docs.google.com": "udot",
  "cwwp2.dot.ca.gov": "caltrans",
};

const modes = new Map<FeedName, FeedMode>();
const log: FeedLog = { requests: [], feedsUsed: [], unknown: [] };

function readTravelFixture(name: string) {
  const file = new URL(`../../../api/tests/fixtures/travel/${name}`, import.meta.url);
  return JSON.parse(readFileSync(file, "utf8")) as {
    features: Array<{ attributes: Record<string, unknown> }>;
  };
}
const travelTimes = readTravelFixture("udot-rtr-cottonwood.json");
const trafficEvents = readTravelFixture("udot-traffic-events.json");

function getUtcOffsetSeconds(timeZone: string): number {
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const local = now.toLocaleString("sv-SE", { timeZone }).replace(" ", "T");
  return (Date.parse(`${local}Z`) - now.getTime()) / 1000;
}

/**
 * Fifteen days of steady cold snow: 1 mm of water an hour, the same from every model.
 * `light-snow` drops far less, and raises the freezing level 50 m an hour from now for a day.
 */
function openMeteo(url: URL, mode: FeedMode) {
  const zone = url.searchParams.get("timezone") ?? "auto";
  const timezone = zone === "auto" ? "America/Denver" : zone;
  const offsetSeconds = getUtcOffsetSeconds(timezone);
  const localNow = Date.now() + offsetSeconds * 1000;
  const midnight = Math.floor(localNow / (24 * HOUR_MS)) * 24 * HOUR_MS;
  const hours = 15 * 24;
  const values: Record<string, number> = {
    temperature_2m: -8,
    relative_humidity_2m: 85,
    apparent_temperature: -13,
    precipitation: 1,
    snowfall: 1.2,
    precipitation_probability: 90,
    cloud_cover: 95,
    visibility: 1500,
    wind_speed_10m: 16,
    wind_gusts_10m: 26,
    wind_direction_10m: 300,
    freezing_level_height: 1500,
    temperature_850hPa: -6,
    temperature_700hPa: -13,
  };
  const hourly: Record<string, unknown[]> = {
    time: Array.from({ length: hours }, (_, h) =>
      new Date(midnight + h * HOUR_MS).toISOString().slice(0, 16),
    ),
  };
  for (const model of (url.searchParams.get("models") ?? "").split(",")) {
    for (const [field, value] of Object.entries(values)) {
      hourly[`${field}_${model}`] = Array.from({ length: hours }, () => value);
    }
    if (mode === "light-snow") {
      const hourNow = Math.floor((localNow - midnight) / HOUR_MS);
      hourly[`precipitation_${model}`] = Array.from({ length: hours }, () => 0.16);
      hourly[`freezing_level_height_${model}`] = Array.from(
        { length: hours },
        (_, h) => 1500 + 50 * Math.min(Math.max(h - hourNow, 0), 23),
      );
    }
  }
  return {
    latitude: Number(url.searchParams.get("latitude")),
    longitude: Number(url.searchParams.get("longitude")),
    utc_offset_seconds: offsetSeconds,
    timezone,
    elevation: 2800,
    hourly,
  };
}

/** Hourly readings for the last four days: 80 in of snow now, 1 in more than a day ago. */
function snotel(url: URL, mode: FeedMode) {
  const triplets = (url.searchParams.get("stationTriplets") ?? "").split(",");
  const silent = mode.startsWith("silent:") ? mode.slice("silent:".length) : null;
  const series = (elementCode: string, storedUnitCode: string, valueAt: (h: number) => number) => ({
    stationElement: { elementCode, storedUnitCode, ordinal: 1, durationName: "HOURLY" },
    values: Array.from({ length: 96 }, (_, i) => {
      const hoursAgo = 96 - i;
      return {
        date: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
        value: valueAt(hoursAgo),
      };
    }),
  });
  return triplets
    .filter((stationTriplet) => stationTriplet !== silent)
    .map((stationTriplet) => ({
      stationTriplet,
      data: [
        series("SNWD", "in", (h) => 80 - Math.floor(h / 24)),
        series("WTEQ", "in", () => 24),
        series("TOBS", "degF", () => 18),
      ],
    }));
}

function nws(mode: FeedMode) {
  const at = (hours: number) => new Date(Date.now() + hours * HOUR_MS).toISOString();
  const storm = {
    id: "urn:oid:e2e-storm",
    type: "Feature",
    properties: {
      id: "urn:oid:e2e-storm",
      event: "Winter Storm Warning",
      severity: "Severe",
      headline: "Winter Storm Warning for the Wasatch Mountains",
      description: "Heavy snow expected.",
      sent: at(-2),
      effective: at(-2),
      onset: at(-1),
      expires: at(6),
      ends: at(30),
      senderName: "NWS Salt Lake City UT",
    },
  };
  return {
    type: "FeatureCollection",
    updated: at(0),
    features: mode === "storm" ? [storm] : [],
  };
}

function udot(url: URL) {
  if (url.pathname.includes("Roads_To_Recreation")) {
    return {
      ...travelTimes,
      features: travelTimes.features.map(({ attributes }) => ({
        attributes: { ...attributes, LATEST_LOCAL_DATETIME: Date.now() - 5 * 60_000 },
      })),
    };
  }
  if (url.pathname.includes("Traffic_Events")) return { ...trafficEvents, features: [] };
  return null;
}

function buildPayload(feed: FeedName, url: URL, mode: FeedMode): unknown {
  switch (feed) {
    case "open-meteo":
      return openMeteo(url, mode);
    case "geocoding":
      return { results: [], generationtime_ms: 0.5 };
    case "snotel":
      return snotel(url, mode);
    case "nws":
      return nws(mode);
    case "udot":
      return udot(url);
    case "caltrans":
      return { data: [] };
  }
}

const server = createServer(async (req, res) => {
  const send = (status: number, body: string, contentType = "application/json") => {
    res.writeHead(status, { "Content-Type": contentType }).end(body);
  };
  const url = new URL(req.url ?? "/", "http://stub.local");
  if (url.pathname === "/health") return send(200, "{}");
  if (url.pathname === "/log") return send(200, JSON.stringify(log));
  if (req.method === "POST" && url.pathname === "/reset") {
    modes.clear();
    log.requests.length = 0;
    return send(200, "{}");
  }
  if (req.method === "POST" && url.pathname === "/modes") {
    let body = "";
    for await (const chunk of req) body += chunk;
    for (const [feed, mode] of Object.entries(JSON.parse(body))) {
      modes.set(feed as FeedName, mode as FeedMode);
    }
    return send(200, "{}");
  }

  const [, prefix, host = "", ...rest] = url.pathname.split("/");
  const feed = prefix === "feed" ? FEED_BY_HOST[host] : undefined;
  if (!feed) {
    log.unknown.push(`${host}/${rest.join("/")}`);
    return send(502, '{"error":"unknown host"}');
  }
  if (!log.feedsUsed.includes(feed)) log.feedsUsed.push(feed);
  log.requests.push(`${feed} /${rest.join("/")}${url.search}`);
  const mode = modes.get(feed) ?? "ok";
  if (mode === "down") return send(500, "upstream down", "text/plain");
  if (mode === "malformed") return send(200, '{"hourly":{"time":[');
  if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
  const payload = buildPayload(feed, url, mode);
  return payload === null ? send(404, "not found", "text/plain") : send(200, JSON.stringify(payload));
});
server.listen(FEEDS_PORT, "127.0.0.1");
