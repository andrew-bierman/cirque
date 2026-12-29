import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { expect, test } from "bun:test";
import { clearMcpApiCache, createCirqueServer } from "../src/server";
import worker from "../src/worker";

async function withMockMcpClient(
  fetchImpl: typeof fetch,
  run: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createCirqueServer("https://api.cirque.ski", fetchImpl);
  const client = new Client({ name: "cirque-contract-edge-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await run(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

test("MCP server treats uncached 304 Not Modified as upstream_unavailable", async () => {
  clearMcpApiCache();
  const fetchImpl = (async () =>
    new Response(null, { status: 304, headers: { etag: '"ghost"' } })) as unknown as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const res = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 3 } });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({
      reason: "upstream_unavailable",
    });
  });
});

test("MCP server evicts ETag cache entry when 304 responds with Cache-Control: no-store", async () => {
  clearMcpApiCache();
  const seenIfNoneMatch: Array<string | null> = [];
  let call = 0;

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    call += 1;
    const headers = new Headers(init?.headers);
    seenIfNoneMatch.push(headers.get("if-none-match"));
    if (call === 2) {
      return new Response(null, {
        status: 304,
        headers: {
          etag: '"dash-v1"',
          "cache-control": "private, no-store",
        },
      });
    }
    return new Response(
      JSON.stringify({
        generatedAt: "2026-12-29T12:00:00.000Z",
        leaders: [{ slug: "alta", name: "Alta", snow7d: { p50Cm: 42 } }],
        totalResortsTracked: 40,
        activeStormCount: 1,
        maxSnow7dCm: 42,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"dash-v1"',
          "cache-control": "public, max-age=300",
        },
      },
    );
  }) as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const first = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 4 } });
    const second = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 4 } });
    const third = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 4 } });

    expect(first.isError).not.toBe(true);
    expect(second.isError).not.toBe(true);
    expect(third.isError).not.toBe(true);
  });

  expect(seenIfNoneMatch).toEqual([null, '"dash-v1"', null]);
});

test("MCP server propagates x-cirque-unavailable-slugs updates across 304 Not Modified", async () => {
  clearMcpApiCache();
  let call = 0;

  const fetchImpl = (async () => {
    call += 1;
    if (call === 1) {
      return new Response(
        JSON.stringify({
          generatedAt: "2026-12-29T12:00:00.000Z",
          leaders: [{ slug: "alta", name: "Alta", snow7d: { p50Cm: 30 } }],
          totalResortsTracked: 40,
          activeStormCount: 1,
          maxSnow7dCm: 30,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            etag: '"dash-slugs"',
            "cache-control": "public, max-age=300",
            "x-cirque-unavailable-slugs": "snowbird,brighton",
          },
        },
      );
    }
    return new Response(null, {
      status: 304,
      headers: {
        etag: '"dash-slugs"',
        "x-cirque-unavailable-slugs": "",
      },
    });
  }) as unknown as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const first = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
    const firstData = (first.structuredContent as { data?: { unavailableSlugs?: string[] } }).data;
    expect(firstData?.unavailableSlugs).toEqual(["snowbird", "brighton"]);

    const second = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
    const secondData = (second.structuredContent as { data?: { unavailableSlugs?: string[] } }).data;
    expect(secondData?.unavailableSlugs).toBeUndefined();
  });
});

test("MCP worker error responses always set Cache-Control: no-store", async () => {
  const env = {
    CIRQUE_API_ORIGIN: "https://api.cirque.ski",
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };

  const cases: Array<[Request, number]> = [
    [new Request("https://mcp.cirque.ski/health"), 404],
    [
      new Request("https://mcp.cirque.ski/mcp", {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: "{}",
      }),
      403,
    ],
    [new Request("https://mcp.cirque.ski/mcp", { method: "GET" }), 405],
    [
      new Request("https://mcp.cirque.ski/mcp", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{}",
      }),
      415,
    ],
    [
      new Request("https://mcp.cirque.ski/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
      400,
    ],
  ];

  for (const [req, expectedStatus] of cases) {
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(expectedStatus);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { error?: unknown };
    expect(typeof body.error).toBe("string");
  }
});
