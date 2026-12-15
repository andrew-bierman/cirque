import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CIRQUE_MODELS, createCirqueServer, sanitizeTravelData } from "../src/server";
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
  expect(json("apps/mcp/server.json").version).toBe(version);
  expect((json("apps/mcp/server.json").packages as Array<{ version: string }>)[0].version).toBe(version);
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
    "docs/integrations/ai-platforms-and-stores.md", "apps/mcp/src/server.ts",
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
