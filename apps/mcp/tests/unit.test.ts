import worker from "../src/worker";
import { createMcpHandler } from "agents/mcp/server";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CIRQUE_MODELS, createCirqueServer, sanitizeTravelData, summarizeBands } from "../src/server";
import pkg from "../package.json" with { type: "json" };

const root = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(root(path), "utf8")) as Record<string, unknown>;

test("sanitizeTravelData replaces every section reason code and keeps evidence", () => {
  const source = { url: "https://roads.example", updatedAt: null };
  const input = {
    corridor: { id: "x" },
    checkedAt: "2026-12-11T21:00:00Z",
    road: { status: "unknown", observations: [], source, reason: "no_qualified_keyless_feed" },
    traction: { status: "required", publishedOrder: { type: "Chains" }, source, reason: "some_future_internal_code" },
    closure: { status: "closed", events: [{ id: 1 }], source },
    alerts: { status: "unknown", items: [], source, reason: 42 },
  };
  const out = sanitizeTravelData(input);
  const road = out.road as Record<string, unknown>;
  const traction = out.traction as Record<string, unknown>;
  const closure = out.closure as Record<string, unknown>;
  const alerts = out.alerts as Record<string, unknown>;
  expect(JSON.stringify(out)).not.toMatch(/no_qualified|some_future_internal_code/);
  expect(road.reason).toContain("unknown, not clear or open");
  expect(traction.reason).toContain("unknown, not clear or open");
  expect(traction).toMatchObject({ status: "required", publishedOrder: { type: "Chains" }, source });
  expect("reason" in closure).toBe(false);
  expect(closure.events).toEqual([{ id: 1 }]);
  expect("reason" in alerts).toBe(false);
  expect(out.checkedAt).toBe(input.checkedAt);
  expect(input.road.reason).toBe("no_qualified_keyless_feed"); // input is not mutated
});

test("sanitizeTravelData maps qualified API reason codes accurately without leaking snake_case", () => {
  const source = { url: "https://roads.example", updatedAt: null };
  const cases: Array<[string, RegExp, boolean]> = [
    ["no_active_closure_reported", /no active closure/i, false],
    ["no_active_alerts_reported", /no active alerts.*status remains unknown, not confirmed clear/i, false],
    ["no_active_traction_order_reported", /no active traction order/i, false],
    ["checkpoint_data_cannot_establish_corridor_clearance", /checkpoint/i, false],
    ["not_covered_by_chain_control_feed", /not covered/i, false],
    ["stale_or_unverifiable_snapshot", /stale/i, false],
    ["no_qualified_snapshot_or_match", /matching corridor record/i, false],
    ["no_qualified_keyless_feed", /No qualified public source/i, true],
    ["no_qualified_timestamped_bulletin", /timestamped agency traction bulletin/i, false],
    ["feed_unavailable", /temporarily unavailable/i, false],
    ["source_timestamp_not_published", /update timestamp/i, false],
    ["no_unambiguous_match", /unambiguous match/i, false],
  ];
  for (const [code, expectedPattern, expectsUnqualified] of cases) {
    const out = sanitizeTravelData({
      corridor: { id: "x" },
      road: { status: "unknown", source, reason: code },
    });
    const reason = (out.road as Record<string, unknown>).reason as string;
    expect(reason).not.toMatch(/[a-z]+_[a-z]+/);
    expect(reason).toMatch(expectedPattern);
    if (!expectsUnqualified) {
      expect(reason).not.toContain("No qualified public source");
    }
  }
});

test("summarizeBands projects compact summaries and strips bulky hourly/daily arrays", () => {
  const forecastFixture = json("packages/contracts/fixtures/forecast-alta.json");
  const bands = forecastFixture.bands as Record<string, Record<string, unknown>>;
  const bloated = {
    base: { ...bands.base, hourly: Array.from({ length: 360 }, () => ({ time: "2026-12-10T00:00:00Z", snowfallCm: 1.2 })) },
    mid: { ...bands.mid, hourly: Array.from({ length: 360 }, () => ({ time: "2026-12-10T00:00:00Z", snowfallCm: 2.0 })) },
    summit: { ...bands.summit, hourly: Array.from({ length: 360 }, () => ({ time: "2026-12-10T00:00:00Z", snowfallCm: 2.5 })) },
  };
  const compact = summarizeBands(bloated) as Record<string, Record<string, unknown>>;
  expect(Object.keys(compact).sort()).toEqual(["base", "mid", "summit"]);
  expect(compact.mid).toMatchObject({
    band: "mid",
    elevationM: 2945,
    elevationFt: 9662,
    snow24h: { p10Cm: 12.4, p50Cm: 18.2, p90Cm: 25.4 },
    snow48h: { p10Cm: 19.5, p50Cm: 28.4, p90Cm: 39.2 },
    snow7d: { p10Cm: 35.0, p50Cm: 51.0, p90Cm: 70.0 },
    currentTempC: -8.6,
    snowQuality: "blower",
  });
  for (const key of ["base", "mid", "summit"]) {
    expect("hourly" in compact[key]).toBe(false);
    expect("daily" in compact[key]).toBe(false);
  }
  expect(new TextEncoder().encode(JSON.stringify(compact)).byteLength).toBeLessThan(2048);
  expect(summarizeBands({ summit: { hourly: ["only-hourly"] } })).toBeUndefined();
});

test("sanitizeTravelData guards prototype keys and falls back to unqualified-source copy", () => {
  const source = { url: "https://roads.example", updatedAt: null };
  for (const key of ["constructor", "__proto__", "toString"]) {
    const out = sanitizeTravelData({
      corridor: { id: "x" },
      road: { status: "unknown", source, reason: key },
    });
    const reason = (out.road as Record<string, unknown>).reason;
    expect(typeof reason).toBe("string");
    expect(reason).toContain("No qualified public source");
  }
});

test("sanitizeTravelData tolerates missing or malformed sections", () => {
  expect(sanitizeTravelData({ corridor: { id: "x" }, road: null, traction: "oops", closure: [] })).toEqual({
    corridor: { id: "x" }, road: null, traction: "oops", closure: [],
  });
});

test("model metadata names the live production models", () => {
  expect(CIRQUE_MODELS.conus).toMatchObject({ id: "cirque-3.0-conus", model: "Cirque-3.0-Edge-CONUS" });
  expect(CIRQUE_MODELS.global).toMatchObject({ id: "cirque-3.0-global", model: "Cirque-3.0-Edge-Global" });
});

test("server rejects unsafe API origins", () => {
  expect(() => createCirqueServer("http://example.com")).toThrow(/HTTPS origin/);
  expect(() => createCirqueServer("https://user:pw@api.cirque.ski")).toThrow();
  expect(() => createCirqueServer("http://127.0.0.1:8787")).not.toThrow();
});

test("every platform manifest shares the MCP package version", () => {
  const version = pkg.version;
  expect(json("package.json").version).toBe(version);
  const lockfile = json("apps/mcp/package-lock.json");
  expect(lockfile.version).toBe(version);
  expect(((lockfile.packages as Record<string, { version: string }>)[""]).version).toBe(version);
  expect(json("apps/mcp/server.json").version).toBe(version);
  expect(json("apps/mcp/server.json").packages).toBeUndefined();
  expect(json(".claude-plugin/plugin.json").version).toBe(version);
  expect((json(".claude-plugin/marketplace.json").metadata as { version: string }).version).toBe(version);
  expect((json(".claude-plugin/marketplace.json").plugins as Array<{ version: string }>)[0].version).toBe(version);
  expect(json(".cursor-plugin/plugin.json").version).toBe(version);
  expect(json(".grok-plugin/plugin.json").version).toBe(version);
  expect(json("integrations/claude-desktop-extension/manifest.json").version).toBe(version);
  expect(json("integrations/gemini-cli/gemini-extension.json").version).toBe(version);
  expect(json("integrations/vscode-extension/package.json").version).toBe(version);
});

test("manifests and docs describe the live models, not retired Cirque-1 ones", () => {
  const files = [
    "apps/mcp/server.json", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".grok-plugin/plugin.json",
    "integrations/openai/openapi-gpt-action.json", "integrations/gemini-cli/GEMINI.md", "integrations/vscode-extension/package.json",
    "docs/integrations/ai-platforms-and-stores.md", "apps/mcp/src/server.ts", "apps/mcp/src/sanitizers.ts", "apps/mcp/src/resources.ts", "apps/mcp/src/widgets.ts",
  ];
  for (const file of files) expect(readFileSync(root(file), "utf8")).not.toMatch(/Cirque-1(?!\d)(?!-edge)/);
  expect(readFileSync(root("docs/integrations/ai-platforms-and-stores.md"), "utf8")).toContain("cirque-3.0-conus / cirque-3.0-global");
  const mcp = json("apps/mcp/server.json");
  expect(mcp.description).toContain("cirque-3.0-conus / cirque-3.0-global");
});

test("platform manifests and docs all point at the same remote MCP endpoint", () => {
  const url = "https://mcp.cirque.ski/mcp";
  expect((json("apps/mcp/server.json").remotes as Array<{ url: string }>)[0].url).toBe(url);
  expect((json("integrations/gemini-cli/gemini-extension.json").mcpServers as { cirque: { httpUrl: string } }).cirque.httpUrl).toBe(url);
  expect(readFileSync(root("docs/integrations/ai-platforms-and-stores.md"), "utf8")).toContain(url);
});

test("worker fails closed with 503 and logs warning when MCP_RATE_LIMITER throws", async () => {
  const warnings: Array<{ message: unknown; meta: unknown }> = [];
  const originalWarn = console.warn;
  console.warn = (message?: unknown, meta?: unknown) => {
    warnings.push({ message, meta });
  };

  try {
    const req = new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    const res = await worker.fetch(req, {
      MCP_RATE_LIMITER: {
        limit: async () => {
          throw new Error("rate limiter binding unavailable");
        },
      },
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Rate limiter unavailable" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toBe("[cirque:mcp] rate limiter failed");
    expect((warnings[0]?.meta as { error?: string })?.error).toContain("rate limiter binding unavailable");
  } finally {
    console.warn = originalWarn;
  }
});

const okLimiter = { limit: async () => ({ success: true }) };

test("worker allows same-origin custom domain without stamping wildcard CORS", async () => {
  const req = new Request("https://mcp.cirque.ski/mcp", {
    method: "POST",
    headers: {
      host: "mcp.cirque.ski",
      "content-type": "Application/JSON; charset=utf-8",
      accept: "application/json, text/event-stream",
      origin: "https://mcp.cirque.ski",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "unit-test", version: "0.1.0" },
      },
    }),
  });
  const res = await worker.fetch(req, { MCP_RATE_LIMITER: okLimiter });
  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
});

test("worker enforces path, method, origin, and media type guards", async () => {
  const env = { MCP_RATE_LIMITER: okLimiter };
  expect((await worker.fetch(new Request("https://mcp.cirque.ski/other"), env)).status).toBe(404);
  const getRes = await worker.fetch(new Request("https://mcp.cirque.ski/mcp"), env);
  expect(getRes.status).toBe(405);
  expect(getRes.headers.get("allow")).toBe("POST");

  const crossOrigin = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }),
    env,
  );
  expect(crossOrigin.status).toBe(403);

  const badType = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    }),
    env,
  );
  expect(badType.status).toBe(415);
});

async function callToolWithMockFetch(mockFetch: typeof fetch, name: string, args: Record<string, unknown>) {
  const handler = createMcpHandler(() => createCirqueServer("https://api.cirque.ski", mockFetch), {
    corsOptions: false,
    allowedOriginHostnames: "*",
  });
  const res = await handler(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    {},
    {} as Parameters<typeof handler>[2],
  );
  const text = await res.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  const payload = JSON.parse(dataLine ? dataLine.slice(6) : text) as {
    result: { isError?: boolean; structuredContent: Record<string, unknown> };
  };
  return payload.result;
}

test("upstream fetch cancels body on non-2xx, enforces Content-Length pre-check, and guards reader.cancel()", async () => {
  let non2xxCanceled = false;
  const non2xxFetch = (async () => {
    const body = new ReadableStream({
      cancel() {
        non2xxCanceled = true;
      },
    });
    return new Response(body, { status: 503 });
  }) as unknown as typeof fetch;

  const non2xxRes = await callToolWithMockFetch(non2xxFetch, "get_resort_observations", { resort: "alta" });
  expect(non2xxRes.isError).toBe(true);
  expect(non2xxRes.structuredContent.reason).toBe("upstream_unavailable");
  expect(non2xxCanceled).toBe(true);

  let oversizedCanceled = false;
  const oversizedHeaderFetch = (async () => {
    const body = new ReadableStream({
      cancel() {
        oversizedCanceled = true;
      },
    });
    return new Response(body, { status: 200, headers: { "content-length": String(600 * 1024) } });
  }) as unknown as typeof fetch;

  const oversizedHeaderRes = await callToolWithMockFetch(oversizedHeaderFetch, "get_resort_observations", { resort: "alta" });
  expect(oversizedHeaderRes.isError).toBe(true);
  expect(oversizedHeaderRes.structuredContent.reason).toBe("response_too_large");
  expect(oversizedCanceled).toBe(true);

  const throwingCancelFetch = (async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(600 * 1024));
      },
      cancel() {
        throw new Error("cancel failed");
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;

  const throwingCancelRes = await callToolWithMockFetch(throwingCancelFetch, "get_resort_observations", { resort: "alta" });
  expect(throwingCancelRes.isError).toBe(true);
  expect(throwingCancelRes.structuredContent.reason).toBe("response_too_large");
});

import { evaluatePowderAlerts, type PowderAlertRule } from "../src/powder-alerts";

// Same vectors as packages/contracts/tests/powder-alerts.test.ts.
const alertItem = (slug: string, p50Cm: number, powderScore: number) => ({ slug, snow24h: { p50Cm }, powderScore });
const alertRule = (overrides: Partial<PowderAlertRule> = {}): PowderAlertRule => ({
  id: "any",
  resortSlug: null,
  minSnow24hCm: 15,
  minPowderScore: 7.5,
  isEnabled: true,
  ...overrides,
});
const alertItems = [
  alertItem("at-threshold", 15, 7.5),
  alertItem("deep", 30, 9),
  alertItem("deep-but-poor", 40, 7.4),
  alertItem("great-but-thin", 14.9, 9.5),
];
const alertSlugs = (...rules: PowderAlertRule[]) => evaluatePowderAlerts(alertItems, rules).map((m) => m.slug);

test("evaluatePowderAlerts requires both thresholds inclusively and sorts snowiest first", () => {
  expect(alertSlugs(alertRule())).toEqual(["deep", "at-threshold"]);
});

test("evaluatePowderAlerts respects resort scope and enabled state", () => {
  expect(alertSlugs(alertRule({ resortSlug: "deep" }))).toEqual(["deep"]);
  expect(alertSlugs(alertRule({ isEnabled: false }))).toEqual([]);
  expect(alertSlugs()).toEqual([]);
});

test("evaluatePowderAlerts lists a resort once when several rules match", () => {
  expect(alertSlugs(alertRule(), alertRule({ id: "deep", resortSlug: "deep" }))).toEqual(["deep", "at-threshold"]);
});

test("summarizeBands drops non-finite metrics and empty nested ranges", () => {
  const summary = summarizeBands({
    base: {
      band: "base",
      elevationM: 2500,
      elevationFt: Number.POSITIVE_INFINITY,
      snowOvernightCm: Number.NaN,
      snow24h: { p10Cm: 5, p50Cm: Number.NaN, p90Cm: 12, extra: true },
      currentTempC: Number.NaN,
      snowQuality: "blower",
      powderScore: 7,
      hourly: [{ snowfallCm: 1 }],
    },
    mid: {
      snow48h: { p10Cm: Number.POSITIVE_INFINITY, p50Cm: Number.NaN, p90Cm: Number.NEGATIVE_INFINITY },
    },
    summit: { onlyUnknownField: "ignored" },
  });
  expect(summary).toEqual({
    base: {
      band: "base",
      elevationM: 2500,
      snow24h: { p10Cm: 5, p90Cm: 12 },
      snowQuality: "blower",
      powderScore: 7,
    },
  });
  expect(summarizeBands({ base: { hourly: [] } })).toBeUndefined();
});
