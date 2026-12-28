import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createCirqueServer } from "../src/server";
import worker from "../src/worker";

const checkedAt = "2026-12-11T21:00:00Z";

async function withMockServer(
  fetchImpl: (url: URL, init?: RequestInit) => Promise<Response> | Response,
  run: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createCirqueServer("https://api.cirque.ski", ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    return Promise.resolve(fetchImpl(url, init));
  }) as typeof fetch);
  const client = new Client({ name: "cirque-hardening-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await run(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

function makeTrackableStream(
  chunks: Uint8Array[],
  opts?: { throwOnCancel?: boolean; onCancel?: () => void },
): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]!);
      } else {
        controller.close();
      }
    },
    cancel() {
      opts?.onCancel?.();
      if (opts?.throwOnCancel) {
        return Promise.reject(new Error("stream cancel boom"));
      }
    },
  });
}

function makeBand(band: "base" | "mid" | "summit", elevationM: number, p50_48h: number, p50_7d: number) {
  return {
    band,
    elevationM,
    elevationFt: Math.round(elevationM * 3.28084),
    snowOvernightCm: 10.0,
    snow24h: { p10Cm: 8.0, p50Cm: 12.0, p90Cm: 18.0 },
    snow48h: { p10Cm: p50_48h - 5, p50Cm: p50_48h, p90Cm: p50_48h + 7 },
    snow7d: { p10Cm: p50_7d - 10, p50Cm: p50_7d, p90Cm: p50_7d + 12 },
    currentTempC: -7.5,
    snowQuality: "blower",
    hourly: Array.from({ length: 360 }, (_, i) => ({
      time: `2026-12-10T${String(i % 24).padStart(2, "0")}:00:00Z`,
      snowfallCm: 2.1,
      tempC: -7.5,
      windKph: 20,
    })),
    daily: Array.from({ length: 14 }, (_, i) => ({
      date: `2026-12-${String(10 + i).padStart(2, "0")}`,
      snow: { p10Cm: 5, p50Cm: 10, p90Cm: 15 },
    })),
  };
}

function readResourceText(res: { contents: Array<Record<string, unknown>> }): string {
  const first = res.contents[0];
  return first && typeof first.text === "string" ? first.text : "";
}

function runWidgetScript(html: string, openai: Record<string, unknown>, rootIds: string[]) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  expect(match).not.toBeNull();
  type MockEl = {
    tag: string;
    className: string;
    textContent: string;
    children: MockEl[];
    onclick: (() => void) | null;
    appendChild(child: MockEl): MockEl;
    append(...nodes: MockEl[]): void;
    replaceChildren(...nodes: MockEl[]): void;
    set innerHTML(_v: string);
  };
  const makeEl = (tag: string): MockEl => ({
    tag,
    className: "",
    textContent: "",
    children: [],
    onclick: null,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    set innerHTML(_v: string) {
      throw new Error("Unsafe innerHTML write detected");
    },
  });
  const elements = new Map<string, MockEl>(rootIds.map((id) => [id, makeEl("div")]));
  const doc = {
    documentElement: { dataset: {} as Record<string, string> },
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => makeEl(tag),
  };
  const win = { openai, addEventListener: () => {} };
  new Function("window", "document", match![1])(win, doc);
  return elements;
}

// ---------------------------------------------------------------------------
// 1. Worker HTTP Origin/CORS & case-insensitive Content-Type
// ---------------------------------------------------------------------------

test("worker.fetch allows same-origin custom domain https://mcp.cirque.ski without stamping wildcard CORS", async () => {
  const env = {
    CIRQUE_API_ORIGIN: "https://api.cirque.ski",
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  const initBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "custom-domain-test", version: "0.1.0" },
    },
  });

  // Same-origin request on custom domain with mixed-case Content-Type
  const sameOriginRes = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: {
        Host: "mcp.cirque.ski",
        Origin: "https://mcp.cirque.ski",
        "Content-Type": "Application/JSON; charset=utf-8",
        Accept: "application/json, text/event-stream",
      },
      body: initBody,
    }),
    env,
  );
  expect(sameOriginRes.status).toBe(200);
  expect(sameOriginRes.headers.get("access-control-allow-origin")).toBeNull();
  for (const [name] of sameOriginRes.headers) {
    expect(name.toLowerCase().startsWith("access-control-")).toBe(false);
  }
  const text = await sameOriginRes.text();
  expect(text).toContain('"name":"cirque"');

  // Non-browser client (no Origin header) with uppercase Content-Type
  const noOriginRes = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: {
        Host: "mcp.cirque.ski",
        "Content-Type": "APPLICATION/JSON",
        Accept: "application/json, text/event-stream",
      },
      body: initBody,
    }),
    env,
  );
  expect(noOriginRes.status).toBe(200);
  expect(noOriginRes.headers.get("access-control-allow-origin")).toBeNull();

  // Preview *.workers.dev hostname is accepted for same-origin requests
  const previewRes = await worker.fetch(
    new Request("https://cirque-mcp-pr.example.workers.dev/mcp", {
      method: "POST",
      headers: {
        Host: "cirque-mcp-pr.example.workers.dev",
        Origin: "https://cirque-mcp-pr.example.workers.dev",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: initBody,
    }),
    env,
  );
  expect(previewRes.status).toBe(200);
  expect(previewRes.headers.get("access-control-allow-origin")).toBeNull();

  // Cross-origin & scheme mismatch are rejected with 403 and no CORS headers
  for (const badOrigin of ["https://evil.example", "http://mcp.cirque.ski"]) {
    const res = await worker.fetch(
      new Request("https://mcp.cirque.ski/mcp", {
        method: "POST",
        headers: {
          Host: "mcp.cirque.ski",
          Origin: badOrigin,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: initBody,
      }),
      env,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  }

  // DNS-rebinding attack: attacker Host + matching attacker Origin must be rejected with 403
  for (const [reqUrl, hostHeader, originHeader] of [
    ["http://attacker.example:8787/mcp", "attacker.example:8787", "http://attacker.example:8787"],
    ["https://attacker.example/mcp", "attacker.example", "https://attacker.example"],
    ["https://attacker.example/mcp", "attacker.example", undefined],
  ] as const) {
    const reqHeaders: Record<string, string> = {
      Host: hostHeader,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (originHeader) reqHeaders.Origin = originHeader;
    const reboundRes = await worker.fetch(
      new Request(reqUrl, { method: "POST", headers: reqHeaders, body: initBody }),
      env,
    );
    expect(reboundRes.status).toBe(403);
    expect(reboundRes.headers.get("access-control-allow-origin")).toBeNull();
  }

  // Unsupported media type returns 415
  const badTypeRes = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: initBody,
    }),
    env,
  );
  expect(badTypeRes.status).toBe(415);
});

test("worker.fetch returns 413 when streaming body exceeds limit even if cancel throws", async () => {
  const env = {
    CIRQUE_API_ORIGIN: "https://api.cirque.ski",
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  let cancelled = false;
  const bigStream = makeTrackableStream([new Uint8Array(17 * 1024).fill(97), new Uint8Array(16)], {
    throwOnCancel: true,
    onCancel: () => {
      cancelled = true;
    },
  });
  const res = await worker.fetch(
    new Request("https://mcp.cirque.ski/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigStream,
    }),
    env,
  );
  expect(res.status).toBe(413);
  expect(cancelled).toBe(true);
});

// ---------------------------------------------------------------------------
// 2. Resource hardening: forecast, observations, catalog, corridors, accuracy
// ---------------------------------------------------------------------------

test("cirque://corridors/{corridor} fails closed identically to get_travel_corridor across error modes", async () => {
  const validCorridor = {
    corridor: { id: "little-cottonwood-canyon", roadway: "SR-210", provider: "udot" },
    checkedAt,
    road: { status: "unknown", observations: [], source: { url: "https://roads.example", updatedAt: null }, reason: "no_qualified_keyless_feed" },
    traction: { status: "unknown", source: { url: "https://orders.example", updatedAt: null } },
    closure: { status: "closed", events: [], source: { url: "https://incidents.example", updatedAt: checkedAt } },
    alerts: { status: "unknown", items: [], source: { url: "https://incidents.example", updatedAt: null } },
  };

  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/travel/corridors/little-cottonwood-canyon") return Response.json(validCorridor);
      if (url.pathname === "/v1/travel/corridors/malformed") return Response.json({ corridor: { id: "malformed" } });
      if (url.pathname === "/v1/travel/corridors/not-found") return Response.json({}, { status: 404 });
      if (url.pathname === "/v1/travel/corridors/unavailable") return new Response("down", { status: 503 });
      if (url.pathname === "/v1/travel/corridors/rate-limited") return new Response("slow down", { status: 429 });
      if (url.pathname === "/v1/travel/corridors/oversized-result") {
        return Response.json({
          ...validCorridor,
          corridor: { id: "oversized-result", note: "x".repeat(33_000) },
        });
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      // Valid corridor includes top-level domain fields + sanitized reasons + source
      const okRes = await client.readResource({ uri: "cirque://corridors/little-cottonwood-canyon" });
      const okPayload = JSON.parse(readResourceText(okRes));
      expect(okPayload.source.url).toBe("https://api.cirque.ski/v1/travel/corridors/little-cottonwood-canyon");
      expect(okPayload.closure.status).toBe("closed");
      expect(okPayload.road.reason).not.toContain("no_qualified_keyless_feed");
      expect(okPayload.road.reason).toContain("unknown, not clear or open");

      // Malformed / 404 / 503 / 429 / oversized all fail closed with all 4 sections unknown
      for (const [id, expectedReason] of [
        ["malformed", "invalid_response"],
        ["not-found", "not_found"],
        ["unavailable", "upstream_unavailable"],
        ["rate-limited", "rate_limited"],
        ["oversized-result", "response_too_large"],
      ] as const) {
        const res = await client.readResource({ uri: `cirque://corridors/${id}` });
        const payload = JSON.parse(readResourceText(res));
        expect(payload).toMatchObject({
          status: "unknown",
          reason: expectedReason,
          message: expect.any(String),
          corridor: { id },
          road: { status: "unknown" },
          traction: { status: "unknown" },
          closure: { status: "unknown" },
          alerts: { status: "unknown" },
          source: { url: `https://api.cirque.ski/v1/travel/corridors/${id}` },
        });
      }

      // Invalid corridor ID fails closed with all 4 sections too
      const badIdRes = await client.readResource({ uri: "cirque://corridors/Bad_ID" });
      expect(JSON.parse(readResourceText(badIdRes))).toMatchObject({
        status: "unknown",
        reason: "invalid_corridor",
        road: { status: "unknown" },
        traction: { status: "unknown" },
        closure: { status: "unknown" },
        alerts: { status: "unknown" },
        source: { url: "cirque://corridors/Bad_ID" },
      });

      // Huge multi-byte UTF-8 invalid corridor URI must still respect MAX_RESULT_BYTES (32 KiB)
      const hugeUtf8Uri = `cirque://corridors/${"雪".repeat(12_000)}`;
      const hugeBadRes = await client.readResource({ uri: hugeUtf8Uri });
      const hugeBadText = readResourceText(hugeBadRes);
      expect(new TextEncoder().encode(hugeBadText).byteLength).toBeLessThanOrEqual(32 * 1024);
      expect(JSON.parse(hugeBadText)).toMatchObject({
        status: "unknown",
        reason: "invalid_corridor",
        road: { status: "unknown" },
        traction: { status: "unknown" },
        closure: { status: "unknown" },
        alerts: { status: "unknown" },
        source: { url: "cirque://corridors/{corridor}" },
      });
    },
  );
});

test("cirque://resorts/{slug}/forecast strips hourly/daily arrays, preserves models, stays under 32 KiB, and validates shape", async () => {
  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/resorts/alta/forecast") {
        return Response.json({
          resortSlug: "alta",
          resortName: "Alta Ski Area",
          region: "Utah Wasatch",
          timezone: "America/Denver",
          briefing: { headline: "18 cm cold-smoke powder" },
          provenance: { generatedAt: checkedAt },
          models: [{ modelId: "ecmwf", snow48hCm: 29.0 }],
          bands: {
            base: makeBand("base", 2600, 21, 39),
            mid: makeBand("mid", 2945, 28, 51),
            summit: makeBand("summit", 3374, 34, 60),
          },
        });
      }
      if (url.pathname === "/v1/resorts/blank-slug/forecast") {
        return Response.json({
          resortSlug: "   ",
          briefing: { headline: "Blank slug should be rejected" },
          provenance: { generatedAt: checkedAt },
        });
      }
      if (url.pathname === "/v1/resorts/malformed/forecast") {
        return Response.json({ unexpected: true });
      }
      if (url.pathname === "/v1/resorts/huge-briefing/forecast") {
        return Response.json({
          resortSlug: "huge-briefing",
          briefing: { headline: "a".repeat(33_000) },
          provenance: { generatedAt: checkedAt },
        });
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const ok = await client.readResource({ uri: "cirque://resorts/alta/forecast" });
      const rawText = readResourceText(ok);
      expect(new TextEncoder().encode(rawText).byteLength).toBeLessThan(32 * 1024);
      // Compact JSON (no pretty indentation)
      expect(rawText).not.toContain("\n  ");
      const parsed = JSON.parse(rawText);
      expect(parsed.source.url).toBe("https://api.cirque.ski/v1/resorts/alta/forecast");
      expect(parsed.resortSlug).toBe("alta");
      expect(parsed.models).toEqual([{ modelId: "ecmwf", snow48hCm: 29.0 }]);
      expect(parsed.bands.mid.snow48h.p50Cm).toBe(28);
      for (const bandKey of ["base", "mid", "summit"]) {
        expect("hourly" in parsed.bands[bandKey]).toBe(false);
        expect("daily" in parsed.bands[bandKey]).toBe(false);
      }

      // Blank/whitespace resortSlug is rejected as invalid_response
      const blankSlugTool = await client.callTool({ name: "get_resort_forecast", arguments: { resort: "blank-slug" } });
      expect(blankSlugTool.isError).toBe(true);
      expect(blankSlugTool.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });

      const malformed = await client.readResource({ uri: "cirque://resorts/malformed/forecast" });
      expect(JSON.parse(readResourceText(malformed))).toMatchObject({
        status: "unknown",
        reason: "invalid_response",
        source: { url: "https://api.cirque.ski/v1/resorts/malformed/forecast" },
      });

      const oversized = await client.readResource({ uri: "cirque://resorts/huge-briefing/forecast" });
      expect(JSON.parse(readResourceText(oversized))).toMatchObject({
        status: "unknown",
        reason: "response_too_large",
        source: { url: "https://api.cirque.ski/v1/resorts/huge-briefing/forecast" },
      });

      // Oversized invalid forecast slug URI stays bounded under MAX_RESULT_BYTES
      const hugeBadSlugRes = await client.readResource({ uri: `cirque://resorts/${"雪".repeat(12_000)}/forecast` });
      const hugeBadSlugText = readResourceText(hugeBadSlugRes);
      expect(new TextEncoder().encode(hugeBadSlugText).byteLength).toBeLessThanOrEqual(32 * 1024);
      expect(JSON.parse(hugeBadSlugText)).toMatchObject({
        status: "unknown",
        reason: "invalid_slug",
        source: { url: "cirque://resorts/{slug}/forecast" },
      });
    },
  );
});

test("observations, catalog, and accuracy resources validate shapes and include source/reason consistently", async () => {
  let failMode = false;
  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/resorts/alta/observations") {
        return failMode
          ? Response.json({ stations: "not-an-array" })
          : Response.json({ resortSlug: "alta", stations: [{ id: "s1" }], updatedAt: checkedAt });
      }
      if (url.pathname === "/v1/dashboard") {
        return failMode
          ? Response.json({ leaders: "bad" })
          : Response.json({ generatedAt: checkedAt, leaders: [{ slug: "alta" }] });
      }
      if (url.pathname === "/v1/accuracy/live-summary") {
        return failMode
          ? Response.json({ bad: true })
          : Response.json({ sampleCount: 42, lastVerifiedAt: checkedAt, source: "d1", models: [] });
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const obsOk = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://resorts/alta/observations" })));
      expect(obsOk.source.url).toBe("https://api.cirque.ski/v1/resorts/alta/observations");
      expect(obsOk.updatedAt).toBe(checkedAt);

      const catOk = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://resorts/catalog" })));
      expect(catOk.source.url).toBe("https://api.cirque.ski/v1/dashboard");
      expect(catOk.leaders).toEqual([{ slug: "alta" }]);

      const accOk = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://accuracy/summary" })));
      expect(accOk.source.url).toBe("https://api.cirque.ski/v1/accuracy/live-summary");
      expect(accOk.liveSummary.sampleCount).toBe(42);

      failMode = true;
      const obsBad = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://resorts/alta/observations" })));
      expect(obsBad).toMatchObject({ status: "unknown", reason: "invalid_response", source: { url: "https://api.cirque.ski/v1/resorts/alta/observations" } });

      const catBad = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://resorts/catalog" })));
      expect(catBad).toMatchObject({ status: "unknown", reason: "invalid_response", source: { url: "https://api.cirque.ski/v1/dashboard" } });

      const accBad = JSON.parse(readResourceText(await client.readResource({ uri: "cirque://accuracy/summary" })));
      expect(accBad).toMatchObject({
        status: "unknown",
        reason: "invalid_response",
        source: { url: "https://api.cirque.ski/v1/accuracy/live-summary" },
        liveSummary: { status: "unknown", reason: "invalid_response" },
      });
    },
  );
});

// ---------------------------------------------------------------------------
// 3. Upstream fetch() hardening: 429, 204, 302, body cancel, Content-Length, abort
// ---------------------------------------------------------------------------

test("upstream 429, 503, 302, 204, oversized Content-Length, and throwing stream cancel are handled safely", async () => {
  const cancelledPaths: string[] = [];

  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/resorts/rate-limited/observations") {
        return new Response(
          makeTrackableStream([new TextEncoder().encode("too many requests")], {
            onCancel: () => cancelledPaths.push("429"),
          }),
          { status: 429 },
        );
      }
      if (url.pathname === "/v1/resorts/redirected/observations") {
        return new Response(
          makeTrackableStream([new TextEncoder().encode("moved")], {
            onCancel: () => cancelledPaths.push("302"),
          }),
          { status: 302, headers: { location: "https://evil.example/" } },
        );
      }
      if (url.pathname === "/v1/resorts/no-content/observations") {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/v1/resorts/cl-too-large/observations") {
        return new Response(
          makeTrackableStream([new TextEncoder().encode("{}")], {
            onCancel: () => cancelledPaths.push("content-length"),
          }),
          { status: 200, headers: { "content-length": String(600 * 1024) } },
        );
      }
      if (url.pathname === "/v1/resorts/stream-too-large-throw/observations") {
        return new Response(
          makeTrackableStream([new Uint8Array(513 * 1024).fill(97), new Uint8Array(16)], {
            throwOnCancel: true,
            onCancel: () => cancelledPaths.push("stream-too-large"),
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/v1/resorts/invalid-utf8-throw/observations") {
        return new Response(
          makeTrackableStream([new Uint8Array([0xff, 0xfe, 0xfd]), new Uint8Array(16)], {
            throwOnCancel: true,
            onCancel: () => cancelledPaths.push("invalid-utf8"),
          }),
          { status: 200 },
        );
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const rateLimited = await client.callTool({ name: "get_resort_observations", arguments: { resort: "rate-limited" } });
      expect(rateLimited.isError).toBe(true);
      expect(rateLimited.structuredContent).toMatchObject({
        status: "unknown",
        reason: "rate_limited",
        message: expect.stringMatching(/rate-limiting/i),
      });

      const redirected = await client.callTool({ name: "get_resort_observations", arguments: { resort: "redirected" } });
      expect(redirected.isError).toBe(true);
      expect(redirected.structuredContent).toMatchObject({ status: "unknown", reason: "upstream_unavailable" });

      const noContent = await client.callTool({ name: "get_resort_observations", arguments: { resort: "no-content" } });
      expect(noContent.isError).toBe(true);
      expect(noContent.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });

      const clTooLarge = await client.callTool({ name: "get_resort_observations", arguments: { resort: "cl-too-large" } });
      expect(clTooLarge.isError).toBe(true);
      expect(clTooLarge.structuredContent).toMatchObject({ status: "unknown", reason: "response_too_large" });

      const streamTooLarge = await client.callTool({ name: "get_resort_observations", arguments: { resort: "stream-too-large-throw" } });
      expect(streamTooLarge.isError).toBe(true);
      expect(streamTooLarge.structuredContent).toMatchObject({ status: "unknown", reason: "response_too_large" });

      const invalidUtf8 = await client.callTool({ name: "get_resort_observations", arguments: { resort: "invalid-utf8-throw" } });
      expect(invalidUtf8.isError).toBe(true);
      expect(invalidUtf8.structuredContent).toMatchObject({ status: "unknown", reason: "invalid_response" });

      expect(cancelledPaths).toEqual([
        "429",
        "302",
        "content-length",
        "stream-too-large",
        "invalid-utf8",
      ]);
    },
  );
});

test("cancelling an MCP tool or resource request aborts the upstream fetch signal", async () => {
  const abortedUrls: string[] = [];
  const defer = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  let startedGate = defer();
  let abortedGate = defer();

  await withMockServer(
    (url, init) =>
      new Promise<Response>((_resolve, reject) => {
        startedGate.resolve();
        const signal = init?.signal;
        const onAbort = () => {
          abortedUrls.push(url.pathname);
          abortedGate.resolve();
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      }),
    async (client) => {
      const toolController = new AbortController();
      const toolPromise = client.callTool(
        { name: "get_resort_observations", arguments: { resort: "alta" } },
        { signal: toolController.signal },
      );
      await startedGate.promise;
      toolController.abort();
      await expect(toolPromise).rejects.toThrow();
      await abortedGate.promise;

      startedGate = defer();
      abortedGate = defer();
      const resController = new AbortController();
      const resPromise = client.readResource(
        { uri: "cirque://resorts/alta/observations" },
        { signal: resController.signal },
      );
      await startedGate.promise;
      resController.abort();
      await expect(resPromise).rejects.toThrow();
      await abortedGate.promise;

      expect(abortedUrls).toEqual([
        "/v1/resorts/alta/observations",
        "/v1/resorts/alta/observations",
      ]);
    },
  );
});

// ---------------------------------------------------------------------------
// 4. Completions, get_point_forecast bands, slugsInputSchema, prompt bounds
// ---------------------------------------------------------------------------

test("completeResortSlug bounds query length, filters non-string/invalid slugs, and deduplicates", async () => {
  const receivedQueries: string[] = [];
  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/resorts/search") {
        receivedQueries.push(url.searchParams.get("q") ?? "");
        return Response.json([
          { slug: null },
          { slug: undefined },
          { slug: 12345 },
          { slug: "../escape" },
          { slug: "Alta-Uppercase" },
          { slug: "alta" },
          { slug: "alta" },
          { slug: "snowbird" },
        ]);
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const longValue = "  " + "a".repeat(180) + "  ";
      const longCompletion = await client.complete({
        ref: { type: "ref/resource", uri: "cirque://resorts/{slug}/forecast" },
        argument: { name: "slug", value: longValue },
      });
      expect(longCompletion.completion.values).toEqual([]);
      expect(receivedQueries).toEqual([]);

      const completion = await client.complete({
        ref: { type: "ref/resource", uri: "cirque://resorts/{slug}/forecast" },
        argument: { name: "slug", value: "  alt  " },
      });
      expect(receivedQueries).toEqual(["alt"]);
      expect(completion.completion.values).toEqual(["alta", "snowbird"]);
      expect(completion.completion.values).not.toContain("null");
      expect(completion.completion.values).not.toContain("undefined");
    },
  );
});

test("get_point_forecast forwards region like the API and web, and validates it", async () => {
  const seen: URL[] = [];
  await withMockServer(
    (url) => {
      seen.push(url);
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      await client.callTool({
        name: "get_point_forecast",
        arguments: { lat: 40.5885, lon: -111.637, name: "Twin Peaks", region: " Wasatch " },
      });
      expect(seen.at(-1)?.searchParams.get("region")).toBe("Wasatch");

      const before = seen.length;
      const tooLong = await client
        .callTool({ name: "get_point_forecast", arguments: { lat: 1, lon: 1, region: "x".repeat(129) } })
        .catch(() => ({ isError: true }));
      expect(tooLong.isError).toBe(true);
      expect(seen).toHaveLength(before);
    },
  );
});

test("get_point_forecast returns compact bands in structured data and preserves _meta.bands for compatibility", async () => {
  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/forecast/point") {
        return Response.json({
          resortSlug: "point-40.58--111.64",
          resortName: "Twin Peaks",
          region: "Custom Point",
          timezone: "America/Denver",
          briefing: { headline: "14 cm expected" },
          provenance: { generatedAt: checkedAt },
          bands: {
            base: makeBand("base", 2545, 18, 34),
            mid: makeBand("mid", 2945, 24, 44),
            summit: makeBand("summit", 3395, 29, 52),
          },
        });
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const res = await client.callTool({
        name: "get_point_forecast",
        arguments: { lat: 40.5885, lon: -111.637, elevationM: 2945, name: "Twin Peaks" },
      });
      expect(res.isError).toBeFalsy();
      const data = (res.structuredContent as { data: Record<string, unknown> }).data;
      const bands = data.bands as Record<string, Record<string, unknown>>;
      expect(bands.base.elevationM).toBe(2545);
      expect(bands.mid.snow48h).toMatchObject({ p50Cm: 24 });
      expect(bands.summit.snow7d).toMatchObject({ p50Cm: 52 });
      for (const k of ["base", "mid", "summit"]) {
        expect("hourly" in bands[k]).toBe(false);
        expect("daily" in bands[k]).toBe(false);
      }
      expect((res._meta as { bands?: Record<string, Record<string, unknown>> })?.bands).toEqual(bands);
    },
  );
});

test("slugsInputSchema trims array elements, deduplicates, scales CSV max length, and prompt args enforce bounds", async () => {
  const seenQueries: string[] = [];
  await withMockServer(
    (url) => {
      seenQueries.push(url.pathname + url.search);
      if (url.pathname === "/v1/dashboard") {
        return Response.json({ generatedAt: checkedAt, leaders: [] });
      }
      if (url.pathname === "/v1/compare") {
        return Response.json([{ slug: "alta" }]);
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      // Array elements trimmed + deduplicated
      const arrRes = await client.callTool({
        name: "get_snow_dashboard",
        arguments: { slugs: [" alta ", "snowbird", "alta"] },
      });
      expect(arrRes.isError).toBeFalsy();
      expect(seenQueries.at(-1)).toBe("/v1/dashboard?slugs=alta%2Csnowbird");

      // CSV deduplicated
      const csvRes = await client.callTool({
        name: "compare_resorts",
        arguments: { slugs: "alta, snowbird, alta" },
      });
      expect(csvRes.isError).toBeFalsy();
      expect(seenQueries.at(-1)).toBe("/v1/compare?slugs=alta%2Csnowbird");

      // Long CSV over 1000 chars is rejected for get_snow_dashboard, matching the API
      const twentyLongSlugs = Array.from({ length: 20 }, (_, i) => `resort-${String(i).padStart(2, "0")}-${"x".repeat(50)}`).join(",");
      expect(twentyLongSlugs.length).toBeGreaterThan(1000);
      const countBeforeLong = seenQueries.length;
      const longCsvRes = await client.callTool({
        name: "get_snow_dashboard",
        arguments: { slugs: twentyLongSlugs },
      }).catch(() => ({ isError: true }));
      expect(longCsvRes.isError).toBe(true);
      expect(seenQueries).toHaveLength(countBeforeLong);

      // Negative slugsInputSchema bounds tests: >15 slugs, invalid slug in array, >40 slugs
      const sixteenSlugs = Array.from({ length: 16 }, (_, i) => `resort-${i}`);
      const countBeforeInvalid = seenQueries.length;
      const overMaxArr = await client.callTool({ name: "compare_resorts", arguments: { slugs: sixteenSlugs } }).catch(() => ({ isError: true }));
      expect(overMaxArr.isError).toBe(true);
      const overMaxCsv = await client.callTool({ name: "compare_resorts", arguments: { slugs: sixteenSlugs.join(",") } }).catch(() => ({ isError: true }));
      expect(overMaxCsv.isError).toBe(true);
      const badArrSlug = await client.callTool({ name: "compare_resorts", arguments: { slugs: ["../bad"] } }).catch(() => ({ isError: true }));
      expect(badArrSlug.isError).toBe(true);
      const fortyOneSlugs = Array.from({ length: 41 }, (_, i) => `resort-${i}`);
      const overDashMax = await client.callTool({ name: "get_snow_dashboard", arguments: { slugs: fortyOneSlugs } }).catch(() => ({ isError: true }));
      expect(overDashMax.isError).toBe(true);
      const sixteenDash = await client.callTool({ name: "get_snow_dashboard", arguments: { slugs: sixteenSlugs } }).catch(() => ({ isError: true }));
      expect(sixteenDash.isError).toBe(true);
      expect(seenQueries).toHaveLength(countBeforeInvalid);

      // Prompt args reject whitespace-only and overly long inputs
      await expect(
        client.getPrompt({ name: "plan-powder-trip", arguments: { region: "   " } }),
      ).rejects.toThrow();
      await expect(
        client.getPrompt({ name: "plan-powder-trip", arguments: { region: "Wasatch", days: "x".repeat(25) } }),
      ).rejects.toThrow();
      await expect(
        client.getPrompt({ name: "compare-resorts", arguments: { resorts: "a".repeat(501) } }),
      ).rejects.toThrow();
      await expect(
        client.getPrompt({ name: "explain-forecast-physics", arguments: { resort: "a".repeat(101) } }),
      ).rejects.toThrow();
    },
  );
});

// ---------------------------------------------------------------------------
// 5. Widgets & get_accuracy_summary partial/dual failure
// ---------------------------------------------------------------------------

test("widgets surface unknown messages, empty leader state, safe root URL fallback, and Number.isFinite guard", async () => {
  await withMockServer(
    () => Response.json({}, { status: 404 }),
    async (client) => {
      const forecastHtml = readResourceText(await client.readResource({ uri: "ui://widget/forecast-card.html" }));
      const dashHtml = readResourceText(await client.readResource({ uri: "ui://widget/snow-dashboard.html" }));

      // Forecast widget: status === "unknown" surfaces out.message & opens root https://cirque.ski
      const openedUnknown: Array<{ href: string }> = [];
      const unknownForecastEls = runWidgetScript(
        forecastHtml,
        {
          theme: "dark",
          openExternal: (arg: { href: string }) => openedUnknown.push(arg),
          toolOutput: {
            status: "unknown",
            reason: "not_found",
            message: "Cirque has no record for that identifier.",
          },
        },
        ["name", "summary", "bands", "btn-obs", "btn-open"],
      );
      expect(unknownForecastEls.get("name")?.textContent).toBe("Forecast unavailable");
      expect(unknownForecastEls.get("summary")?.textContent).toBe("Cirque has no record for that identifier.");
      expect(unknownForecastEls.get("bands")?.children).toHaveLength(0);
      unknownForecastEls.get("btn-open")?.onclick?.();
      expect(openedUnknown).toEqual([{ href: "https://cirque.ski" }]);

      // Forecast widget: blank slug falls back to https://cirque.ski even if meta.resortUrl is set, and non-finite snow values are ignored
      const openedEmptySlug: Array<{ href: string }> = [];
      const nonFiniteForecastEls = runWidgetScript(
        forecastHtml,
        {
          theme: "light",
          openExternal: (arg: { href: string }) => openedEmptySlug.push(arg),
          toolOutput: {
            data: {
              resortSlug: "   ",
              resortName: "Mystery Peak",
              briefing: { headline: "Testing non-finite numbers" },
            },
          },
          toolResponseMetadata: {
            resortUrl: "https://cirque.ski/forecast/alta",
            bands: {
              base: { snow48h: { p50Cm: Number.NaN }, snow7d: { p50Cm: Number.POSITIVE_INFINITY }, snowQuality: "dry" },
              mid: { snow48h: { p50Cm: Number.POSITIVE_INFINITY }, snow7d: { p50Cm: 12.5 } },
            },
          },
        },
        ["name", "summary", "bands", "btn-obs", "btn-open"],
      );
      expect(nonFiniteForecastEls.get("bands")?.children.map((c) => c.children.map((n) => n.textContent))).toEqual([
        ["base", "dry"],
        ["mid", "12.5 cm / 7d"],
      ]);
      nonFiniteForecastEls.get("btn-open")?.onclick?.();
      expect(openedEmptySlug).toEqual([{ href: "https://cirque.ski" }]);

      // Dashboard widget: undefined toolOutput shows loading state before tool output arrives
      const loadingDashEls = runWidgetScript(
        dashHtml,
        { theme: "dark" },
        ["rows"],
      );
      expect(loadingDashEls.get("rows")?.children.map((c) => c.textContent)).toEqual([
        "Loading snowfall leaderboard...",
      ]);

      // Dashboard widget: missing/non-array leaders shows unavailable state rather than empty query
      const malformedDashEls = runWidgetScript(
        dashHtml,
        { theme: "dark", toolOutput: { data: {} } },
        ["rows"],
      );
      expect(malformedDashEls.get("rows")?.children.map((c) => c.textContent)).toEqual([
        "Snowfall leaderboard is currently unavailable.",
      ]);

      // Dashboard widget: status === "unknown" surfaces out.message
      const unknownDashEls = runWidgetScript(
        dashHtml,
        {
          theme: "dark",
          toolOutput: {
            status: "unknown",
            reason: "rate_limited",
            message: "The Cirque API is temporarily rate-limiting requests. Try again shortly.",
          },
        },
        ["rows"],
      );
      expect(unknownDashEls.get("rows")?.children.map((c) => c.textContent)).toEqual([
        "The Cirque API is temporarily rate-limiting requests. Try again shortly.",
      ]);

      // Dashboard widget: empty leaders shows clear empty state
      const emptyDashEls = runWidgetScript(
        dashHtml,
        {
          theme: "light",
          toolOutput: { data: { leaders: [] } },
        },
        ["rows"],
      );
      expect(emptyDashEls.get("rows")?.children).toHaveLength(1);
      expect(emptyDashEls.get("rows")?.children[0]?.textContent).toMatch(/no resorts/i);

      // Dashboard widget: non-finite snow values are ignored
      const nonFiniteDashEls = runWidgetScript(
        dashHtml,
        {
          theme: "dark",
          toolOutput: {
            data: {
              leaders: [
                { slug: "alta", name: "Alta", snow48h: { p50Cm: Number.NaN }, snow7d: { p50Cm: 30 } },
                { slug: "snowbird", name: "Snowbird", snow48h: { p50Cm: Number.POSITIVE_INFINITY }, snow7d: { p50Cm: Number.NEGATIVE_INFINITY } },
              ],
            },
          },
        },
        ["rows"],
      );
      expect(nonFiniteDashEls.get("rows")?.children.map((r) => r.children.map((n) => n.textContent))).toEqual([
        ["Alta", "30 cm / 7d"],
        ["Snowbird", ""],
      ]);

      // Both widgets say when a forecast is old, and the leaderboard names resorts without one
      const generatedAt = "2026-12-19T07:00:00.000Z";
      const madeAt = new Date(generatedAt).toLocaleString();
      const oldForecastEls = runWidgetScript(
        forecastHtml,
        {
          toolOutput: {
            data: {
              resortSlug: "alta",
              briefing: { headline: "10 cm by Friday" },
              provenance: { cacheStatus: "stale", generatedAt },
            },
          },
        },
        ["name", "summary", "bands", "btn-obs", "btn-open"],
      );
      expect(oldForecastEls.get("summary")?.textContent).toBe(
        `Weather models could not be reached. This is an older forecast, made ${madeAt}. 10 cm by Friday`,
      );
      const partialDashEls = runWidgetScript(
        dashHtml,
        {
          toolOutput: {
            data: {
              leaders: [{ slug: "alta", name: "Alta", snow48h: { p50Cm: 12 }, stale: true, generatedAt }],
              unavailableSlugs: ["snowbird"],
            },
          },
        },
        ["rows"],
      );
      const [oldRow, gaps] = partialDashEls.get("rows")?.children ?? [];
      expect(oldRow?.children.map((n) => n.textContent)).toEqual([
        "Alta",
        `12 cm / 48h (older forecast, made ${madeAt})`,
      ]);
      expect(gaps?.textContent).toBe("No current forecast: snowbird");
    },
  );
});

test("get_accuracy_summary validates shapes and exposes per-section errors on partial and dual failure", async () => {
  const validScorecard = {
    benchmarkName: "CirqueBench-CONUS-v3",
    updatedAt: checkedAt,
    models: [{ modelId: "cirque", maeCm: 4.29 }],
  };
  const validLive = {
    sampleCount: 15,
    lastVerifiedAt: checkedAt,
    source: "d1",
    models: [],
  };

  let mode: "partial-live-malformed" | "partial-scorecard-503" | "dual-failure" = "partial-live-malformed";

  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/accuracy") {
        if (mode === "partial-live-malformed") return Response.json(validScorecard);
        if (mode === "partial-scorecard-503") return new Response("down", { status: 503 });
        return new Response("limited", { status: 429 });
      }
      if (url.pathname === "/v1/accuracy/live-summary") {
        if (mode === "partial-live-malformed") return Response.json({ unexpected: true });
        if (mode === "partial-scorecard-503") return Response.json(validLive);
        return new Response("down", { status: 503 });
      }
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      // Partial degradation: scorecard valid, live-summary malformed
      mode = "partial-live-malformed";
      const partial1 = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
      expect(partial1.isError).toBeFalsy();
      expect(partial1.structuredContent).toMatchObject({
        source: {
          scorecard: { url: "https://api.cirque.ski/v1/accuracy" },
          liveSummary: { url: "https://api.cirque.ski/v1/accuracy/live-summary" },
        },
        data: {
          scorecard: validScorecard,
          liveSummary: null,
          errors: {
            liveSummary: { reason: "invalid_response", message: expect.any(String) },
          },
        },
      });

      // Partial degradation: scorecard 503, live-summary valid
      mode = "partial-scorecard-503";
      const partial2 = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
      expect(partial2.isError).toBeFalsy();
      expect(partial2.structuredContent).toMatchObject({
        data: {
          scorecard: null,
          liveSummary: validLive,
          errors: {
            scorecard: { reason: "upstream_unavailable", message: expect.any(String) },
          },
        },
      });

      // Dual failure: preserves both sources and both reasons
      mode = "dual-failure";
      const dual = await client.callTool({ name: "get_accuracy_summary", arguments: {} });
      expect(dual.isError).toBe(true);
      expect(dual.structuredContent).toMatchObject({
        status: "unknown",
        source: {
          scorecard: { url: "https://api.cirque.ski/v1/accuracy" },
          liveSummary: { url: "https://api.cirque.ski/v1/accuracy/live-summary" },
        },
        errors: {
          scorecard: { reason: "rate_limited", message: expect.stringMatching(/rate-limiting/i) },
          liveSummary: { reason: "upstream_unavailable", message: expect.any(String) },
        },
      });
    },
  );
});

test("observations tools and resources turn missing placeholders into null without mutating input", async () => {
  const payload = {
    resortSlug: "alta",
    updatedAt: checkedAt,
    stations: [
      {
        stationId: "765:UT:SNTL",
        stationName: "Alta Collins",
        snowDepthCm: 0,
        snow24hCm: 0,
        missing: ["snowDepthCm", "snow24hCm", 42, null],
      },
      {
        stationId: "no-array-missing",
        snowDepthCm: 0,
        missing: "not-an-array",
      },
      null,
      "malformed-station",
    ],
  };

  await withMockServer(
    (url) => {
      if (url.pathname === "/v1/resorts/alta/observations") return Response.json(payload);
      return Response.json({}, { status: 404 });
    },
    async (client) => {
      const tool = await client.callTool({
        name: "get_resort_observations",
        arguments: { resort: "alta" },
      });
      const data = (tool.structuredContent as { data: Record<string, unknown> }).data;
      const stations = data.stations as Array<Record<string, unknown> | null | string>;
      expect(stations[0]).toMatchObject({
        stationId: "765:UT:SNTL",
        snowDepthCm: null,
        snow24hCm: null,
      });
      expect(stations[1]).toEqual({
        stationId: "no-array-missing",
        snowDepthCm: 0,
        missing: "not-an-array",
      });
      expect(stations[2]).toBeNull();
      expect(stations[3]).toBe("malformed-station");
      expect((payload.stations[0] as { snowDepthCm: number }).snowDepthCm).toBe(0);

      const resource = await client.readResource({ uri: "cirque://resorts/alta/observations" });
      const parsed = JSON.parse(
        resource.contents[0] && "text" in resource.contents[0] ? resource.contents[0].text : "{}",
      );
      expect(parsed.stations[0]).toMatchObject({
        snowDepthCm: null,
        snow24hCm: null,
      });
      expect(parsed.stations[1]).toMatchObject({ snowDepthCm: 0, missing: "not-an-array" });
    },
  );
});
