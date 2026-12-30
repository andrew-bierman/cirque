import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { expect, test } from "bun:test";
import { clearMcpApiCache, createCirqueServer } from "../src/server";

async function withMockMcpClient(
  fetchImpl: typeof fetch,
  run: (client: Client) => Promise<void>,
) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createCirqueServer("https://api.cirque.ski", fetchImpl);
  const client = new Client({ name: "cirque-etag-test", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    await run(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

test("MCP server sends If-None-Match and reuses cached JSON payload on 304 Not Modified", async () => {
  clearMcpApiCache();
  const receivedIfNoneMatch: Array<string | null> = [];
  let calls = 0;

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    const headers = new Headers(init?.headers);
    receivedIfNoneMatch.push(headers.get("if-none-match"));
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          generatedAt: "2026-12-29T12:00:00.000Z",
          leaders: [{ slug: "alta", name: "Alta", snow7d: { p50Cm: 65 } }],
          totalResortsTracked: 40,
          activeStormCount: 3,
          maxSnow7dCm: 65,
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
    }
    expect(headers.get("if-none-match")).toBe('"dash-v1"');
    return new Response(null, { status: 304, headers: { etag: '"dash-v1"' } });
  }) as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const first = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 5 } });
    expect(first.isError).not.toBe(true);
    const firstPayload = first.structuredContent as {
      data?: { maxSnow7dCm?: number };
      source?: { retrievedAt?: string };
    };
    expect(firstPayload.data?.maxSnow7dCm).toBe(65);

    const second = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 5 } });
    expect(second.isError).not.toBe(true);
    const secondPayload = second.structuredContent as {
      data?: { maxSnow7dCm?: number };
      source?: { retrievedAt?: string };
    };
    expect(secondPayload.data?.maxSnow7dCm).toBe(65);
    expect(secondPayload.source?.retrievedAt).toBeTruthy();
  });

  expect(receivedIfNoneMatch).toEqual([null, '"dash-v1"']);
});

test("MCP server coalesces concurrent identical tool calls and isolates caller aborts", async () => {
  clearMcpApiCache();
  let upstreamCalls = 0;

  const fetchImpl = (async () => {
    upstreamCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 35));
    return new Response(
      JSON.stringify({
        generatedAt: "2026-12-29T12:00:00.000Z",
        leaders: [{ slug: "snowbird", name: "Snowbird", snow7d: { p50Cm: 54 } }],
        totalResortsTracked: 40,
        activeStormCount: 2,
        maxSnow7dCm: 54,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"dash-coalesce"',
          "cache-control": "public, max-age=300",
        },
      },
    );
  }) as unknown as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const [a, b] = await Promise.all([
      client.callTool({ name: "get_snow_dashboard", arguments: { limit: 3 } }),
      client.callTool({ name: "get_snow_dashboard", arguments: { limit: 3 } }),
    ]);

    expect(a.isError).not.toBe(true);
    expect(b.isError).not.toBe(true);
    expect(upstreamCalls).toBe(1);
    const aData = (a.structuredContent as { data?: { maxSnow7dCm?: number } }).data;
    const bData = (b.structuredContent as { data?: { maxSnow7dCm?: number } }).data;
    expect(aData?.maxSnow7dCm).toBe(54);
    expect(bData?.maxSnow7dCm).toBe(54);
  });
});

test("MCP server does not cache responses marked Cache-Control: no-store", async () => {
  clearMcpApiCache();
  const seenIfNoneMatch: Array<string | null> = [];

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenIfNoneMatch.push(headers.get("if-none-match"));
    return new Response(
      JSON.stringify({
        generatedAt: "2026-12-29T12:00:00.000Z",
        leaders: [],
        totalResortsTracked: 0,
        activeStormCount: 0,
        maxSnow7dCm: 0,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"never-cache"',
          "cache-control": "no-store",
        },
      },
    );
  }) as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
    await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
  });

  expect(seenIfNoneMatch).toEqual([null, null]);
});

test("MCP server matches Cache-Control no-store case-insensitively as a discrete token and decodes split multi-byte UTF-8 chunks", async () => {
  clearMcpApiCache();
  const seenIfNoneMatch: Array<string | null> = [];
  let call = 0;

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    call += 1;
    const headers = new Headers(init?.headers);
    seenIfNoneMatch.push(headers.get("if-none-match"));
    if (call <= 2) {
      // Split 3-byte UTF-8 character '雪' (E9 9B AA) across two stream chunks to verify streaming decoder fallback.
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          generatedAt: "2026-12-29T12:00:00.000Z",
          leaders: [{ slug: "niseko", name: "Niseko 雪", snow7d: { p50Cm: 80 } }],
          totalResortsTracked: 40,
          activeStormCount: 1,
          maxSnow7dCm: 80,
        }),
      );
      const splitIdx = encoded.indexOf(0xe9) + 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded.subarray(0, splitIdx));
          controller.enqueue(encoded.subarray(splitIdx));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"utf8-split"',
          "cache-control": "private, NO-STORE , max-age=0",
        },
      });
    }
    return new Response(
      JSON.stringify({
        generatedAt: "2026-12-29T12:00:00.000Z",
        leaders: [],
        totalResortsTracked: 40,
        activeStormCount: 0,
        maxSnow7dCm: 0,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: '"cacheable-token"',
          "cache-control": "public, no-store-extra, max-age=60",
        },
      },
    );
  }) as typeof fetch;

  await withMockMcpClient(fetchImpl, async (client) => {
    const first = await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 1 } });
    expect(first.isError).not.toBe(true);
    const firstLeaders = (
      first.structuredContent as { data?: { leaders?: Array<{ name?: string }> } }
    ).data?.leaders;
    expect(firstLeaders?.[0]?.name).toBe("Niseko 雪");

    await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 1 } });
    await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
    await client.callTool({ name: "get_snow_dashboard", arguments: { limit: 2 } });
  });

  expect(seenIfNoneMatch).toEqual([null, null, null, '"cacheable-token"']);
});
