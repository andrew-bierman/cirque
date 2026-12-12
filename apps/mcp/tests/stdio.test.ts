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
  "/v1/resorts/broken/observations": "not a JSON object",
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

test("stdio negotiates and lists the four read-only tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "get_resort_forecast", "get_resort_observations", "get_travel_corridor", "search_resorts",
  ]);
  expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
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
