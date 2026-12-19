import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import net from "node:net";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { unstable_dev } from "wrangler";

const checkedAt = "2026-12-11T21:00:00Z";
const requests = [];
const api = createServer((req, res) => {
  requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/resorts/search?q=Alta") {
    res.end(JSON.stringify([{ slug: "alta" }]));
  } else if (req.url === "/v1/resorts/alta/forecast") {
    res.end(JSON.stringify({
      resortSlug: "alta", briefing: { headline: "Model forecast" },
      provenance: { generatedAt: checkedAt }, bands: { summit: { hourly: [1] } },
    }));
  } else if (req.url === "/v1/resorts/alta/observations") {
    res.end(JSON.stringify({ resortSlug: "alta", stations: [], updatedAt: checkedAt }));
  } else if (req.url === "/v1/resorts/search?q=Large") {
    res.end(JSON.stringify([{ name: "雪".repeat(12_000) }]));
  } else if (req.url === "/v1/dashboard" || req.url === "/v1/dashboard?slugs=alta%2Csnowbird&limit=2") {
    res.end(JSON.stringify({
      generatedAt: checkedAt,
      leaders: [{ slug: "alta" }, { slug: "snowbird" }],
      totalResortsTracked: 2,
    }));
  } else if (req.url === "/v1/forecast/point?lat=40.5885&lon=-111.637") {
    res.end(JSON.stringify({
      resortSlug: "point-40.59--111.64",
      resortName: "Point Forecast",
      briefing: { headline: "Point storm" },
      provenance: { generatedAt: checkedAt },
      bands: { mid: { elevationM: 2945, hourly: [1] } },
    }));
  } else if (req.url === "/v1/resorts/alta/alerts") {
    res.end(JSON.stringify({
      resortSlug: "alta",
      alerts: [{ id: "nws-1", event: "Winter Storm Warning" }],
      updatedAt: checkedAt,
    }));
  } else if (req.url === "/v1/compare?slugs=alta%2Csnowbird") {
    res.end(JSON.stringify([{ slug: "alta" }, { slug: "snowbird" }]));
  } else if (req.url === "/v1/travel/corridors") {
    res.end(JSON.stringify({
      corridors: [{ id: "little-cottonwood-canyon", name: "Little Cottonwood Canyon" }],
    }));
  } else if (req.url === "/v1/accuracy") {
    res.end(JSON.stringify({ benchmarkName: "CirqueBench-CONUS-v3" }));
  } else if (req.url === "/v1/accuracy/live-summary") {
    res.end(JSON.stringify({ verified: 12 }));
  } else if (req.url === "/v1/travel/corridors/oversized") {
    res.write('{"padding":"');
    res.end("a".repeat(513 * 1024) + '"}');
  } else if (req.url === "/v1/travel/corridors/little-cottonwood-canyon") {
    const source = { url: "https://example.com/report", updatedAt: null };
    res.end(JSON.stringify({
      corridor: { id: "little-cottonwood-canyon" }, checkedAt,
      road: { status: "unknown", source }, traction: { status: "unknown", source },
      closure: { status: "unknown", source }, alerts: { status: "unknown", source },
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
  if (api.listening) {
    await new Promise((resolve, reject) => api.close((err) => err ? reject(err) : resolve()));
  }
});

const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

test("real Worker: SDK lists and calls the ten read-only tools through the fixture API", async () => {
  const client = new Client({ name: "cirque-worker-test", version: "0.1.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10);
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
    const search = await client.callTool({ name: "search_resorts", arguments: { query: "Alta" } });

    assert.deepEqual(search.structuredContent.data.results, [{ slug: "alta" }]);
    const forecast = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "alta" } });
    assert.deepEqual(forecast.structuredContent.data, {
      resortSlug: "alta", briefing: { headline: "Model forecast" }, provenance: { generatedAt: checkedAt },
    });
    const observations = await client.callTool({ name: "get_resort_observations", arguments: { resort: "alta" } });
    assert.equal(observations.structuredContent.data.updatedAt, checkedAt);
    const travel = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: "little-cottonwood-canyon" },
    });
    assert.equal(travel.structuredContent.data.traction.status, "unknown");
    assert.equal(travel.structuredContent.data.traction.source.updatedAt, null);
    const absent = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: "unmapped" },
    });
    assert.equal(absent.structuredContent.traction.status, "unknown");
    const dashboard = await client.callTool({
      name: "get_snow_dashboard", arguments: { slugs: ["alta", "snowbird"], limit: 2 },
    });
    assert.equal(dashboard.structuredContent.data.totalResortsTracked, 2);
    const point = await client.callTool({
      name: "get_point_forecast", arguments: { lat: 40.5885, lon: -111.637 },
    });
    assert.equal(point.structuredContent.data.bands.mid.elevationM, 2945);
    assert.equal(point.structuredContent.data.bands.mid.hourly, undefined);
    const alerts = await client.callTool({
      name: "get_resort_alerts", arguments: { resort: "alta" },
    });
    assert.equal(alerts.structuredContent.data.alerts[0].id, "nws-1");
    const compare = await client.callTool({
      name: "compare_resorts", arguments: { slugs: ["alta", "snowbird"] },
    });
    assert.equal(compare.structuredContent.data.results.length, 2);
    const corridors = await client.callTool({ name: "list_travel_corridors", arguments: {} });
    assert.equal(corridors.structuredContent.data.corridors[0].id, "little-cottonwood-canyon");
    const accuracy = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
    assert.equal(accuracy.structuredContent.data.liveSummary.verified, 12);

    const { resources } = await client.listResources();
    assert.equal(resources.length, 5);
    const { resourceTemplates } = await client.listResourceTemplates();
    assert.equal(resourceTemplates.length, 3);
    const resForecast = await client.readResource({ uri: "cirque://resorts/alta/forecast" });
    const parsedForecast = JSON.parse(resForecast.contents[0].text);
    assert.equal(parsedForecast.data.resortSlug, "alta");
    assert.equal(parsedForecast.data.bands, undefined);
    const resCorridor = await client.readResource({ uri: "cirque://corridors/unmapped" });
    const parsedCorridor = JSON.parse(resCorridor.contents[0].text);
    assert.equal(parsedCorridor.status, "unknown");
    assert.deepEqual(parsedCorridor.road, { status: "unknown" });
    const resCatalog = await client.readResource({ uri: "cirque://resorts/catalog" });
    assert.equal(JSON.parse(resCatalog.contents[0].text).data.totalResortsTracked, 2);
    const resPaper = await client.readResource({ uri: "cirque://research/paper" });
    assert.match(resPaper.contents[0].text, /Cirque-3\.0-Edge-CONUS/);

    assert.deepEqual(requests, [
      "/v1/resorts/search?q=Alta",
      "/v1/resorts/alta/forecast",
      "/v1/resorts/alta/observations",
      "/v1/travel/corridors/little-cottonwood-canyon",
      "/v1/travel/corridors/unmapped",
      "/v1/dashboard?slugs=alta%2Csnowbird&limit=2",
      "/v1/forecast/point?lat=40.5885&lon=-111.637",
      "/v1/resorts/alta/alerts",
      "/v1/compare?slugs=alta%2Csnowbird",
      "/v1/travel/corridors",
      "/v1/accuracy",
      "/v1/accuracy/live-summary",
      "/v1/resorts/alta/forecast",
      "/v1/travel/corridors/unmapped",
      "/v1/dashboard",
    ].map((url) => ({ method: "GET", url, authorization: undefined })));
    const large = await client.callTool({ name: "search_resorts", arguments: { query: "Large" } });
    assert.equal(large.isError, true);
    assert.equal(large.structuredContent.reason, "response_too_large");
    const oversized = await client.callTool({
      name: "get_travel_corridor", arguments: { corridor: "oversized" },
    });
    assert.equal(oversized.structuredContent.reason, "response_too_large");
    for (const field of ["road", "traction", "closure", "alerts"]) {
      assert.deepEqual(oversized.structuredContent[field], { status: "unknown" });
    }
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

test("real Worker: same-origin Origin allowed without wildcard CORS; bad origin, verbs, and batched requests rejected", async () => {
  const post = (body, extra = {}) => fetch(endpoint, { method: "POST", headers: { ...headers, ...extra }, body });
  const sameOriginRes = await post(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    { Origin: new URL(endpoint).origin, "Content-Type": "Application/JSON" },
  );
  assert.equal(sameOriginRes.status, 202);
  assert.equal(sameOriginRes.headers.get("access-control-allow-origin"), null);
  assert.equal((await post("{}", { Origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await fetch(endpoint)).status, 405);
  assert.equal((await post(JSON.stringify({ padding: "a".repeat(17_000) }))).status, 413);
  assert.equal((await post(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]))).status, 400);
});

function sendRawHttpRequest(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.end(rawRequest);
    });
    const chunks = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      const [head, ...rest] = text.split("\r\n\r\n");
      const statusLine = head.split("\r\n")[0] ?? "";
      const status = Number(statusLine.split(" ")[1]);
      socket.destroy();
      resolve({ status, body: rest.join("\r\n\r\n") });
    };
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const sep = text.indexOf("\r\n\r\n");
      if (sep !== -1) {
        const head = text.slice(0, sep);
        const match = /content-length:\s*(\d+)/i.exec(head);
        const bodyLen = Buffer.byteLength(text.slice(sep + 4), "utf8");
        if (!match || bodyLen >= Number(match[1])) finish();
      }
    });
    socket.on("error", (err) => { if (!settled) reject(err); });
    socket.on("end", finish);
  });
}

test("real Worker: enforces MAX_BODY_BYTES streaming boundary, spoofed Content-Length, and invalid UTF-8", async () => {
  const MAX_BODY_BYTES = 16 * 1024;
  const basePayload = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });

  // Exact 16 KiB streamed in chunks without Content-Length succeeds (202).
  const exactBytes = Buffer.from(basePayload + " ".repeat(MAX_BODY_BYTES - Buffer.byteLength(basePayload)), "utf8");
  assert.equal(exactBytes.length, MAX_BODY_BYTES);
  const exactStream = new ReadableStream({
    start(controller) {
      controller.enqueue(exactBytes.subarray(0, 8192));
      controller.enqueue(exactBytes.subarray(8192));
      controller.close();
    },
  });
  const exactRes = await fetch(endpoint, {
    method: "POST",
    headers,
    body: exactStream,
    duplex: "half",
  });
  assert.equal(exactRes.status, 202);

  // 16 KiB + 1 byte streamed in chunks without Content-Length is rejected (413).
  const overBytes = Buffer.from(basePayload + " ".repeat(MAX_BODY_BYTES + 1 - Buffer.byteLength(basePayload)), "utf8");
  assert.equal(overBytes.length, MAX_BODY_BYTES + 1);
  const overStream = new ReadableStream({
    start(controller) {
      controller.enqueue(overBytes.subarray(0, 8192));
      controller.enqueue(overBytes.subarray(8192));
      controller.close();
    },
  });
  const overRes = await fetch(endpoint, {
    method: "POST",
    headers,
    body: overStream,
    duplex: "half",
  });
  assert.equal(overRes.status, 413);

  // Spoofed Content-Length smaller than actual JSON payload truncates on wire and fails JSON parse (400).
  const spoofedSmallRaw = [
    "POST /mcp HTTP/1.1",
    `Host: 127.0.0.1:${worker.port}`,
    "Content-Type: application/json",
    "Accept: application/json, text/event-stream",
    "Content-Length: 10",
    "Connection: close",
    "",
    basePayload,
  ].join("\r\n");
  const spoofedSmallRes = await sendRawHttpRequest(worker.port, Buffer.from(spoofedSmallRaw, "utf8"));
  assert.equal(spoofedSmallRes.status, 400);

  // Exact boundary Content-Length: MAX_BODY_BYTES + 1 is rejected (413).
  const overLengthRes = await fetch(endpoint, {
    method: "POST",
    headers,
    body: overBytes,
  });
  assert.equal(overLengthRes.status, 413);

  // Invalid UTF-8 byte sequence in Worker HTTP body is rejected (400).
  const badUtf8Res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
  });
  assert.equal(badUtf8Res.status, 400);
  assert.deepEqual(await badUtf8Res.json(), { error: "Invalid JSON-RPC body" });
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
