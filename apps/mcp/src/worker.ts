import { createMcpHandler } from "agents/mcp/server";
import { apiOrigin, createCirqueServer } from "./server";

type Env = {
  CIRQUE_API_ORIGIN?: string;
  MCP_RATE_LIMITER: { limit(input: { key: string }): Promise<{ success: boolean }> };
};

const MAX_BODY_BYTES = 16 * 1024;
const ALLOWED_HOSTNAMES = ["mcp.cirque.ski", "localhost", "127.0.0.1", "[::1]"];
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

function error(status: number, message: string, headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  if (!merged.has("Cache-Control")) {
    merged.set("Cache-Control", "no-store");
  }
  return Response.json({ error: message }, { status, headers: merged });
}

async function readBody(request: Request): Promise<unknown | Response> {
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > MAX_BODY_BYTES) {
    await request.body?.cancel().catch(() => {});
    return error(413, "MCP request is too large");
  }
  const reader = request.body?.getReader();
  if (!reader) return error(400, "Missing JSON-RPC body");

  try {
    const first = await reader.read();
    if (first.done) {
      return error(400, "Invalid JSON-RPC body");
    }
    if (first.value.byteLength > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return error(413, "MCP request is too large");
    }

    const second = await reader.read();
    if (second.done) {
      // Single-chunk fast path skips the 16 KiB buffer allocation for typical JSON-RPC POSTs.
      return JSON.parse(UTF8_FATAL_DECODER.decode(first.value));
    }

    let total = first.value.byteLength + second.value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return error(413, "MCP request is too large");
    }
    const bytes = new Uint8Array(MAX_BODY_BYTES);
    bytes.set(first.value, 0);
    bytes.set(second.value, first.value.byteLength);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return error(413, "MCP request is too large");
      }
      bytes.set(value, total);
      total += value.length;
    }
    return JSON.parse(UTF8_FATAL_DECODER.decode(bytes.subarray(0, total)));
  } catch {
    return error(400, "Invalid JSON-RPC body");
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") return error(404, "Not found");

    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return error(403, "Origin not allowed");

    if (request.method !== "POST") return error(405, "Use MCP Streamable HTTP POST", { Allow: "POST" });
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return error(415, "Use application/json");
    }

    // A misconfigured origin otherwise fails inside the MCP handler on every request as an opaque
    // JSON-RPC internal error. Fail once, before any quota is spent, with a log an operator can act on.
    try {
      apiOrigin(env.CIRQUE_API_ORIGIN);
    } catch (err) {
      console.error("[cirque:mcp] invalid CIRQUE_API_ORIGIN", {
        error: err instanceof Error ? err.message : String(err),
      });
      return error(500, "Server is misconfigured");
    }

    // Only trust Cloudflare's edge-populated client address. The local shared key keeps
    // emulator runs bounded too. This quota is approximate and per Cloudflare location.
    const key = request.headers.get("cf-connecting-ip") ?? "unknown";
    let rateLimitResult: { success: boolean };
    try {
      rateLimitResult = await env.MCP_RATE_LIMITER.limit({ key });
    } catch (err) {
      console.warn("[cirque:mcp] rate limiter failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return error(503, "Rate limiter unavailable");
    }
    if (!rateLimitResult.success) {
      return error(429, "Rate limit exceeded", { "Retry-After": "60" });
    }

    const parsedBody = await readBody(request);
    if (parsedBody instanceof Response) return parsedBody;
    // One read-only message per request; don't permit a single inbound request to fan out.
    if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
      return error(400, "Send one JSON-RPC message per request");
    }

    const allowedHostnames = url.hostname.endsWith(".workers.dev")
      ? [...ALLOWED_HOSTNAMES, url.hostname]
      : ALLOWED_HOSTNAMES;
    return createMcpHandler(() => createCirqueServer(env.CIRQUE_API_ORIGIN), {
      corsOptions: false,
      allowedHostnames,
      allowedOriginHostnames: allowedHostnames,
    }).fetch(request, { parsedBody });
  },
};
