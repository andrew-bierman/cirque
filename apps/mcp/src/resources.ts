import { type McpServer, ResourceTemplate, completable } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type McpApiGet, boundedResourceJson, resourceJson } from "./api-client";
import {
  CIRQUE_MODELS,
  explain,
  forecastNote,
  identifier,
  isValidDashboardData,
  isValidLiveSummaryData,
  isValidObservationsData,
  isValidTravelCorridorData,
  noted,
  projectForecastData,
  rankingNote,
  sanitizeTravelData,
  unknownTravelCorridor,
  withMissingReadingsNull,
} from "./sanitizers";
import { RESEARCH_PAPER_MARKDOWN } from "./widgets";

const FALLBACK_RESORTS = ["alta", "snowbird", "jackson-hole", "mammoth-mountain", "niseko"] as const;
const CORRIDORS = [
  "donner-pass-i80",
  "little-cottonwood-canyon",
  "big-cottonwood-canyon",
  "i-70-vail-pass",
] as const;
const REGIONS = [
  "Wasatch",
  "Colorado",
  "Tahoe",
  "Tetons",
  "Pacific Northwest",
  "Alps",
  "Japan",
  "British Columbia",
] as const;

const PLAN_POWDER_TRIP_ARGS = {
  region: completable(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe("Mountain region or state (e.g. Wasatch, Colorado, Japan, Alps)"),
    completeRegion,
  ),
  days: z.string().trim().min(1).max(20).optional().describe("Trip horizon in days (default 3-5)"),
};
const COMPARE_RESORTS_PROMPT_SCHEMA = {
  resorts: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe("Comma-separated resort names or slugs (e.g. alta,snowbird,jackson-hole)"),
};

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

export function registerCirqueResourcesAndPrompts(server: McpServer, get: McpApiGet): void {
  async function completeResortSlug(value: string): Promise<string[]> {
    const q = typeof value === "string" ? value.trim() : "";
    if (!q) return [...FALLBACK_RESORTS];
    if (q.length > 100) return [];
    const res = await get("/v1/resorts/search", { q }, true);
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    const seen = new Set<string>();
    const slugs: string[] = [];
    for (const item of results) {
      if (!item || typeof item !== "object" || !("slug" in item)) continue;
      const candidate = (item as { slug: unknown }).slug;
      if (typeof candidate !== "string" || !identifier.safeParse(candidate).success) continue;
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      slugs.push(candidate);
      if (slugs.length >= 10) break;
    }
    if (slugs.length > 0) return slugs;
    const lower = q.toLowerCase();
    return FALLBACK_RESORTS.filter((s) => s.includes(lower));
  }

  server.registerResource(
    "cirque-accuracy-summary",
    "cirque://accuracy/summary",
    {
      title: "Cirque Accuracy & Verification Summary",
      description:
        "Live operational verification ledger plus holdout benchmarks for the production models cirque-3.0-conus and cirque-3.0-global.",
      mimeType: "application/json",
    },
    async (uri, ctx) => {
      const res = await get("/v1/accuracy/live-summary", undefined, false, ctx.mcpReq.signal);
      const validLive = res.data && isValidLiveSummaryData(res.data) ? res.data : null;
      if (!validLive) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({
            status: "unknown",
            reason,
            message: explain(reason),
            source: res.source,
            models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
            holdoutConus: CIRQUE_MODELS.conus,
            holdoutGlobal: CIRQUE_MODELS.global,
            liveSummary: { status: "unknown", reason, message: explain(reason) },
          }),
        );
      }
      return boundedResourceJson(
        uri,
        {
          source: res.source,
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          liveSummary: validLive,
        },
        () => ({
          status: "unknown",
          reason: "response_too_large",
          message: explain("response_too_large"),
          source: res.source,
          models: `${CIRQUE_MODELS.conus.id} / ${CIRQUE_MODELS.global.id}`,
          holdoutConus: CIRQUE_MODELS.conus,
          holdoutGlobal: CIRQUE_MODELS.global,
          liveSummary: {
            status: "unknown",
            reason: "response_too_large",
            message: explain("response_too_large"),
          },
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
      if (!res.data || !isValidDashboardData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...res.data, source: res.source, ...noted(rankingNote(res.data.leaders)) },
        () => ({
          status: "unknown",
          source: res.source,
          reason: "response_too_large",
          message: explain("response_too_large"),
        }),
      );
    },
  );

  server.registerResource(
    "cirque-research-paper",
    "cirque://research/paper",
    {
      title: "Cirque Research Paper & LLM Index",
      description:
        "Links and summary for the Cirque white paper, CirqueBench datasets, and .md/.json LLM endpoints.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: RESEARCH_PAPER_MARKDOWN,
        },
      ],
    }),
  );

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
    async (uri, { slug }, ctx) => {
      const param = Array.isArray(slug) ? slug[0] : slug;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        return boundedResourceJson(
          uri,
          {
            status: "unknown",
            source: { url: uri.href },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          },
          () => ({
            status: "unknown",
            source: { url: "cirque://resorts/{slug}/forecast" },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          }),
        );
      }
      const res = await get(`/v1/resorts/${valid.data}/forecast`, undefined, false, ctx.mcpReq.signal);
      const projected = res.data ? projectForecastData(res.data, true, true) : null;
      if (!projected) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...projected.data, source: res.source, ...noted(forecastNote(projected.data)) },
        () => ({
          status: "unknown",
          source: res.source,
          reason: "response_too_large",
          message: explain("response_too_large"),
        }),
      );
    },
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
    async (uri, { slug }, ctx) => {
      const param = Array.isArray(slug) ? slug[0] : slug;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        return boundedResourceJson(
          uri,
          {
            status: "unknown",
            source: { url: uri.href },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          },
          () => ({
            status: "unknown",
            source: { url: "cirque://resorts/{slug}/observations" },
            reason: "invalid_slug",
            message: explain("invalid_slug"),
          }),
        );
      }
      const res = await get(
        `/v1/resorts/${valid.data}/observations`,
        undefined,
        false,
        ctx.mcpReq.signal,
      );
      if (!res.data || !isValidObservationsData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify({ status: "unknown", source: res.source, reason, message: explain(reason) }),
        );
      }
      return boundedResourceJson(
        uri,
        { ...withMissingReadingsNull(res.data), source: res.source },
        () => ({
          status: "unknown",
          source: res.source,
          reason: "response_too_large",
          message: explain("response_too_large"),
        }),
      );
    },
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
    async (uri, { corridor }, ctx) => {
      const param = Array.isArray(corridor) ? corridor[0] : corridor;
      const valid = identifier.safeParse(param);
      if (!valid.success) {
        const safeId = typeof param === "string" ? param.slice(0, 100) : "";
        return boundedResourceJson(
          uri,
          unknownTravelCorridor(safeId, "invalid_corridor", { url: uri.href }),
          () => unknownTravelCorridor(safeId, "invalid_corridor", { url: "cirque://corridors/{corridor}" }),
        );
      }
      const res = await get(
        `/v1/travel/corridors/${valid.data}`,
        undefined,
        false,
        ctx.mcpReq.signal,
      );
      if (!res.data || !isValidTravelCorridorData(res.data)) {
        const reason = res.data ? "invalid_response" : (res.reason ?? "upstream_unavailable");
        return resourceJson(
          uri,
          JSON.stringify(unknownTravelCorridor(valid.data, reason, res.source)),
        );
      }
      return boundedResourceJson(
        uri,
        { ...sanitizeTravelData(res.data), source: res.source },
        () => unknownTravelCorridor(valid.data, "response_too_large", res.source),
      );
    },
  );

  server.registerPrompt(
    "plan-powder-trip",
    {
      title: "Plan a Powder Trip",
      description: "Find the best upcoming storm window and canyon road status for a ski region.",
      argsSchema: PLAN_POWDER_TRIP_ARGS,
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
      argsSchema: COMPARE_RESORTS_PROMPT_SCHEMA,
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
        // `completable()` defines a non-configurable property on the schema instance, so
        // per-server completion callbacks require a fresh schema instance per server.
        resort: completable(
          z.string().trim().min(1).max(100).describe("Resort slug (e.g. alta)"),
          completeResortSlug,
        ),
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
}
