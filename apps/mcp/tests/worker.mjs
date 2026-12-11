import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { unstable_dev } from "wrangler";

const api = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/resorts/search?q=Alta") {
    res.end(JSON.stringify([{ slug: "alta" }]));
  } else if (req.url === "/v1/travel/corridors/little-cottonwood-canyon") {
    const source = { url: "https://example.com/report", updatedAt: null };
    res.end(JSON.stringify({
      corridor: { id: "little-cottonwood-canyon" }, checkedAt: "2026-12-11T21:00:00Z",
      road: { status: "unknown", source }, traction: { status: "unknown", source },
      closure: { status: "unknown", source },
    }));
  } else {
    res.statusCode = 404;
    res.end("{}");
  }
});
let worker;
let endpoint;

before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  worker = await unstable_dev("src/worker.ts", {
    config: "wrangler.toml", local: true, ip: "127.0.0.1", port: 0, persist: false, logLevel: "error",
    vars: { CIRQUE_API_ORIGIN: `http://127.0.0.1:${api.address().port}` },
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  });
  endpoint = `http://127.0.0.1:${worker.port}/mcp`;
});
after(async () => {
  await worker?.stop();
  await new Promise((resolve, reject) => api.close((err) => err ? reject(err) : resolve()));
});

const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

test("real Worker: SDK connects, lists and calls both shared read-only tool types", async () => {
  const client = new Client({ name: "cirque-worker-test", version: "0.1.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 4);
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
    const search = await client.callTool({ name: "search_resorts", arguments: { query: "Alta" } });

    assert.deepEqual(search.structuredContent.data.results, [{ slug: "alta" }]);
    const travel = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: "little-cottonwood-canyon" },
    });
    assert.equal(travel.structuredContent.data.traction.status, "unknown");
    assert.equal(travel.structuredContent.data.traction.source.updatedAt, null);
    const absent = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: "unmapped" },
    });
    assert.equal(absent.structuredContent.traction.status, "unknown");
  } finally {
    await client.close();
  }
});

test("real Worker: legacy HTTP initialize negotiates without creating a session", async () => {
  const response = await fetch(endpoint, {
    method: "POST", headers,
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: {
        protocolVersion: "2025-11-25", capabilities: {},
        clientInfo: { name: "legacy-test", version: "0.1.0" },
      },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("mcp-session-id"), null);
  const body = await response.text();
  assert.match(body, /"protocolVersion":"2025-11-25"/);
  assert.match(body, /"name":"cirque"/);
});

test("real Worker: browser origin, unsupported verbs and large or batched requests rejected", async () => {
  const post = (body, extra = {}) => fetch(endpoint, { method: "POST", headers: { ...headers, ...extra }, body });
  assert.equal((await post("{}", { Origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await fetch(endpoint)).status, 405);
  assert.equal((await post(JSON.stringify({ padding: "a".repeat(17_000) }))).status, 413);
  assert.equal((await post(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]))).status, 400);
});

test("real Worker: repeated HTTP requests eventually return a rate limit", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  let limited = false;
  for (let i = 0; i < 75; i += 1) {
    const res = await fetch(endpoint, { method: "POST", headers, body });
    if (res.status === 429) {
      assert.equal(res.headers.get("retry-after"), "60");
      limited = true;
      break;
    }
    assert.equal(res.status, 202);
  }
  assert.equal(limited, true);
});
