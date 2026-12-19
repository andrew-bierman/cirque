import { McpServer, ResourceTemplate, completable } from "@modelcontextprotocol/server";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };

const DEFAULT_API = "https://api.cirque.ski";
const MAX_API_BYTES = 512 * 1024;
const MAX_RESULT_BYTES = 32 * 1024;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const identifier = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const obj = z.object({}).catchall(z.unknown());
type JsonObject = Record<string, unknown>;

/** Live production models (mirrors the API's `ML_MODEL_VERSION`) with their unseen-holdout benchmarks. */
export const CIRQUE_MODELS = {
  conus: { id: "cirque-3.0-conus", model: "Cirque-3.0-Edge-CONUS", benchmark: "Unseen winter 2025-26 vs operational NOAA NBM 2.5 km (11,654 storms, 506 SNOTEL stations)", crpsCm: 2.7, maeCm: 4.29, coverage80pct: 0.804 },
  global: { id: "cirque-3.0-global", model: "Cirque-3.0-Edge-Global", benchmark: "CirqueBench-Global-v5 (15,074 holdout storms, 286 stations)", crpsCm: 3.15, maeCm: 4.75, coverage80pct: 0.816 },
} as const;

/** Plain-language messages. Raw internal reason codes are never shown to the model or the user. */
const MESSAGES: Record<string, string> = {
  not_found: "Cirque has no record for that identifier.",
  rate_limited: "The Cirque API is temporarily rate-limiting requests. Try again shortly.",
  upstream_unavailable: "The Cirque API did not answer in time. Try again shortly.",
  invalid_response: "The Cirque API returned data in an unexpected shape, so nothing is reported.",
  response_too_large: "The Cirque API response was too large to return safely.",
  invalid_slug: "That resort identifier is not valid. Use a lowercase slug such as alta.",
  invalid_corridor: "That corridor identifier is not valid. Use an ID such as little-cottonwood-canyon.",
};
const UNQUALIFIED_SOURCE =
  "No qualified public source is currently available for this signal, so its status is unknown, not clear or open.";
const TRAVEL_REASON_MESSAGES: Record<string, string> = {
  no_active_closure_reported:
    "The live agency feed currently reports no active closure for this corridor; status remains unknown, not confirmed open. Follow posted signs and officers.",
  no_active_alerts_reported:
    "Available agency or weather feeds currently report no active alerts for this corridor; status remains unknown, not confirmed clear. Follow posted signs and officers.",
  no_active_traction_order_reported:
    "The live agency feed currently reports no active traction order for this corridor; status remains unknown, not confirmed unrestricted. Follow posted signs and officers.",
  checkpoint_data_cannot_establish_corridor_clearance:
    "Sampled chain-control checkpoints do not currently show an active chain requirement, but checkpoint data cannot establish that the entire corridor is clear; status remains unknown, not clear or open.",
  not_covered_by_chain_control_feed:
    "This signal is not covered by the available chain-control feed, so its status is unknown, not clear or open.",
  stale_or_unverifiable_snapshot:
    "The latest agency snapshot is stale or cannot be verified as current, so its status is unknown, not clear or open.",
  no_qualified_snapshot_or_match:
    "No current agency snapshot or matching corridor record is available for this signal, so its status is unknown, not clear or open.",
  no_qualified_keyless_feed: UNQUALIFIED_SOURCE,
  no_qualified_timestamped_bulletin:
    "No timestamped agency traction bulletin is currently available for this signal, so its status is unknown, not clear or open.",
  feed_unavailable:
    "The upstream agency feed is temporarily unavailable for this signal, so its status is unknown, not clear or open.",
  source_timestamp_not_published:
    "The agency bulletin does not publish an update timestamp, so freshness cannot be verified and status remains unknown, not clear or open.",
  no_unambiguous_match:
    "The agency bulletin did not contain an unambiguous match for this corridor, so its status is unknown, not clear or open.",
};
const explain = (reason: string | undefined) =>
  reason === undefined
    ? undefined
    : Object.hasOwn(MESSAGES, reason)
      ? MESSAGES[reason]
      : MESSAGES.invalid_response;
const explainTravelReason = (reason: string) =>
  Object.hasOwn(TRAVEL_REASON_MESSAGES, reason)
    ? TRAVEL_REASON_MESSAGES[reason]
    : UNQUALIFIED_SOURCE;

const TRAVEL_SECTIONS = ["road", "traction", "closure", "alerts"] as const;
const BAND_KEYS = ["base", "mid", "summit"] as const;

/**
 * Replaces the API's machine reason codes (for example `no_qualified_keyless_feed`
 * or `no_active_closure_reported`) inside each travel section with an accurate
 * plain-language sentence. Evidence is otherwise untouched.
 */
export function sanitizeTravelData(data: JsonObject): JsonObject {
  const clean: JsonObject = { ...data };
  for (const key of TRAVEL_SECTIONS) {
    const section = clean[key];
    if (section && typeof section === "object" && !Array.isArray(section) && "reason" in section) {
      const { reason, ...rest } = section as JsonObject;
      clean[key] = typeof reason === "string" ? { ...rest, reason: explainTravelReason(reason) } : rest;
    }
  }
  return clean;
}

function pickSnowRange(value: unknown): JsonObject | undefined {
  const parsed = obj.safeParse(value);
  if (!parsed.success) return undefined;
  const range: JsonObject = {};
  for (const key of ["p10Cm", "p50Cm", "p90Cm"] as const) {
    if (typeof parsed.data[key] === "number" && Number.isFinite(parsed.data[key])) {
      range[key] = parsed.data[key];
    }
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

/**
 * Projects compact per-band summary objects for widget `_meta.bands`,
 * stripping bulky `hourly` and `daily` arrays so `_meta` stays bounded.
 */
export function summarizeBands(bands: unknown): JsonObject | undefined {
  const parsed = obj.safeParse(bands);
  if (!parsed.success) return undefined;
  const summary: JsonObject = {};
  for (const bandKey of BAND_KEYS) {
    const bandParsed = obj.safeParse(parsed.data[bandKey]);
    if (!bandParsed.success) continue;
    const raw = bandParsed.data;
    const compact: JsonObject = {};
    if (typeof raw.band === "string") compact.band = raw.band;
    if (typeof raw.elevationM === "number" && Number.isFinite(raw.elevationM)) compact.elevationM = raw.elevationM;
    if (typeof raw.elevationFt === "number" && Number.isFinite(raw.elevationFt)) compact.elevationFt = raw.elevationFt;
    if (typeof raw.snowOvernightCm === "number" && Number.isFinite(raw.snowOvernightCm)) {
      compact.snowOvernightCm = raw.snowOvernightCm;
    }
    const snow24h = pickSnowRange(raw.snow24h);
    if (snow24h) compact.snow24h = snow24h;
    const snow48h = pickSnowRange(raw.snow48h);
    if (snow48h) compact.snow48h = snow48h;
    const snow7d = pickSnowRange(raw.snow7d);
    if (snow7d) compact.snow7d = snow7d;
    if (typeof raw.currentTempC === "number" && Number.isFinite(raw.currentTempC)) {
      compact.currentTempC = raw.currentTempC;
    }
    if (typeof raw.temperatureC === "number" && Number.isFinite(raw.temperatureC)) {
      compact.temperatureC = raw.temperatureC;
    }
    if (typeof raw.currentWindKph === "number" && Number.isFinite(raw.currentWindKph)) {
      compact.currentWindKph = raw.currentWindKph;
    }
    if (typeof raw.avgSlr24h === "number" && Number.isFinite(raw.avgSlr24h)) compact.avgSlr24h = raw.avgSlr24h;
    if (typeof raw.snowQuality === "string") compact.snowQuality = raw.snowQuality;
    if (typeof raw.powderScore === "number" && Number.isFinite(raw.powderScore)) {
      compact.powderScore = raw.powderScore;
    }
    if (Object.keys(compact).length > 0) summary[bandKey] = compact;
  }
  return Object.keys(summary).length > 0 ? summary : undefined;
}

function apiOrigin(value: string): URL {
  const base = new URL(value);
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (
    (base.protocol !== "https:" && !(base.protocol === "http:" && isLoopback)) ||
    base.username || base.password || base.pathname !== "/" || base.search || base.hash
  ) {
    throw new Error("CIRQUE_API_ORIGIN must be an HTTPS origin or an HTTP loopback origin.");
  }
  return base;
}

function output(
  value: JsonObject,
  isError = false,
  serialized = JSON.stringify(value),
  meta?: JsonObject,
) {
  return {
    content: [{ type: "text" as const, text: serialized }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
    ...(meta ? { _meta: meta } : {}),
  };
}

const hasStatus = (v: unknown) => {
  const parsed = obj.safeParse(v);
  return parsed.success && typeof parsed.data.status === "string";
};

function isValidTravelData(data: JsonObject): boolean {
  return (
    obj.safeParse(data.corridor).success &&
    typeof data.checkedAt === "string" &&
    hasStatus(data.road) &&
    hasStatus(data.traction) &&
    hasStatus(data.closure) &&
    (data.alerts === undefined || hasStatus(data.alerts))
  );
}

function unknownTravelPayload(corridor: string, reason: string, source: JsonObject): JsonObject {
  return {
    status: "unknown",
    reason,
    message: explain(reason),
    corridor: { id: corridor },
    road: { status: "unknown" },
    traction: { status: "unknown" },
    closure: { status: "unknown" },
    alerts: { status: "unknown" },
    source,
  };
}

function extractForecastSummary(data: JsonObject): { core: JsonObject; uiBands?: JsonObject } | null {
  const { resortSlug, resortName, region, timezone, briefing, provenance, bands } = data;
  if (typeof resortSlug !== "string" || !obj.safeParse(briefing).success || !obj.safeParse(provenance).success) {
    return null;
  }
  return {
    core: { resortSlug, resortName, region, timezone, briefing, provenance },
    uiBands: summarizeBands(bands),
  };
}

function isValidObservationsData(data: JsonObject): boolean {
  return Array.isArray(data.stations) && typeof data.updatedAt === "string";
}

function isValidDashboardData(data: JsonObject): boolean {
  return Array.isArray(data.leaders) && typeof data.generatedAt === "string";
}

function boundedJsonResource(
  uri: URL,
  value: JsonObject,
  onOversized: () => JsonObject,
) {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
    if (new TextEncoder().encode(serialized).byteLength > MAX_RESULT_BYTES) {
      serialized = JSON.stringify(onOversized());
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    serialized = JSON.stringify(onOversized());
  }
  return {
    contents: [{ uri: uri.href, mimeType: "application/json", text: serialized }],
  };
}

function boundedOutput(
  value: JsonObject,
  onOversized: () => ReturnType<typeof output>,
  meta?: JsonObject,
) {
  let serialized: string;
  let metaSerialized = "";
  try {
    serialized = JSON.stringify(value);
    if (meta) metaSerialized = JSON.stringify(meta);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return onOversized();
  }
  const encoder = new TextEncoder();
  const totalBytes =
    encoder.encode(serialized).byteLength +
    (meta ? encoder.encode(metaSerialized).byteLength : 0);
  return totalBytes > MAX_RESULT_BYTES
    ? onOversized()
    : output(value, false, serialized, meta);
}

type ReadApiBodyResult =
  | { ok: true; text: string }
  | { ok: false; reason: "response_too_large" | "invalid_response" };

async function readApiBody(body: ReadableStream<Uint8Array>): Promise<ReadApiBodyResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        try {
          return { ok: true, text: text + decoder.decode() };
        } catch (error) {
          if (error instanceof TypeError) return { ok: false, reason: "invalid_response" };
          throw error;
        }
      }
      bytes += value.byteLength;
      if (bytes > MAX_API_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "response_too_large" };
      }
      try {
        text += decoder.decode(value, { stream: true });
      } catch (error) {
        if (error instanceof TypeError) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "invalid_response" };
        }
        throw error;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Thin adapter. Travel freshness and regulatory status belong to Cirque's API, not MCP. */
export function createCirqueServer(api = DEFAULT_API, fetchFn: typeof fetch = fetch): McpServer {
  const base = apiOrigin(api);
  const server = new McpServer({
    name: "cirque",
    title: "Cirque Mountain Weather",
    version: pkg.version,
    websiteUrl: "https://cirque.ski",
    icons: [{ src: "https://cirque.ski/cirque-icon.png", mimeType: "image/png" }],
  });

  async function get(path: string, query?: Record<string, string>, collection = false, signal?: AbortSignal) {
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const source = { url: url.href, retrievedAt: new Date().toISOString() };
    const timeoutSignal = AbortSignal.timeout(7_000);
    const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    try {
      const res = await fetchFn(url, {
        signal: combinedSignal,
        redirect: "manual",
        headers: { accept: "application/json" },
      });
      source.retrievedAt = new Date().toISOString();
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        const reason =
          res.status === 404
            ? "not_found"
            : res.status === 429
              ? "rate_limited"
              : "upstream_unavailable";
        return { source, reason } as const;
      }
      const contentLength = res.headers.get("content-length");
      if (contentLength !== null) {
        const parsedLength = Number(contentLength);
        if (Number.isFinite(parsedLength) && parsedLength > MAX_API_BYTES) {
          await res.body?.cancel().catch(() => {});
          return { source, reason: "response_too_large" } as const;
        }
      }
      if (!res.body) return { source, reason: "invalid_response" } as const;
      const bodyResult = await readApiBody(res.body);
      if (!bodyResult.ok) return { source, reason: bodyResult.reason } as const;
      let payload: unknown;
      try {
        payload = JSON.parse(bodyResult.text);
      } catch {
        return { source, reason: "invalid_response" } as const;
      }
      const parsed = obj.safeParse(collection && Array.isArray(payload) ? { results: payload } : collection ? null : payload);
      if (!parsed.success) return { source, reason: "invalid_response" } as const;
      return { source, data: parsed.data } as const;
    } catch {
      return { source, reason: "upstream_unavailable" } as const;
    }
  }

  function result({ source, data, reason }: { source: JsonObject; data?: JsonObject; reason?: string }, meta?: JsonObject) {
    return data
      ? boundedOutput({ source, data }, () => output({ status: "unknown", reason: "response_too_large", message: explain("response_too_large"), source }, true), meta)
      : output({ status: "unknown", reason, message: explain(reason), source }, true);
  }

  const FALLBACK_RESORTS = ["alta", "snowbird", "jackson-hole", "mammoth-mountain", "niseko"];
  const CORRIDORS = ["donner-pass-i80", "little-cottonwood-canyon", "big-cottonwood-canyon", "i-70-vail-pass"];
  const REGIONS = ["Wasatch", "Colorado", "Tahoe", "Tetons", "Pacific Northwest", "Alps", "Japan", "British Columbia"];

  async function completeResortSlug(value: string): Promise<string[]> {
    const q = typeof value === "string" ? value.trim() : "";
    if (!q) return FALLBACK_RESORTS;
    if (q.length > 100) return [];
    const res = await get("/v1/resorts/search", { q }, true);
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    const slugs = results
      .map((item) => {
        if (typeof item !== "object" || !item || !("slug" in item)) return "";
        const raw = (item as { slug: unknown }).slug;
        return typeof raw === "string" ? raw.trim() : "";
      })
      .filter(Boolean)
      .slice(0, 10);
    if (slugs.length > 0) return slugs;
    return FALLBACK_RESORTS.filter((s) => s.includes(q.toLowerCase()));
  }

  function completeCorridor(value: string): string[] {
    const q = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (q.length > 100) return [];
    return CORRIDORS.filter((c) => !q || c.includes(q));
  }

  function completeRegion(value: string): string[] {
    const q = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (q.length > 100) return [];
    return REGIONS.filter((r) => !q || r.toLowerCase().includes(q));
  }

  server.registerTool(
    "search_resorts",
    {
      title: "Search Ski Resorts",
      description: "Find a resort slug by name or region. Use the slug for forecast and station observations.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(100) }),
      annotations: readOnly,
    },
    async ({ query }, ctx) => result(await get("/v1/resorts/search", { q: query }, true, ctx.mcpReq.signal)),
  );

  server.registerTool(
    "get_resort_forecast",
    {
      title: "Get Resort Forecast",
      description: "Read Cirque's modeled storm briefing, separated from station observations or road weather.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
      _meta: {
        "openai/outputTemplate": "ui://widget/forecast-card.html",
        "openai/widgetAccessible": true,
        "openai/resultCanProduceWidget": true,
        "openai/toolInvocation/invoking": "Checking mountain forecast...",
        "openai/toolInvocation/invoked": "Forecast ready",
        ui: { resourceUri: "ui://widget/forecast-card.html" },
      },
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/forecast`, undefined, false, ctx.mcpReq.signal);
      if (!res.data) return result(res);
      const summary = extractForecastSummary(res.data);
      if (!summary) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      // Keep structuredContent lean for LLM context; pass compact UI-only band summary in _meta (toolResponseMetadata).
      return result(
        { source: res.source, data: summary.core },
        {
          resortUrl: `https://cirque.ski/forecast/${encodeURIComponent(String(summary.core.resortSlug))}`,
          ...(summary.uiBands ? { bands: summary.uiBands } : {}),
        },
      );
    },
  );

  server.registerTool(
    "get_resort_observations",
    {
      title: "Get Station Observations",
      description: "Read snow and weather as measured at nearby stations. These are not resort-reported snowfall or road snow.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/observations`, undefined, false, ctx.mcpReq.signal);
      if (res.data && !isValidObservationsData(res.data)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "get_travel_corridor",
    {
      title: "Get Canyon Travel Corridor",
      description: "Read sourced road observations, traction orders, closures, and alerts separately. Corridor IDs include donner-pass-i80, little-cottonwood-canyon, big-cottonwood-canyon, and i-70-vail-pass. Unknown is not clear or open; follow posted signs and officers.",
      inputSchema: z.object({ corridor: identifier }),
      annotations: readOnly,
    },
    async ({ corridor }, ctx) => {
      const res = await get(`/v1/travel/corridors/${corridor}`, undefined, false, ctx.mcpReq.signal);
      const data = res.data;
      if (data && isValidTravelData(data)) {
        return boundedOutput(
          { source: res.source, data: sanitizeTravelData(data) },
          () => output(unknownTravelPayload(corridor, "response_too_large", res.source), true),
        );
      }
      return output(unknownTravelPayload(corridor, res.reason ?? "invalid_response", res.source), true);
    },
  );

  function slugsInputSchema(maxItems: number) {
    return z.union([
      z
        .string()
        .trim()
        .min(1)
        .max(maxItems * 101)
        .refine(
          (value) => {
            const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
            return (
              parts.length > 0 &&
              parts.length <= maxItems &&
              parts.every((part) => identifier.safeParse(part).success)
            );
          },
          { message: `slugs must be a comma-separated list of 1-${maxItems} valid resort identifiers` },
        ),
      z.array(z.string().trim().pipe(identifier)).min(1).max(maxItems),
    ]);
  }

  function formatSlugsQuery(slugs: string | string[]): string {
    return Array.isArray(slugs)
      ? slugs.join(",")
      : slugs.split(",").map((s) => s.trim()).filter(Boolean).join(",");
  }

  server.registerTool(
    "get_snow_dashboard",
    {
      title: "Get Snowfall Dashboard",
      description: "Read the ranked snow forecast dashboard across tracked resorts, optionally filtered by resort slugs and limited to top leaders.",
      inputSchema: z.object({
        slugs: slugsInputSchema(40).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      annotations: readOnly,
      _meta: {
        "openai/outputTemplate": "ui://widget/snow-dashboard.html",
        "openai/widgetAccessible": true,
        "openai/resultCanProduceWidget": true,
        "openai/toolInvocation/invoking": "Ranking storm leaders...",
        "openai/toolInvocation/invoked": "Snowfall leaderboard ready",
        ui: { resourceUri: "ui://widget/snow-dashboard.html" },
      },
    },
    async ({ slugs, limit }, ctx) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = formatSlugsQuery(slugs);
      }
      if (limit !== undefined) {
        query.limit = String(limit);
      }
      const res = await get("/v1/dashboard", query, false, ctx.mcpReq.signal);
      if (res.data && !isValidDashboardData(res.data)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "get_point_forecast",
    {
      title: "Get Point Forecast",
      description: "Read Cirque's elevation-calibrated forecast for any latitude/longitude worldwide, separated from station observations or road weather.",
      inputSchema: z.object({
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        elevationM: z.number().min(-500).max(9000).optional(),
        name: z.string().trim().min(1).max(100).optional(),
        timezone: z.string().trim().min(1).max(100).optional(),
      }),
      annotations: readOnly,
    },
    async ({ lat, lon, elevationM, name, timezone }, ctx) => {
      const query: Record<string, string> = { lat: String(lat), lon: String(lon) };
      if (elevationM !== undefined) query.elevationM = String(elevationM);
      if (name !== undefined) query.name = name;
      if (timezone !== undefined) query.timezone = timezone;
      const res = await get("/v1/forecast/point", query, false, ctx.mcpReq.signal);
      if (!res.data) return result(res);
      const summary = extractForecastSummary(res.data);
      if (!summary) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result({
        source: res.source,
        data: summary.uiBands ? { ...summary.core, bands: summary.uiBands } : summary.core,
      });
    },
  );

  server.registerTool(
    "get_resort_alerts",
    {
      title: "Get Resort Weather Alerts",
      description: "Read active NOAA/NWS weather alerts for a tracked US resort slug.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/alerts`, undefined, false, ctx.mcpReq.signal);
      if (res.data && (typeof res.data.resortSlug !== "string" || !Array.isArray(res.data.alerts) || typeof res.data.updatedAt !== "string")) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "compare_resorts",
    {
      title: "Compare Resorts",
      description: "Compare snowfall, snow quality, wind hold risk, and confidence side by side for up to 15 tracked resort slugs.",
      inputSchema: z.object({
        slugs: slugsInputSchema(15).optional(),
      }),
      annotations: readOnly,
    },
    async ({ slugs }, ctx) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = formatSlugsQuery(slugs);
      }
      const res = await get("/v1/compare", query, true, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.results)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "list_travel_corridors",
    {
      title: "List Travel Corridors",
      description: "List all curated canyon and mountain pass travel corridors monitored by Cirque.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async (_args, ctx) => {
      const res = await get("/v1/travel/corridors", undefined, false, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.corridors)) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "get_accuracy_summary",
    {
      title: "Get Accuracy & Verification Summary",
      description: "Read Cirque's offline benchmark scorecard, live D1 verification summary, and production holdout metrics.",
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    async (_args, ctx) => {
      const [scorecardRes, liveRes] = await Promise.all([
        get("/v1/accuracy", undefined, false, ctx.mcpReq.signal),
        get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal),
      ]);
      const errors: JsonObject = {};
      if (!scorecardRes.data) {
        const reason = scorecardRes.reason ?? "upstream_unavailable";
        errors.scorecard = { reason, message: explain(reason) };
      }
      if (!liveRes.data) {
        const reason = liveRes.reason ?? "upstream_unavailable";
        errors.liveSummary = { reason, message: explain(reason) };
      }
      const combinedSource = { scorecard: scorecardRes.source, liveSummary: liveRes.source };
      if (!scorecardRes.data && !liveRes.data) {
        const reason = liveRes.reason ?? scorecardRes.reason ?? "upstream_unavailable";
        return output(
          {
            status: "unknown",
            reason,
            message: explain(reason),
            source: combinedSource,
            errors,
          },
          true,
        );
      }
      return result({
        source: combinedSource,
        data: {
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          scorecard: scorecardRes.data ?? null,
          liveSummary: liveRes.data ?? null,
          ...(Object.keys(errors).length > 0 ? { errors } : {}),
        },
      });
    },
  );

  server.registerResource(
    "cirque-accuracy-summary",
    "cirque://accuracy/summary",
    {
      title: "Cirque Accuracy & Verification Summary",
      description: "Live operational verification ledger plus holdout benchmarks for the production models cirque-3.0-conus and cirque-3.0-global.",
      mimeType: "application/json",
    },
    async (uri, ctx) => {
      const res = await get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal);
      const makeSummary = (liveSummary: unknown): JsonObject => ({
        source: res.source,
        models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
        holdoutConus: CIRQUE_MODELS.conus,
        holdoutGlobal: CIRQUE_MODELS.global,
        liveSummary,
      });
      return boundedJsonResource(
        uri,
        makeSummary(
          res.data ?? {
            status: "unknown",
            reason: res.reason ?? "upstream_unavailable",
            message: explain(res.reason) ?? "Live summary is unavailable.",
          },
        ),
        () =>
          makeSummary({
            status: "unknown",
            reason: "response_too_large",
            message: explain("response_too_large"),
          }),
      );
    },
  );

  server.registerResource(
    "cirque-resorts-catalog",
    "cirque://resorts/catalog",
    {
      title: "Cirque Monitored Resorts Catalog",
      description: "Ranked resort dashboard summary with slugs, regions, and 7-day snow totals.",
      mimeType: "application/json",
    },
    async (uri, ctx) => {
      const res = await get("/v1/dashboard", undefined, false, ctx.mcpReq.signal);
      const makeError = (reason: string): JsonObject => ({
        status: "unknown",
        source: res.source,
        reason,
        message: explain(reason) ?? "Dashboard is unavailable.",
      });
      if (!res.data || !isValidDashboardData(res.data)) {
        return boundedJsonResource(
          uri,
          makeError(res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable")),
          () => makeError("response_too_large"),
        );
      }
      return boundedJsonResource(
        uri,
        { source: res.source, data: res.data },
        () => makeError("response_too_large"),
      );
    },
  );

  server.registerResource(
    "cirque-research-paper",
    "cirque://research/paper",
    {
      title: "Cirque Research Paper & LLM Index",
      description: "Links and summary for the Cirque white paper, CirqueBench datasets, and .md/.json LLM endpoints.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# Cirque: Physics-Informed Conformal Distillation for Mountain Snowfall",
            "",
            "- **White Paper (Web & Markdown):** https://cirque.ski/research · https://cirque.ski/research.md",
            "- **LLM Index:** https://cirque.ski/llms.txt · https://cirque.ski/llms-full.txt",
            "- **Hugging Face Datasets (`CirqueBench`, CC-BY-SA-4.0):** https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
            "- **Hugging Face Weights (`Cirque-3.0-Edge-CONUS` / `Cirque-3.0-Edge-Global`, GPL-3.0-or-later):** https://huggingface.co/andrewbierman/cirque-1-edge",
          ].join("\n"),
        },
      ],
    }),
  );

  async function readJsonResource(
    uri: URL,
    path: string,
    invalidReason: string,
    rawParam: string | string[],
    transform: (data: JsonObject) => JsonObject | null = (data) => data,
    signal?: AbortSignal,
    makeFallback?: (id: string, reason: string, source: JsonObject) => JsonObject,
  ) {
    const param = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    const valid = identifier.safeParse(param);
    const defaultFallback = (reason: string, source: JsonObject): JsonObject => ({
      status: "unknown",
      source,
      reason,
      message: explain(reason),
    });
    if (!valid.success) {
      const id = typeof param === "string" ? param : "";
      const fallback = makeFallback
        ? makeFallback(id, invalidReason, { url: uri.href })
        : defaultFallback(invalidReason, { url: uri.href });
      return boundedJsonResource(uri, fallback, () => defaultFallback("response_too_large", { url: uri.href }));
    }
    const payload = await get(path.replace("{id}", valid.data), undefined, false, signal);
    const transformed = payload.data ? transform(payload.data) : null;
    if (!transformed) {
      const reason = payload.data ? "invalid_response" : (payload.reason ?? "upstream_unavailable");
      const fallback = makeFallback
        ? makeFallback(valid.data, reason, payload.source)
        : defaultFallback(reason, payload.source);
      return boundedJsonResource(uri, fallback, () =>
        makeFallback
          ? makeFallback(valid.data, "response_too_large", payload.source)
          : defaultFallback("response_too_large", payload.source),
      );
    }
    return boundedJsonResource(uri, { source: payload.source, data: transformed }, () =>
      makeFallback
        ? makeFallback(valid.data, "response_too_large", payload.source)
        : defaultFallback("response_too_large", payload.source),
    );
  }

  server.registerResource(
    "cirque-resort-forecast",
    new ResourceTemplate("cirque://resorts/{slug}/forecast", {
      list: undefined,
      complete: { slug: completeResortSlug },
    }),
    {
      title: "Resort Snow Forecast (by slug)",
      description: "Elevation-calibrated snowfall quantiles and storm briefing for any tracked resort slug.",
      mimeType: "application/json",
    },
    async (uri, { slug }, ctx) =>
      readJsonResource(
        uri,
        "/v1/resorts/{id}/forecast",
        "invalid_slug",
        slug,
        (data) => {
          const summary = extractForecastSummary(data);
          if (!summary) return null;
          return summary.uiBands ? { ...summary.core, bands: summary.uiBands } : summary.core;
        },
        ctx.mcpReq.signal,
      ),
  );

  server.registerResource(
    "cirque-resort-observations",
    new ResourceTemplate("cirque://resorts/{slug}/observations", {
      list: undefined,
      complete: { slug: completeResortSlug },
    }),
    {
      title: "Resort Station Observations (by slug)",
      description: "Nearby USDA SNOTEL / GHCN station observations for a tracked resort slug.",
      mimeType: "application/json",
    },
    async (uri, { slug }, ctx) =>
      readJsonResource(
        uri,
        "/v1/resorts/{id}/observations",
        "invalid_slug",
        slug,
        (data) => (isValidObservationsData(data) ? data : null),
        ctx.mcpReq.signal,
      ),
  );

  server.registerResource(
    "cirque-travel-corridor",
    new ResourceTemplate("cirque://corridors/{corridor}", {
      list: undefined,
      complete: { corridor: completeCorridor },
    }),
    {
      title: "Canyon Travel Corridor Status",
      description: "Sourced road, traction, and closure status for canyon travel corridors.",
      mimeType: "application/json",
    },
    async (uri, { corridor }, ctx) =>
      readJsonResource(
        uri,
        "/v1/travel/corridors/{id}",
        "invalid_corridor",
        corridor,
        (data) => (isValidTravelData(data) ? sanitizeTravelData(data) : null),
        ctx.mcpReq.signal,
        unknownTravelPayload,
      ),
  );

  server.registerPrompt(
    "plan-powder-trip",
    {
      title: "Plan a Powder Trip",
      description: "Find the best upcoming storm window and canyon road status for a ski region.",
      argsSchema: {
        region: completable(z.string().trim().min(1).max(100).describe("Mountain region or state (e.g. Wasatch, Colorado, Japan, Alps)"), completeRegion),
        days: z.string().trim().min(1).max(32).optional().describe("Trip horizon in days (default 3-5)"),
      },
    },
    ({ region, days }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Use get_snow_dashboard and search_resorts for "${region}", then call get_resort_forecast for the top 3 resorts over the next ${days ?? "3-5"} days. Compare Base/Mid/Summit snowfall ranges (p10-p90), snow-to-liquid ratio, ridge wind, and travel corridor status.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "compare-resorts",
    {
      title: "Compare Resorts Side by Side",
      description: "Compare snowfall, snow quality, wind scour, and elevation bands across resorts.",
      argsSchema: {
        resorts: z.string().trim().min(1).max(1000).describe("Comma-separated resort names or slugs (e.g. alta,snowbird,jackson-hole)"),
      },
    },
    ({ resorts }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Search and fetch get_resort_forecast for each resort in "${resorts}". Summarize 24h/48h/7d snowfall (p10/p50/p90), freezing level, ridge wind scour, and model agreement.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "explain-forecast-physics",
    {
      title: "Explain Resort Forecast Physics",
      description: "Break down NWP model spread, 700 hPa DGZ, SLR, and SNOTEL observations for a resort.",
      argsSchema: {
        resort: completable(z.string().trim().min(1).max(100).describe("Resort slug (e.g. alta)"), completeResortSlug),
      },
    },
    ({ resort }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Call get_resort_forecast and get_resort_observations for "${resort}", and read cirque://accuracy/summary. Explain the elevation-band snowfall range, snow density (SLR), upper-air temperature, and nearby SNOTEL ground truth.`,
          },
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-forecast-widget",
    "ui://widget/forecast-card.html",
    {
      title: "Cirque Forecast Card (ChatGPT Apps SDK)",
      description: "Interactive Base, Mid, and Summit snowfall card rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Interactive Base, Mid, and Summit snowfall card with follow-up actions.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": { connect_domains: ["https://api.cirque.ski"], resource_domains: ["https://cirque.ski"] },
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --band: rgba(15,23,42,0.55); --accent: #7dd3fc; }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --band: #f1f5f9; --accent: #0284c7; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 6px; }
  .sub { font-size: 12px; color: var(--muted); margin: 0 0 12px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .band { background: var(--band); border-radius: 10px; padding: 10px; }
  .lbl { font-size: 11px; text-transform: uppercase; color: var(--accent); font-weight: 600; }
  .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
  .actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--border); background: transparent; color: var(--fg); border-radius: 8px; padding: 6px 10px; font-size: 12px; cursor: pointer; }
</style>
</head>
<body>
<div class="card">
  <div class="title" id="name">Cirque Mountain Forecast</div>
  <div class="sub" id="summary">Loading forecast...</div>
  <div class="grid" id="bands"></div>
  <div class="actions">
    <button class="btn" id="btn-obs">Station Observations</button>
    <button class="btn" id="btn-open">Open on cirque.ski</button>
  </div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const out = oa.toolOutput || {};
    const meta = oa.toolResponseMetadata || {};
    const data = out.data || out;
    const slug = typeof data.resortSlug === "string" ? data.resortSlug : "";
    const errMsg = typeof out.message === "string" && out.message ? out.message : "";
    document.getElementById("name").textContent = data.resortName || slug || "Cirque Forecast";
    document.getElementById("summary").textContent = errMsg || (data.briefing && data.briefing.headline) || "Elevation-calibrated snowfall quantiles (p10-p90).";
    const bands = meta.bands || data.bands || {};
    const el = document.getElementById("bands");
    el.replaceChildren();
    ["base", "mid", "summit"].forEach((k) => {
      const b = bands[k];
      if (!b || typeof b !== "object") return;
      const div = document.createElement("div");
      div.className = "band";
      const lbl = document.createElement("div");
      lbl.className = "lbl";
      lbl.textContent = k;
      const val = document.createElement("div");
      val.className = "val";
      const snow48h = b.snow48h && typeof b.snow48h.p50Cm === "number" ? b.snow48h.p50Cm : null;
      const snow7d = b.snow7d && typeof b.snow7d.p50Cm === "number" ? b.snow7d.p50Cm : null;
      val.textContent = snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : (b.snowQuality || "--"));
      div.append(lbl, val);
      el.appendChild(div);
    });
    document.getElementById("btn-obs").onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Check SNOTEL observations and travel corridor for " + (data.resortName || slug || "this resort") });
    document.getElementById("btn-open").onclick = () => {
      if (!oa.openExternal) return;
      const prefix = "https://cirque.ski/forecast/";
      const hasMetaUrl = typeof meta.resortUrl === "string" && meta.resortUrl.startsWith(prefix) && meta.resortUrl.length > prefix.length;
      const href = hasMetaUrl
        ? meta.resortUrl
        : (slug ? prefix + encodeURIComponent(slug) : "https://cirque.ski");
      oa.openExternal({ href });
    };
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`,
        },
      ],
    }),
  );

  server.registerResource(
    "cirque-dashboard-widget",
    "ui://widget/snow-dashboard.html",
    {
      title: "Cirque Snowfall Leaderboard (ChatGPT Apps SDK)",
      description: "Ranked storm snowfall leaderboard rendered inside ChatGPT.",
      mimeType: "text/html+skybridge",
      _meta: {
        "openai/widgetDescription": "Ranked ski resort snowfall leaderboard with quick forecast drill-down.",
        "openai/widgetPrefersBorder": true,
        "openai/widgetCSP": { connect_domains: ["https://api.cirque.ski"], resource_domains: ["https://cirque.ski"] },
        ui: { prefersBorder: true },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html+skybridge",
          text: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { --bg: #0b1e3d; --card: rgba(255,255,255,0.08); --border: rgba(255,255,255,0.14); --fg: #f8fafc; --muted: #cbd5e1; --row: rgba(15,23,42,0.5); }
  [data-theme="light"] { --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0; --fg: #0f172a; --muted: #475569; --row: #f1f5f9; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--fg); padding: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 10px; }
  .row { display: flex; justify-content: space-between; align-items: center; background: var(--row); border-radius: 8px; padding: 8px 10px; margin-bottom: 6px; font-size: 13px; cursor: pointer; }
  .muted { color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
<div class="card">
  <div class="title">Cirque Snowfall Leaders</div>
  <div id="rows"></div>
</div>
<script>
  function render() {
    const oa = window.openai || {};
    document.documentElement.dataset.theme = oa.theme === "light" ? "light" : "dark";
    const out = oa.toolOutput || {};
    const data = out.data || out;
    const leaders = Array.isArray(data.leaders) ? data.leaders.slice(0, 8) : [];
    const el = document.getElementById("rows");
    el.replaceChildren();
    if (typeof out.message === "string" && out.message) {
      const msg = document.createElement("div");
      msg.className = "muted";
      msg.textContent = out.message;
      el.appendChild(msg);
      return;
    }
    if (leaders.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "No snowfall leaders available.";
      el.appendChild(empty);
      return;
    }
    leaders.forEach((r) => {
      if (!r || typeof r !== "object") return;
      const div = document.createElement("div");
      div.className = "row";
      const label = String(r.name || r.slug || "");
      const nameEl = document.createElement("span");
      nameEl.textContent = label;
      const snowEl = document.createElement("span");
      snowEl.className = "muted";
      const snow48h = r.snow48h && typeof r.snow48h.p50Cm === "number" ? r.snow48h.p50Cm : null;
      const snow7d = r.snow7d && typeof r.snow7d.p50Cm === "number" ? r.snow7d.p50Cm : null;
      snowEl.textContent = snow48h !== null ? snow48h + " cm / 48h" : (snow7d !== null ? snow7d + " cm / 7d" : "");
      div.append(nameEl, snowEl);
      div.onclick = () => oa.sendFollowUpMessage && oa.sendFollowUpMessage({ prompt: "Show full Base/Mid/Summit forecast for " + label });
      el.appendChild(div);
    });
  }
  render();
  window.addEventListener("openai:set_globals", render, { passive: true });
</script>
</body>
</html>`,
        },
      ],
    }),
  );

  return server;
}
