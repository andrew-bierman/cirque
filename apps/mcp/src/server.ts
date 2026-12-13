import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const DEFAULT_API = "https://api.cirque.ski";
const MAX_API_BYTES = 512 * 1024;
const MAX_RESULT_BYTES = 32 * 1024;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const identifier = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const obj = z.object({}).catchall(z.unknown());
type JsonObject = Record<string, unknown>;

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

function output(value: JsonObject, isError = false, serialized = JSON.stringify(value)) {
  return {
    content: [{ type: "text" as const, text: serialized }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
  };
}

function boundedOutput(value: JsonObject, onOversized: () => ReturnType<typeof output>) {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return onOversized();
  }
  return new TextEncoder().encode(serialized).byteLength > MAX_RESULT_BYTES
    ? onOversized()
    : output(value, false, serialized);
}

async function readApiBody(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_API_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** Thin adapter. Travel freshness and regulatory status belong to Cirque's API, not MCP. */
export function createCirqueServer(api = DEFAULT_API, fetchFn: typeof fetch = fetch): McpServer {
  const base = apiOrigin(api);
  const server = new McpServer({ name: "cirque", version: "0.1.0" });

  async function get(path: string, query?: Record<string, string>, collection = false) {
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    const source = { url: url.href, retrievedAt: new Date().toISOString() };
    try {
      const res = await fetchFn(url, {
        signal: AbortSignal.timeout(7_000),
        redirect: "manual",
        headers: { accept: "application/json" },
      });
      source.retrievedAt = new Date().toISOString();
      if (!res.ok) return { source, reason: res.status === 404 ? "not_found" : "upstream_unavailable" } as const;
      if (!res.body) return { source, reason: "invalid_response" } as const;
      const text = await readApiBody(res.body);
      if (text === null) return { source, reason: "response_too_large" } as const;
      const payload: unknown = JSON.parse(text);
      const parsed = obj.safeParse(collection && Array.isArray(payload) ? { results: payload } : collection ? null : payload);
      if (!parsed.success) return { source, reason: "invalid_response" } as const;
      return { source, data: parsed.data } as const;
    } catch {
      return { source, reason: "upstream_unavailable" } as const;
    }
  }

  function result({ source, data, reason }: { source: JsonObject; data?: JsonObject; reason?: string }) {
    return data
      ? boundedOutput({ source, data }, () => output({ status: "unknown", reason: "response_too_large", source }, true))
      : output({ status: "unknown", reason, source }, true);
  }

  server.registerTool(
    "search_resorts",
    {
      description: "Find a resort slug by name or region. Use the slug for forecast and station observations.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(100) }),
      annotations: readOnly,
    },
    async ({ query }) => result(await get("/v1/resorts/search", { q: query }, true)),
  );

  server.registerTool(
    "get_resort_forecast",
    {
      description: "Read Cirque's modeled storm briefing, separated from station observations or road weather.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
      _meta: {
        "openai/outputTemplate": "ui://widget/forecast-card.html",
        "openai/toolInvocation/invoking": "Checking mountain forecast...",
        "openai/toolInvocation/invoked": "Forecast ready",
      },
    },
    async ({ resort }) => {
      const res = await get(`/v1/resorts/${resort}/forecast`);
      if (!res.data) return result(res);
      const { resortSlug, resortName, region, timezone, briefing, provenance } = res.data;
      if (typeof resortSlug !== "string" || !obj.safeParse(briefing).success || !obj.safeParse(provenance).success) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      // Do not flood the context with full model series; the source links to the full output.
      return result({ source: res.source, data: { resortSlug, resortName, region, timezone, briefing, provenance } });
    },
  );

  server.registerTool(
    "get_resort_observations",
    {
      description: "Read snow and weather as measured at nearby stations. These are not resort-reported snowfall or road snow.",
      inputSchema: z.object({ resort: identifier }),
      annotations: readOnly,
    },
    async ({ resort }) => {
      const res = await get(`/v1/resorts/${resort}/observations`);
      if (res.data && (!Array.isArray(res.data.stations) || typeof res.data.updatedAt !== "string")) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerTool(
    "get_travel_corridor",
    {
      description: "Read sourced road observations, traction orders, and closures separately. Pilot IDs include little-cottonwood-canyon and big-cottonwood-canyon. Unknown is not clear or open; follow posted signs and officers.",
      inputSchema: z.object({ corridor: identifier }),
      annotations: readOnly,
    },
    async ({ corridor }) => {
      const res = await get(`/v1/travel/corridors/${corridor}`);
      const data = res.data;
      const hasStatus = (v: unknown) => {
        const parsed = obj.safeParse(v);
        return parsed.success && typeof parsed.data.status === "string";
      };
      const unknown = (reason: string) => ({
        status: "unknown",
        reason,
        corridor: { id: corridor },
        road: { status: "unknown" },
        traction: { status: "unknown" },
        closure: { status: "unknown" },
        source: res.source,
      });
      if (data && obj.safeParse(data.corridor).success && typeof data.checkedAt === "string" &&
        hasStatus(data.road) && hasStatus(data.traction) && hasStatus(data.closure)) {
        return boundedOutput({ source: res.source, data }, () => output(unknown("response_too_large")));
      }
      return output(unknown(res.reason ?? "invalid_response"));
    },
  );

  server.registerTool(
    "get_snow_dashboard",
    {
      description: "Read the ranked snow forecast dashboard across tracked resorts, optionally filtered by resort slugs and limited to top leaders.",
      inputSchema: z.object({
        slugs: z
          .union([
            z
              .string()
              .trim()
              .min(1)
              .max(1000)
              .refine(
                (value) => {
                  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
                  return parts.length > 0 && parts.every((part) => identifier.safeParse(part).success);
                },
                { message: "slugs must be a comma-separated list of valid resort identifiers" },
              ),
            z.array(identifier).min(1).max(40),
          ])
          .optional(),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      annotations: readOnly,
    },
    async ({ slugs, limit }) => {
      const query: Record<string, string> = {};
      if (slugs !== undefined) {
        query.slugs = Array.isArray(slugs)
          ? slugs.join(",")
          : slugs.split(",").map((s) => s.trim()).filter(Boolean).join(",");
      }
      if (limit !== undefined) {
        query.limit = String(limit);
      }
      const res = await get("/v1/dashboard", query);
      if (res.data && (!Array.isArray(res.data.leaders) || typeof res.data.generatedAt !== "string")) {
        return result({ source: res.source, reason: "invalid_response" });
      }
      return result(res);
    },
  );

  server.registerResource(
    "cirque-accuracy-summary",
    "cirque://accuracy/summary",
    {
      title: "Cirque Accuracy & Verification Summary",
      description: "Live D1 operational verification ledger and Cirque-1 chronological holdout benchmarks.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await get("/v1/accuracy/live-summary");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                source: res.source,
                holdoutConus: {
                  model: "Cirque-1.4-Edge-CONUS",
                  crpsCm: 2.61,
                  maeCm: 4.13,
                  coverage80pct: 0.808,
                  emosCrpsCm: 2.79,
                },
                holdoutGlobal: {
                  model: "Cirque-1.6-Edge-Global",
                  crpsCm: 4.18,
                  maeCm: 6.07,
                  coverage80pct: 0.807,
                },
                liveSummary: res.data ?? { reason: res.reason ?? "unavailable" },
              },
              null,
              2,
            ),
          },
        ],
      };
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
    async (uri) => {
      const res = await get("/v1/dashboard");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(res.data ?? { source: res.source, reason: res.reason ?? "unavailable" }, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "cirque-research-paper",
    "cirque://research/paper",
    {
      title: "Cirque-1 White Paper & LLM Index",
      description: "Links and summary for Cirque-1 white paper, CirqueBench datasets, and .md/.json LLM endpoints.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# Cirque-1: Physics-Informed Conformal Distillation for Mountain Snowfall",
            "",
            "- **White Paper (Web & Markdown):** https://cirque.ski/research · https://cirque.ski/research.md",
            "- **LLM Index:** https://cirque.ski/llms.txt · https://cirque.ski/llms-full.txt",
            "- **Hugging Face Datasets (`CirqueBench`, CC-BY-SA-4.0):** https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km",
            "- **Hugging Face Weights (`Cirque-1`, GPL-3.0-or-later):** https://huggingface.co/andrewbierman/cirque-1-edge",
          ].join("\n"),
        },
      ],
    }),
  );

  server.registerPrompt(
    "plan-powder-trip",
    {
      title: "Plan a Powder Trip",
      description: "Find the best upcoming storm window and canyon road status for a ski region.",
      argsSchema: {
        region: z.string().min(1).describe("Mountain region or state (e.g. Wasatch, Colorado, Japan, Alps)"),
        days: z.string().optional().describe("Trip horizon in days (default 3-5)"),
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
        resorts: z.string().min(1).describe("Comma-separated resort names or slugs (e.g. alta,snowbird,jackson-hole)"),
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
        resort: z.string().min(1).describe("Resort slug (e.g. alta)"),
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
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0b1e3d; color: #f8fafc; padding: 14px; }
  .card { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14); border-radius: 14px; padding: 14px; }
  .title { font-size: 16px; font-weight: 700; margin: 0 0 6px; }
  .sub { font-size: 12px; color: #cbd5e1; margin: 0 0 12px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .band { background: rgba(15,23,42,0.55); border-radius: 10px; padding: 10px; }
  .lbl { font-size: 11px; text-transform: uppercase; color: #7dd3fc; font-weight: 600; }
  .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
</style>
</head>
<body>
<div class="card">
  <div class="title" id="name">Cirque Mountain Forecast</div>
  <div class="sub" id="summary">Loading forecast...</div>
  <div class="grid" id="bands"></div>
</div>
<script>
  const out = (window.openai && window.openai.toolOutput) || {};
  const data = out.data || out;
  document.getElementById("name").textContent = data.resortName || data.resortSlug || "Cirque Forecast";
  document.getElementById("summary").textContent = (data.briefing && data.briefing.summary) || "Elevation-calibrated snowfall quantiles (p10-p90).";
  const bands = data.bands || {};
  const el = document.getElementById("bands");
  ["base", "mid", "summit"].forEach((k) => {
    const b = bands[k];
    if (!b) return;
    const div = document.createElement("div");
    div.className = "band";
    const snow = b.snow48hCm != null ? b.snow48hCm + " cm / 48h" : (b.snowQuality || "--");
    div.innerHTML = '<div class="lbl">' + k + '</div><div class="val">' + snow + '</div>';
    el.appendChild(div);
  });
</script>
</body>
</html>`,
        },
      ],
    }),
  );

  return server;
}
