import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { fileURLToPath } from "node:url";

const checkedAt = "2026-12-11T21:00:00Z";
const corridor = {
  corridor: { id: "little-cottonwood-canyon", roadway: "SR-210", provider: "udot" },
  checkedAt,
  road: { status: "unknown", observations: [], source: { url: "https://roads.example", updatedAt: null } },
  traction: { status: "unknown", source: { url: "https://orders.example", updatedAt: null } },
  closure: { status: "closed", events: [], source: { url: "https://incidents.example", updatedAt: checkedAt } },
};
const requests: string[] = [];
const fixtures: Record<string, unknown> = {
  "/v1/resorts/search?q=Alta+%26+Snowbird": [{ slug: "alta" }],
  "/v1/resorts/alta/forecast": {
    resortSlug: "alta", briefing: { summary: "Model forecast" },
    provenance: { generatedAt: checkedAt }, bands: { summit: { hourly: ["omitted"] } },
  },
  "/v1/resorts/alta/observations": { resortSlug: "alta", stations: [], updatedAt: checkedAt },
  "/v1/travel/corridors/little-cottonwood-canyon": corridor,
  "/v1/travel/corridors/big-cottonwood-canyon": {},
  "/v1/travel/corridors/donner-pass-i80": {
    corridor: { id: "donner-pass-i80", roadway: "I-80", provider: "caltrans" },
    checkedAt,
    road: { status: "unknown", observations: [], source: { url: "https://roads.example", updatedAt: null }, reason: "no_qualified_keyless_feed" },
    traction: { status: "unknown", publishedOrder: null, source: { url: "https://orders.example", updatedAt: null }, reason: "no_qualified_timestamped_bulletin" },
    closure: { status: "unknown", events: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "no_qualified_keyless_feed" },
    alerts: { status: "unknown", items: [], source: { url: "https://incidents.example", updatedAt: null }, reason: "feed_unavailable" },
  },
  "/v1/accuracy/live-summary": { verified: 12 },
  "/v1/resorts/broken/observations": "not a JSON object",
  "/v1/dashboard": {
    generatedAt: checkedAt,
    engineVersion: "0.5.1",
    leaders: [{ slug: "alta", name: "Alta" }, { slug: "snowbird", name: "Snowbird" }],
    totalResortsTracked: 40,
    activeStormCount: 2,
    maxSnow7dCm: 42.5,
    topResortSlug: "alta",
    summaryHeadline: "2 active storms (>=15 cm 7d) across 40 tracked resorts; Alta leads with 42.5 cm.",
  },
  "/v1/dashboard?slugs=alta%2Csnowbird&limit=1": {
    generatedAt: checkedAt,
    engineVersion: "0.5.1",
    leaders: [{ slug: "alta", name: "Alta" }],
    totalResortsTracked: 2,
    activeStormCount: 1,
    maxSnow7dCm: 42.5,
    topResortSlug: "alta",
    summaryHeadline: "1 active storm (>=15 cm 7d) across 2 tracked resorts; Alta leads with 42.5 cm.",
  },
  "/v1/dashboard?slugs=broken": { unexpected: true },
};
let api: ReturnType<typeof Bun.serve>;
let client: Client;

beforeAll(async () => {
  api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      const path = pathname + search;
      requests.push(path);
      if (path === "/v1/travel/corridors/service-unavailable") return new Response(null, { status: 503 });
      return path in fixtures ? Response.json(fixtures[path]) : Response.json({}, { status: 404 });
    },
  });
  client = new Client({ name: "cirque-fixture-client", version: "0.1.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    env: { CIRQUE_API_ORIGIN: api.url.origin },
  }));
});

afterAll(async () => {
  await client?.close();
  await api?.stop(true);
});

test("stdio negotiates and lists the five read-only tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "get_resort_forecast", "get_resort_observations", "get_snow_dashboard", "get_travel_corridor", "search_resorts",
  ]);
  expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
  expect(tools.every((tool) => typeof tool.title === "string" && tool.title.length > 0)).toBe(true);
  const forecastTool = tools.find((tool) => tool.name === "get_resort_forecast");
  expect(forecastTool?._meta?.["openai/outputTemplate"]).toBe("ui://widget/forecast-card.html");
  const dashboardTool = tools.find((tool) => tool.name === "get_snow_dashboard");
  expect(dashboardTool?._meta?.["openai/outputTemplate"]).toBe("ui://widget/snow-dashboard.html");
});

test("stdio exposes Cirque resources, templates, completions, and prompts", async () => {
  const { resources } = await client.listResources();
  expect(resources.map((r) => r.uri).sort()).toEqual([
    "cirque://accuracy/summary",
    "cirque://research/paper",
    "cirque://resorts/catalog",
    "ui://widget/forecast-card.html",
    "ui://widget/snow-dashboard.html",
  ]);
  const widget = await client.readResource({ uri: "ui://widget/forecast-card.html" });
  expect(widget.contents[0]?.mimeType).toBe("text/html+skybridge");
  const widgetText = widget.contents[0] && "text" in widget.contents[0] ? widget.contents[0].text : "";
  expect(widgetText).toContain("openai:set_globals");

  const dashWidget = await client.readResource({ uri: "ui://widget/snow-dashboard.html" });
  expect(dashWidget.contents[0]?.mimeType).toBe("text/html+skybridge");
  const dashText = dashWidget.contents[0] && "text" in dashWidget.contents[0] ? dashWidget.contents[0].text : "";
  expect(dashText).toContain("openai:set_globals");

  const { resourceTemplates } = await client.listResourceTemplates();
  expect(resourceTemplates.map((t) => t.uriTemplate).sort()).toEqual([
    "cirque://corridors/{corridor}",
    "cirque://resorts/{slug}/forecast",
    "cirque://resorts/{slug}/observations",
  ]);

  const paper = await client.readResource({ uri: "cirque://research/paper" });
  const first = paper.contents[0];
  expect(first && "text" in first ? first.text : "").toContain("Cirque-3.0-Edge-CONUS");

  const { prompts } = await client.listPrompts();
  expect(prompts.map((p) => p.name).sort()).toEqual([
    "compare-resorts",
    "explain-forecast-physics",
    "plan-powder-trip",
  ]);
  const prompt = await client.getPrompt({ name: "plan-powder-trip", arguments: { region: "Wasatch", days: "4" } });
  expect(JSON.stringify(prompt.messages)).toContain("Wasatch");

  const completion = await client.complete({
    ref: { type: "ref/prompt", name: "plan-powder-trip" },
    argument: { name: "region", value: "Was" },
  });
  expect(completion.completion.values).toContain("Wasatch");
});

test("search passes a single encoded query to the API", async () => {
  const result = await client.callTool({ name: "search_resorts", arguments: { query: "Alta & Snowbird" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toEqual({ results: fixtures["/v1/resorts/search?q=Alta+%26+Snowbird"] });
  expect(requests).toContain("/v1/resorts/search?q=Alta+%26+Snowbird");
});

test("forecast returns the briefing and model provenance, not hourly arrays", async () => {
  const result = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "alta" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toEqual({
    resortSlug: "alta", briefing: { summary: "Model forecast" }, provenance: { generatedAt: checkedAt },
  });
});

test("station observations preserve their observation update timestamp", async () => {
  const result = await client.callTool({ name: "get_resort_observations", arguments: { resort: "alta" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({ updatedAt: checkedAt });
});

test("a corridor result preserves upstream evidence and independent statuses without interpretation", async () => {
  const result = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "little-cottonwood-canyon" } });
  expect((result.structuredContent as Record<string, unknown> | undefined)?.data).toEqual(corridor);
  expect((result.structuredContent as Record<string, unknown> | undefined)?.source).toMatchObject({
    url: expect.stringMatching(/\/v1\/travel\/corridors\/little-cottonwood-canyon$/),
    retrievedAt: expect.any(String),
  });
});

test("missing and malformed travel responses fail closed", async () => {
  for (const [id, reason] of [
    ["unconfigured-corridor", "not_found"],
    ["big-cottonwood-canyon", "invalid_response"],
    ["service-unavailable", "upstream_unavailable"],
  ]) {
    const result = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: id } });
    expect(result.structuredContent).toMatchObject({
      status: "unknown", reason, corridor: { id }, road: { status: "unknown" },
      traction: { status: "unknown" }, closure: { status: "unknown" },
    });
  }
});

test("malformed resort response reports unknown", async () => {
  const result = await client.callTool({ name: "get_resort_observations", arguments: { resort: "broken" } });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });
});

test("unsafe route identifiers never reach the backend", async () => {
  const count = requests.length;
  for (const candidate of ["../../health", "//example.com", "alta%2fobservations"]) {
    const result = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: candidate },
    }).catch(() => ({ isError: true }));
    expect(result.isError).toBe(true);
  }
  expect(requests).toHaveLength(count);
});

test("get_snow_dashboard fetches /v1/dashboard with optional slugs (string or array) and limit", async () => {
  const defaultRes = await client.callTool({ name: "get_snow_dashboard", arguments: {} });
  expect((defaultRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    topResortSlug: "alta",
    totalResortsTracked: 40,
  });

  const arrayRes = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: ["alta", "snowbird"], limit: 1 },
  });
  expect((arrayRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    totalResortsTracked: 2,
    leaders: [{ slug: "alta", name: "Alta" }],
  });

  const csvRes = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: "alta, snowbird", limit: 1 },
  });
  expect((csvRes.structuredContent as Record<string, unknown> | undefined)?.data).toMatchObject({
    totalResortsTracked: 2,
    leaders: [{ slug: "alta", name: "Alta" }],
  });

  const malformed = await client.callTool({
    name: "get_snow_dashboard",
    arguments: { slugs: "broken" },
  });
  expect(malformed.isError).toBe(true);
  expect(malformed.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });
});

test("travel corridor never surfaces raw internal reason codes, tool or resource", async () => {
  const forbidden = /no_qualified|feed_unavailable|keyless|timestamped_bulletin/;
  const tool = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "donner-pass-i80" } });
  expect(JSON.stringify(tool)).not.toMatch(forbidden);
  const data = (tool.structuredContent as { data: Record<string, Record<string, unknown>> }).data;
  for (const section of ["road", "traction", "closure", "alerts"]) {
    expect(data[section]?.status).toBe("unknown");
    expect(data[section]?.reason).toContain("not clear or open");
  }
  expect(data.traction?.source).toEqual({ url: "https://orders.example", updatedAt: null });

  const resource = await client.readResource({ uri: "cirque://corridors/donner-pass-i80" });
  const first = resource.contents[0];
  expect(first && "text" in first ? first.text : "").not.toMatch(forbidden);
});

test("failure results carry a plain-language message beside the stable reason", async () => {
  const missing = await client.callTool({ name: "get_travel_corridor", arguments: { corridor: "no-such-corridor" } });
  expect(missing.structuredContent).toMatchObject({ reason: "not_found", message: expect.stringContaining("no record") });
  const broken = await client.callTool({ name: "get_resort_observations", arguments: { resort: "broken" } });
  expect(broken.structuredContent).toMatchObject({ reason: "invalid_response", message: expect.any(String) });
  const bad = await client.readResource({ uri: "cirque://corridors/Bad_ID" });
  const first = bad.contents[0];
  expect(JSON.parse(first && "text" in first ? first.text : "{}")).toMatchObject({
    reason: "invalid_corridor", message: expect.stringContaining("not valid"),
  });
});

test("accuracy resource reports the live cirque-3.0-conus / cirque-3.0-global models", async () => {
  const res = await client.readResource({ uri: "cirque://accuracy/summary" });
  const first = res.contents[0];
  const summary = JSON.parse(first && "text" in first ? first.text : "{}");
  expect(summary.models).toBe("cirque-3.0-conus / cirque-3.0-global");
  expect(summary.holdoutConus).toMatchObject({ model: "Cirque-3.0-Edge-CONUS", crpsCm: 2.7, maeCm: 4.29 });
  expect(summary.holdoutGlobal).toMatchObject({ model: "Cirque-3.0-Edge-Global", crpsCm: 3.15, maeCm: 4.75 });
  expect(summary.liveSummary).toEqual({ verified: 12 });
  expect(JSON.stringify(summary)).not.toMatch(/Cirque-1\.[46]/);
});

test("travel tool and corridor completion advertise every supported corridor", async () => {
  const { tools } = await client.listTools();
  const description = tools.find((tool) => tool.name === "get_travel_corridor")?.description ?? "";
  for (const id of ["little-cottonwood-canyon", "big-cottonwood-canyon", "donner-pass-i80"]) expect(description).toContain(id);
  const completion = await client.complete({
    ref: { type: "ref/resource", uri: "cirque://corridors/{corridor}" },
    argument: { name: "corridor", value: "donner" },
  });
  expect(completion.completion.values).toEqual(["donner-pass-i80"]);
});
