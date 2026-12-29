import { expect, test } from "bun:test";
import worker from "../src/worker";

const ENDPOINT = "https://mcp.cirque.ski/mcp";
const MAX_BODY_BYTES = 16 * 1024;
const encoder = new TextEncoder();
const initBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "worker-edge-test", version: "0.1.0" },
  },
});

const envWithLimiter = (
  limit: (input: { key: string }) => Promise<{ success: boolean }> = async () => ({ success: true }),
) => ({
  CIRQUE_API_ORIGIN: "https://api.cirque.ski",
  MCP_RATE_LIMITER: { limit },
});

function jsonRequest(body: BodyInit | null, extraHeaders: Record<string, string> = {}) {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      host: "mcp.cirque.ski",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body,
  });
}

function chunkedRequest(bytes: Uint8Array) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, Math.floor(bytes.length / 2)));
      controller.enqueue(bytes.slice(Math.floor(bytes.length / 2)));
      controller.close();
    },
  });
  return jsonRequest(stream);
}

test("worker rejects malformed JSON, invalid UTF-8, missing bodies, and non-object JSON-RPC payloads", async () => {
  const invalidUtf8 = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([0xff, 0xfe]));
      controller.close();
    },
  });
  const cases: Array<[string, Request, string]> = [
    ["malformed JSON", jsonRequest("{"), "Invalid JSON-RPC body"],
    ["empty body", jsonRequest(""), "Invalid JSON-RPC body"],
    ["invalid UTF-8", jsonRequest(invalidUtf8), "Invalid JSON-RPC body"],
    ["missing body", jsonRequest(null), "Missing JSON-RPC body"],
    ["null payload", jsonRequest("null"), "Send one JSON-RPC message per request"],
    ["array payload", jsonRequest("[]"), "Send one JSON-RPC message per request"],
    ["number payload", jsonRequest("42"), "Send one JSON-RPC message per request"],
    ["boolean payload", jsonRequest("true"), "Send one JSON-RPC message per request"],
    ["string payload", jsonRequest('"text"'), "Send one JSON-RPC message per request"],
  ];

  for (const [label, request, expectedError] of cases) {
    const res = await worker.fetch(request, envWithLimiter());
    expect(res.status, label).toBe(400);
    expect(await res.json(), label).toEqual({ error: expectedError });
  }
});

test("worker accepts exactly 16 KiB streams and rejects one byte over with or without Content-Length", async () => {
  const encodedInit = encoder.encode(initBody);
  const exactBytes = encoder.encode(
    initBody + " ".repeat(MAX_BODY_BYTES - encodedInit.byteLength),
  );
  expect(exactBytes.byteLength).toBe(MAX_BODY_BYTES);

  const exact = await worker.fetch(chunkedRequest(exactBytes), envWithLimiter());
  expect(exact.status).toBe(200);
  await exact.text();

  const tooBigBytes = encoder.encode(
    initBody + " ".repeat(MAX_BODY_BYTES - encodedInit.byteLength + 1),
  );
  expect(tooBigBytes.byteLength).toBe(MAX_BODY_BYTES + 1);
  const tooBig = await worker.fetch(chunkedRequest(tooBigBytes), envWithLimiter());
  expect(tooBig.status).toBe(413);
  expect(await tooBig.json()).toEqual({ error: "MCP request is too large" });

  let cancelled = false;
  const unreadStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("{}"));
      controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const prechecked = await worker.fetch(
    jsonRequest(unreadStream, { "content-length": String(MAX_BODY_BYTES + 1) }),
    envWithLimiter(),
  );
  expect(prechecked.status).toBe(413);
  expect(cancelled).toBe(true);
});

test("worker keys rate limits by cf-connecting-ip, falls back to unknown, and returns 429 with Retry-After", async () => {
  const keys: string[] = [];
  let allowed = true;
  const env = envWithLimiter(async ({ key }) => {
    keys.push(key);
    return { success: allowed };
  });

  const first = await worker.fetch(
    jsonRequest(initBody, { "cf-connecting-ip": "203.0.113.5" }),
    env,
  );
  expect(first.status).toBe(200);
  await first.text();

  allowed = false;
  const limited = await worker.fetch(jsonRequest(initBody), env);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect(await limited.json()).toEqual({ error: "Rate limit exceeded" });
  expect(keys).toEqual(["203.0.113.5", "unknown"]);

  const invalidType = await worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { host: "mcp.cirque.ski", "content-type": "text/plain" },
      body: initBody,
    }),
    env,
  );
  expect(invalidType.status).toBe(415);
  expect(keys).toEqual(["203.0.113.5", "unknown"]);
});

test("worker fails a misconfigured CIRQUE_API_ORIGIN once, before spending rate-limit quota", async () => {
  const keys: string[] = [];
  const env = {
    CIRQUE_API_ORIGIN: "api.cirque.ski",
    MCP_RATE_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: true };
      },
    },
  };
  const originalError = console.error;
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    for (const origin of ["api.cirque.ski", "http://api.cirque.ski", "https://user:pw@api.cirque.ski", "https://api.cirque.ski/v1"]) {
      const res = await worker.fetch(jsonRequest(initBody), { ...env, CIRQUE_API_ORIGIN: origin });
      expect(res.status, origin).toBe(500);
      expect(await res.json(), origin).toEqual({ error: "Server is misconfigured" });
    }
  } finally {
    console.error = originalError;
  }
  expect(keys).toEqual([]);
  expect(logged).toHaveLength(4);

  const ok = await worker.fetch(jsonRequest(initBody), { ...env, CIRQUE_API_ORIGIN: "https://api.cirque.ski" });
  expect(ok.status).toBe(200);
  await ok.text();
  expect(keys).toEqual(["unknown"]);
});
