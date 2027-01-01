import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import {
  DEFAULT_API,
  apiOrigin,
  boundedOutput,
  clearMcpApiCache,
  createMcpApiGet,
  output,
  toolResult,
} from "./api-client";
import type { PowderAlertCandidate, PowderAlertRule } from "./powder-alerts";
import { registerCirqueResourcesAndPrompts } from "./resources";
import {
  ALERT_NOTES,
  CIRQUE_MODELS,
  type JsonObject,
  POWDER_ALERTS_TOOL_INPUT,
  SLUGS_15_SCHEMA,
  UNKNOWN_ALERT_STATUS_NOTE,
  chunkSlugsForCompare,
  explain,
  forecastNote,
  formatSlugsQuery,
  identifier,
  isPlainObject,
  isStale,
  isValidDashboardData,
  isValidLiveSummaryData,
  isValidObservationsData,
  isValidScorecardData,
  isValidTravelCorridorData,
  projectForecastData,
  rankingNote,
  sanitizeTravelData,
  summarizeBands,
  unknownTravelCorridor,
  withMissingReadingsNull,
} from "./sanitizers";
import { registerCirqueWidgets } from "./widgets";

export { CIRQUE_MODELS, apiOrigin, clearMcpApiCache, sanitizeTravelData, summarizeBands };

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const SEARCH_RESORTS_INPUT = z.object({ query: z.string().trim().min(1).max(100) });
const RESORT_INPUT = z.object({ resort: identifier });
const CORRIDOR_INPUT = z.object({ corridor: identifier });
const DASHBOARD_INPUT = z.object({
  slugs: SLUGS_15_SCHEMA.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
const POINT_FORECAST_INPUT = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  elevationM: z.number().min(-500).max(9000).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  region: z.string().trim().min(1).max(128).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
});
const COMPARE_INPUT = z.object({ slugs: SLUGS_15_SCHEMA.optional() });
const EMPTY_INPUT = z.object({});

const FORECAST_TOOL_META = {
  "openai/outputTemplate": "ui://widget/forecast-card.html",
  "openai/widgetAccessible": true,
  "openai/resultCanProduceWidget": true,
  "openai/toolInvocation/invoking": "Checking mountain forecast...",
  "openai/toolInvocation/invoked": "Forecast ready",
  ui: { resourceUri: "ui://widget/forecast-card.html" },
};

const DASHBOARD_TOOL_META = {
  "openai/outputTemplate": "ui://widget/snow-dashboard.html",
  "openai/widgetAccessible": true,
  "openai/resultCanProduceWidget": true,
  "openai/toolInvocation/invoking": "Ranking storm leaders...",
  "openai/toolInvocation/invoked": "Snowfall leaderboard ready",
  ui: { resourceUri: "ui://widget/snow-dashboard.html" },
};

/** Thin adapter. Travel freshness and regulatory status belong to Cirque's API, not MCP. */
export function createCirqueServer(api = DEFAULT_API, fetchFn: typeof fetch = fetch): McpServer {
  const base = apiOrigin(api);
  const get = createMcpApiGet(base, fetchFn);
  const server = new McpServer({
    name: "cirque",
    title: "Cirque Mountain Weather",
    version: pkg.version,
    websiteUrl: "https://cirque.ski",
    icons: [{ src: "https://cirque.ski/cirque-icon.png", mimeType: "image/png" }],
  });

  server.registerTool(
    "search_resorts",
    {
      title: "Search Ski Resorts",
      description:
        "Find a resort slug by name or region. Use the slug for forecast and station observations.",
      inputSchema: SEARCH_RESORTS_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ query }, ctx) =>
      toolResult(await get("/v1/resorts/search", { q: query }, true, ctx.mcpReq.signal)),
  );

  server.registerTool(
    "get_resort_forecast",
    {
      title: "Get Resort Forecast",
      description:
        "Read Cirque's modeled storm briefing, separated from station observations or road weather.",
      inputSchema: RESORT_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: FORECAST_TOOL_META,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/forecast`, undefined, false, ctx.mcpReq.signal);
      if (!res.data) return toolResult(res);
      const projected = projectForecastData(res.data, false);
      if (!projected) return toolResult({ source: res.source, reason: "invalid_response" });
      // Keep structuredContent lean for LLM context; pass compact UI-only band summary in _meta (toolResponseMetadata).
      return toolResult(
        { source: res.source, data: projected.data, note: forecastNote(projected.data) },
        {
          resortUrl: `https://cirque.ski/forecast/${encodeURIComponent(projected.resortSlug)}`,
          ...(projected.bands ? { bands: projected.bands } : {}),
        },
      );
    },
  );

  server.registerTool(
    "get_resort_observations",
    {
      title: "Get Station Observations",
      description:
        "Read snow and weather as measured at nearby stations. These are not resort-reported snowfall or road snow. A null value or a station in unavailableStations was not reported; never treat it as zero.",
      inputSchema: RESORT_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ resort }, ctx) => {
      const res = await get(
        `/v1/resorts/${resort}/observations`,
        undefined,
        false,
        ctx.mcpReq.signal,
      );
      if (!res.data) return toolResult(res);
      if (!isValidObservationsData(res.data)) {
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      return toolResult({ source: res.source, data: withMissingReadingsNull(res.data) });
    },
  );

  server.registerTool(
    "get_travel_corridor",
    {
      title: "Get Canyon Travel Corridor",
      description:
        "Read sourced road observations, traction orders, closures, and alerts separately. Corridor IDs include donner-pass-i80, little-cottonwood-canyon, big-cottonwood-canyon, and i-70-vail-pass. Unknown is not clear or open; follow posted signs and officers.",
      inputSchema: CORRIDOR_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ corridor }, ctx) => {
      const res = await get(
        `/v1/travel/corridors/${corridor}`,
        undefined,
        false,
        ctx.mcpReq.signal,
      );
      if (res.data && isValidTravelCorridorData(res.data)) {
        return boundedOutput(
          { source: res.source, data: sanitizeTravelData(res.data) },
          () => output(unknownTravelCorridor(corridor, "response_too_large", res.source), true),
        );
      }
      return output(
        unknownTravelCorridor(corridor, res.reason ?? "invalid_response", res.source),
        true,
      );
    },
  );

  server.registerTool(
    "get_snow_dashboard",
    {
      title: "Get Snowfall Dashboard",
      description:
        "Read the ranked snow forecast dashboard across tracked resorts, optionally filtered by resort slugs and limited to top leaders. Resorts in unavailableSlugs have no current forecast; that does not mean no snow. Resorts marked stale show an older forecast, made at generatedAt.",
      inputSchema: DASHBOARD_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
      _meta: DASHBOARD_TOOL_META,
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
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      return toolResult({ ...res, note: rankingNote(res.data?.leaders) });
    },
  );

  server.registerTool(
    "get_point_forecast",
    {
      title: "Get Point Forecast",
      description:
        "Read Cirque's elevation-calibrated forecast for any latitude/longitude worldwide, separated from station observations or road weather.",
      inputSchema: POINT_FORECAST_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ lat, lon, elevationM, name, region, timezone }, ctx) => {
      const query: Record<string, string> = { lat: String(lat), lon: String(lon) };
      if (elevationM !== undefined) query.elevationM = String(elevationM);
      if (name !== undefined) query.name = name;
      if (region !== undefined) query.region = region;
      if (timezone !== undefined) query.timezone = timezone;
      const res = await get("/v1/forecast/point", query, false, ctx.mcpReq.signal);
      if (!res.data) return toolResult(res);
      const projected = projectForecastData(res.data, true);
      if (!projected) return toolResult({ source: res.source, reason: "invalid_response" });
      return toolResult(
        { source: res.source, data: projected.data, note: forecastNote(projected.data) },
        projected.bands ? { bands: projected.bands } : undefined,
      );
    },
  );

  server.registerTool(
    "get_resort_alerts",
    {
      title: "Get Resort Weather Alerts",
      description:
        "Read active NOAA/NWS weather alerts for a tracked US resort slug. An empty list means no alerts only when status is current; unavailable and not_covered are not all-clear.",
      inputSchema: RESORT_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ resort }, ctx) => {
      const res = await get(`/v1/resorts/${resort}/alerts`, undefined, false, ctx.mcpReq.signal);
      if (
        res.data &&
        (typeof res.data.resortSlug !== "string" ||
          !Array.isArray(res.data.alerts) ||
          typeof res.data.updatedAt !== "string")
      ) {
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      if (!res.data) return toolResult(res);
      const { status } = res.data;
      const note =
        typeof status === "string" && Object.hasOwn(ALERT_NOTES, status)
          ? ALERT_NOTES[status]
          : UNKNOWN_ALERT_STATUS_NOTE;
      return toolResult({ source: res.source, data: res.data, note });
    },
  );

  server.registerTool(
    "get_resort_track_record",
    {
      title: "Get Forecast Track Record",
      description:
        "Read how recent Cirque 24-hour forecasts for a resort compared with the snow that then fell, one per day for up to 14 days. Always report truthNote with the numbers. Only `days` are graded, against new snow measured at a station (not resort-reported). `ungradedDays` have no trustworthy observation: never call them hits or misses, or say no snow fell; modelEstimateCm is an estimate, not a measurement. A null score means there is nothing to score yet, not a poor result.",
      inputSchema: RESORT_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ resort }, ctx) => {
      const res = await get(
        `/v1/resorts/${resort}/track-record`,
        undefined,
        false,
        ctx.mcpReq.signal,
      );
      if (
        res.data &&
        (typeof res.data.truthNote !== "string" ||
          typeof res.data.headline !== "string" ||
          !Array.isArray(res.data.days))
      ) {
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      return toolResult(res);
    },
  );

  server.registerTool(
    "compare_resorts",
    {
      title: "Compare Resorts",
      description:
        "Compare snowfall, snow quality, wind hold risk, and confidence side by side for up to 15 tracked resort slugs. Resorts in unavailableSlugs have no current forecast; that does not mean no snow. Resorts marked stale show an older forecast, made at generatedAt.",
      inputSchema: COMPARE_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ slugs }, ctx) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = formatSlugsQuery(slugs);
      }
      const res = await get("/v1/compare", query, true, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.results)) {
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      return toolResult({ ...res, note: rankingNote(res.data?.results) });
    },
  );

  server.registerTool(
    "evaluate_powder_alerts",
    {
      title: "Evaluate Powder Alert Rules",
      description:
        "Check powder alert rules you supply against Cirque's current mid-mountain forecasts. A resort matches when its 24h p50 snowfall (cm) and powder score both meet at least one enabled rule. The server stores no rules or user state; pass them on each call. resortSlug null or omitted watches every compared resort. Same semantics as the Cirque web and mobile powder alerts. Resorts in unavailableSlugs were not checked. Resorts in staleSlugs were checked against an older forecast. Rules scoped to more resorts than one compare request allows are split across requests, and the call fails rather than answering for only part of them.",
      inputSchema: POWDER_ALERTS_TOOL_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ rules, slugs }, ctx) => {
      const enabled: PowderAlertRule[] = [];
      let allEnabledScoped = true;
      let scopedSet: Set<string> | undefined;
      for (let i = 0; i < rules.length; i += 1) {
        const rule = rules[i]!;
        if (!rule.isEnabled) continue;
        const resortSlug = rule.resortSlug ?? null;
        enabled.push({
          id: rule.id ?? `rule-${i + 1}`,
          resortSlug,
          minSnow24hCm: rule.minSnow24hCm,
          minPowderScore: rule.minPowderScore,
          isEnabled: true,
        });
        if (resortSlug === null) {
          allEnabledScoped = false;
        } else if (allEnabledScoped) {
          if (!scopedSet) scopedSet = new Set();
          scopedSet.add(resortSlug);
        }
      }
      // Scoped rules only need their own resorts; a wildcard rule needs the API's default set.
      const scoped =
        enabled.length > 0 && allEnabledScoped && scopedSet ? Array.from(scopedSet) : [];
      const requested =
        slugs !== undefined ? formatSlugsQuery(slugs).split(",").filter(Boolean) : scoped;
      // Every requested resort has to be compared, so a long list is split across requests
      // instead of silently falling back to the API's default set.
      const queries: Array<Record<string, string>> =
        requested.length > 0
          ? chunkSlugsForCompare(requested).map((csv) => ({ slugs: csv }))
          : [{}];
      const responses = await Promise.all(
        queries.map((query) => get("/v1/compare", query, true, ctx.mcpReq.signal)),
      );
      for (let i = 0; i < responses.length; i += 1) {
        const res = responses[i]!;
        if (!res.data || !Array.isArray(res.data.results)) {
          // A partial answer would read as a check of every rule, so one failed request fails the call.
          return toolResult({
            source: res.source,
            reason: res.data ? "invalid_response" : res.reason,
          });
        }
      }

      const candidates: Array<JsonObject & PowderAlertCandidate> = [];
      const staleSlugs: string[] = [];
      let unavailableSet: Set<string> | undefined;
      for (let i = 0; i < responses.length; i += 1) {
        const data = responses[i]!.data!;
        const results = data.results as unknown[];
        for (let j = 0; j < results.length; j += 1) {
          const item = results[j];
          if (
            isPlainObject(item) &&
            typeof item.slug === "string" &&
            typeof item.powderScore === "number" &&
            Number.isFinite(item.powderScore) &&
            isPlainObject(item.snow24h) &&
            typeof item.snow24h.p50Cm === "number" &&
            Number.isFinite(item.snow24h.p50Cm)
          ) {
            const candidate = item as JsonObject & PowderAlertCandidate;
            candidates.push(candidate);
            if (isStale(candidate)) staleSlugs.push(candidate.slug);
          }
        }
        const rawUnavailable = data.unavailableSlugs;
        if (Array.isArray(rawUnavailable)) {
          for (let j = 0; j < rawUnavailable.length; j += 1) {
            const slug = rawUnavailable[j];
            if (typeof slug === "string") {
              if (!unavailableSet) unavailableSet = new Set();
              unavailableSet.add(slug);
            }
          }
        }
      }

      const matches: Array<{
        slug: string;
        name: string;
        snow24hP50Cm: number;
        powderScore: number;
        generatedAt?: string;
        stale?: true;
        matchedRuleIds: string[];
      }> = [];
      if (enabled.length > 0) {
        for (let i = 0; i < candidates.length; i += 1) {
          const item = candidates[i]!;
          const snow = item.snow24h.p50Cm;
          const score = item.powderScore;
          let matchedRuleIds: string[] | undefined;
          for (let j = 0; j < enabled.length; j += 1) {
            const rule = enabled[j]!;
            if (
              (rule.resortSlug === null || rule.resortSlug === item.slug) &&
              snow >= rule.minSnow24hCm &&
              score >= rule.minPowderScore
            ) {
              if (!matchedRuleIds) matchedRuleIds = [];
              matchedRuleIds.push(rule.id);
            }
          }
          if (matchedRuleIds) {
            matches.push({
              slug: item.slug,
              name: typeof item.name === "string" ? item.name : item.slug,
              snow24hP50Cm: snow,
              powderScore: score,
              ...(typeof item.generatedAt === "string" ? { generatedAt: item.generatedAt } : {}),
              ...(isStale(item) ? { stale: true } : {}),
              matchedRuleIds,
            });
          }
        }
        matches.sort((a, b) => b.snow24hP50Cm - a.snow24hP50Cm || b.powderScore - a.powderScore);
      }
      const unavailableSlugs = unavailableSet ? Array.from(unavailableSet) : [];
      const source =
        responses.length === 1
          ? responses[0]!.source
          : {
              urls: responses.map((res) => res.source.url),
              retrievedAt: responses[responses.length - 1]!.source.retrievedAt,
            };
      return toolResult({
        source,
        data: {
          evaluated: candidates.length,
          matches,
          ...(staleSlugs.length > 0 ? { staleSlugs } : {}),
          ...(unavailableSlugs.length > 0 ? { unavailableSlugs } : {}),
        },
        note: rankingNote(candidates),
      });
    },
  );

  server.registerTool(
    "list_travel_corridors",
    {
      title: "List Travel Corridors",
      description: "List all curated canyon and mountain pass travel corridors monitored by Cirque.",
      inputSchema: EMPTY_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (_args, ctx) => {
      const res = await get("/v1/travel/corridors", undefined, false, ctx.mcpReq.signal);
      if (res.data && !Array.isArray(res.data.corridors)) {
        return toolResult({ source: res.source, reason: "invalid_response" });
      }
      return toolResult(res);
    },
  );

  server.registerTool(
    "get_accuracy_summary",
    {
      title: "Get Accuracy & Verification Summary",
      description:
        "Read Cirque's offline benchmark scorecard, live D1 verification summary, and production holdout metrics.",
      inputSchema: EMPTY_INPUT,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (_args, ctx) => {
      const [scorecardRes, liveRes] = await Promise.all([
        get("/v1/accuracy", undefined, false, ctx.mcpReq.signal),
        get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal),
      ]);
      const scorecardData =
        scorecardRes.data && isValidScorecardData(scorecardRes.data) ? scorecardRes.data : null;
      const scorecardReason = scorecardData
        ? undefined
        : scorecardRes.data
          ? "invalid_response"
          : (scorecardRes.reason ?? "upstream_unavailable");
      const liveData = liveRes.data && isValidLiveSummaryData(liveRes.data) ? liveRes.data : null;
      const liveReason = liveData
        ? undefined
        : liveRes.data
          ? "invalid_response"
          : (liveRes.reason ?? "upstream_unavailable");
      const combinedSource = { scorecard: scorecardRes.source, liveSummary: liveRes.source };

      if (!scorecardData && !liveData) {
        const reason =
          liveReason === scorecardReason
            ? (liveReason ?? "upstream_unavailable")
            : (liveReason ?? scorecardReason ?? "upstream_unavailable");
        return output(
          {
            status: "unknown",
            reason,
            message: explain(reason),
            source: combinedSource,
            errors: {
              scorecard: { reason: scorecardReason, message: explain(scorecardReason) },
              liveSummary: { reason: liveReason, message: explain(liveReason) },
            },
          },
          true,
        );
      }

      const errors: JsonObject = {};
      if (scorecardReason) {
        errors.scorecard = { reason: scorecardReason, message: explain(scorecardReason) };
      }
      if (liveReason) {
        errors.liveSummary = { reason: liveReason, message: explain(liveReason) };
      }
      return toolResult({
        source: combinedSource,
        data: {
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          scorecard: scorecardData,
          liveSummary: liveData,
          ...(Object.keys(errors).length > 0 ? { errors } : {}),
        },
      });
    },
  );

  registerCirqueResourcesAndPrompts(server, get);
  registerCirqueWidgets(server);

  return server;
}
