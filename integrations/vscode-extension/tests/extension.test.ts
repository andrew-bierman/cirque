import { afterEach, expect, test } from "bun:test";
import { activate, type ChatRequestLike, type ChatStreamLike, type VscodeApiLike } from "../src/extension";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function ask(request: ChatRequestLike, responses: Record<string, unknown>): Promise<string> {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = String(input).replace("https://api.cirque.ski", "");
    return path in responses ? Response.json(responses[path]) : new Response("", { status: 404 });
  }) as typeof fetch;
  let handler: ((r: ChatRequestLike, c: unknown, s: ChatStreamLike) => Promise<void>) | undefined;
  const vscode: VscodeApiLike = {
    Uri: { parse: (value) => value },
    McpHttpServerDefinition: class {},
    lm: { registerMcpServerDefinitionProvider: () => ({ dispose() {} }) },
    chat: {
      createChatParticipant: (_id, h) => {
        handler = h;
        return { dispose() {} };
      },
    },
  };
  activate({ subscriptions: [] }, vscode);
  let output = "";
  await handler?.(request, {}, { progress() {}, markdown: (value) => (output += value) });
  return output;
}

test("forecast finds a resort named inside a sentence and reads the live contract", async () => {
  const output = await ask(
    { prompt: "how much snow at Alta this week?" },
    {
      "/v1/resorts": [{ slug: "alta", name: "Alta Ski Area" }],
      "/v1/resorts/alta/forecast": {
        resortName: "Alta Ski Area",
        briefing: { headline: "Storm inbound." },
        bands: { mid: { snow24h: { p50Cm: 25.4 }, snow48h: { p50Cm: 50.8 } } },
      },
    },
  );
  expect(output).toContain("Storm inbound.");
  expect(output).toContain("| mid | 25.4 cm (10.0 in) | 50.8 cm (20.0 in) |");
});

test("powder reads the median 7d and 48h snowfall", async () => {
  const output = await ask(
    { command: "powder", prompt: "" },
    { "/v1/dashboard?limit=5": { leaders: [{ name: "Alta", snow48h: { p50Cm: 25.4 }, snow7d: { p50Cm: 50.8 } }] } },
  );
  expect(output).toContain("**Alta**: 50.8 cm (20.0 in) in 7 days, 25.4 cm (10.0 in) in 48h");
});

test("corridor never presents unknown signals as clear or open", async () => {
  const output = await ask(
    { command: "corridor", prompt: "little cottonwood" },
    {
      "/v1/travel/corridors": {
        corridors: [{ id: "little-cottonwood-canyon", name: "Little Cottonwood Canyon" }],
      },
      "/v1/travel/corridors/little-cottonwood-canyon": {
        checkedAt: "now",
        road: { status: "unknown", observations: [] },
        traction: { status: "unknown" },
        closure: { status: "unknown", events: [] },
        alerts: { status: "unknown", items: [] },
      },
    },
  );
  expect(output.match(/not confirmed clear or open/g)).toHaveLength(4);
});
