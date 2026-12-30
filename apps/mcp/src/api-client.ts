import { type JsonObject, explain, isPlainObject, noted, readUnavailableReason } from "./sanitizers";

export const DEFAULT_API = "https://api.cirque.ski";
export const MAX_API_BYTES = 512 * 1024;
export const MAX_RESULT_BYTES = 32 * 1024;

const MAX_MCP_ETAG_CACHE_ENTRIES = 64;
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TEXT_ENCODER = new TextEncoder();
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

export function apiOrigin(value: string = DEFAULT_API): URL {
  const base = new URL(value);
  const isLoopback = LOOPBACK_HOSTNAMES.has(base.hostname);
  if (
    (base.protocol !== "https:" && !(base.protocol === "http:" && isLoopback)) ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  ) {
    throw new Error("CIRQUE_API_ORIGIN must be an HTTPS origin or an HTTP loopback origin.");
  }
  return base;
}

/**
 * Sound UTF-8 byte-budget check: each UTF-16 code unit encodes to at most 3 UTF-8 bytes
 * (surrogate pairs encode to 4 bytes across 2 code units), so short strings bypass `TextEncoder.encode`.
 */
export function utf8ByteLengthWithin(limit: number, a: string, b = ""): boolean {
  if ((a.length + b.length) * 3 <= limit) return true;
  const total =
    TEXT_ENCODER.encode(a).byteLength + (b ? TEXT_ENCODER.encode(b).byteLength : 0);
  return total <= limit;
}

export function resourceJson(uri: URL, serialized: string) {
  return {
    contents: [{ uri: uri.href, mimeType: "application/json", text: serialized }],
  };
}

export function boundedResourceJson(uri: URL, value: JsonObject, onOversized: () => JsonObject) {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return resourceJson(uri, JSON.stringify(onOversized()));
  }
  return utf8ByteLengthWithin(MAX_RESULT_BYTES, serialized)
    ? resourceJson(uri, serialized)
    : resourceJson(uri, JSON.stringify(onOversized()));
}

export function output(
  value: JsonObject,
  isError = false,
  serialized = JSON.stringify(value),
  meta?: JsonObject,
) {
  return {
    content: [{ type: "text" as const, text: serialized }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
    ...(meta ? { _meta: meta } : {}),
  };
}

export function boundedOutput(
  value: JsonObject,
  onOversized: () => ReturnType<typeof output>,
  meta?: JsonObject,
) {
  let serialized: string;
  let metaSerialized = "";
  try {
    serialized = JSON.stringify(value);
    if (meta) metaSerialized = JSON.stringify(meta);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return onOversized();
  }
  return utf8ByteLengthWithin(MAX_RESULT_BYTES, serialized, metaSerialized)
    ? output(value, false, serialized, meta)
    : onOversized();
}

export function toolResult(
  {
    source,
    data,
    reason,
    note,
  }: { source: JsonObject; data?: JsonObject; reason?: string; note?: string },
  meta?: JsonObject,
) {
  return data
    ? boundedOutput(
        { source, data, ...noted(note) },
        () =>
          output(
            {
              status: "unknown",
              reason: "response_too_large",
              message: explain("response_too_large"),
              source,
            },
            true,
          ),
        meta,
      )
    : output({ status: "unknown", reason, message: explain(reason), source }, true);
}

type ReadApiBodyResult =
  | { ok: true; text: string }
  | { ok: false; reason: "response_too_large" | "invalid_response" };

async function readApiBody(body: ReadableStream<Uint8Array>): Promise<ReadApiBodyResult> {
  const reader = body.getReader();
  let streamingDecoder: TextDecoder | null = null;
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        if (!streamingDecoder) {
          return { ok: true, text };
        }
        try {
          return { ok: true, text: text + streamingDecoder.decode() };
        } catch (error) {
          if (error instanceof TypeError) return { ok: false, reason: "invalid_response" };
          throw error;
        }
      }
      bytes += value.byteLength;
      if (bytes > MAX_API_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "response_too_large" };
      }
      if (value.byteLength === 0) continue;
      try {
        // An ASCII trailing byte (< 0x80) cannot split a multi-byte UTF-8 sequence, so
        // stateless decoding avoids allocating a per-request TextDecoder on standard JSON chunks.
        if (!streamingDecoder && value[value.byteLength - 1]! < 0x80) {
          text += UTF8_FATAL_DECODER.decode(value);
        } else {
          if (!streamingDecoder) {
            streamingDecoder = new TextDecoder("utf-8", { fatal: true });
          }
          text += streamingDecoder.decode(value, { stream: true });
        }
      } catch (error) {
        if (error instanceof TypeError) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "invalid_response" };
        }
        throw error;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

interface McpEtagCacheEntry {
  etag: string;
  data: JsonObject;
}

export type McpApiResult =
  | { source: { url: string; retrievedAt: string }; data: JsonObject; reason?: undefined }
  | { source: { url: string; retrievedAt: string }; data?: undefined; reason: string };

interface McpInFlightEntry {
  promise: Promise<{ data?: JsonObject; reason?: string }>;
  controller: AbortController;
  activeCallers: number;
}

let mcpEtagCaches = new WeakMap<object, Map<string, McpEtagCacheEntry>>();
let mcpInFlightRequests = new WeakMap<object, Map<string, McpInFlightEntry>>();

export function clearMcpApiCache(): void {
  mcpEtagCaches = new WeakMap();
  mcpInFlightRequests = new WeakMap();
}

function getMcpScopedMap<T>(store: WeakMap<object, Map<string, T>>, scope: object): Map<string, T> {
  let map = store.get(scope);
  if (!map) {
    map = new Map();
    store.set(scope, map);
  }
  return map;
}

function setBoundedMcpEtagEntry(
  cache: Map<string, McpEtagCacheEntry>,
  key: string,
  entry: McpEtagCacheEntry,
): void {
  cache.delete(key);
  while (cache.size >= MAX_MCP_ETAG_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

const NO_STORE_LOWER = "no-store";

function hasNoStoreCacheControl(header: string | null): boolean {
  if (!header) return false;
  const len = header.length;
  let pos = 0;
  while (pos < len) {
    let comma = header.indexOf(",", pos);
    if (comma === -1) comma = len;
    let start = pos;
    let end = comma;
    while (start < end && header.charCodeAt(start) <= 32) start += 1;
    while (end > start && header.charCodeAt(end - 1) <= 32) end -= 1;
    if (end - start === 8) {
      let matched = true;
      for (let i = 0; i < 8; i += 1) {
        let code = header.charCodeAt(start + i);
        if (code >= 65 && code <= 90) code += 32;
        if (code !== NO_STORE_LOWER.charCodeAt(i)) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
    pos = comma + 1;
  }
  return false;
}

function parseNonEmptyCsvHeader(value: string | null): string[] | undefined {
  if (!value) return undefined;
  const parts = value.split(",");
  const result: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.length > 0) result.push(part);
  }
  return result.length > 0 ? result : undefined;
}

export type McpApiGet = (
  path: string,
  query?: Record<string, string>,
  collection?: boolean,
  signal?: AbortSignal,
) => Promise<McpApiResult>;

export function createMcpApiGet(base: URL, fetchFn: typeof fetch): McpApiGet {
  const etagCache = getMcpScopedMap(mcpEtagCaches, fetchFn);
  const inFlightMap = getMcpScopedMap(mcpInFlightRequests, fetchFn);

  async function executeUpstreamGet(
    url: URL,
    cacheKey: string,
    collection: boolean,
    upstreamSignal: AbortSignal,
  ): Promise<{ data?: JsonObject; reason?: string }> {
    const cached = etagCache.get(cacheKey);
    const headers: Record<string, string> = cached
      ? { accept: "application/json", "if-none-match": cached.etag }
      : { accept: "application/json" };

    try {
      const timeoutSignal = AbortSignal.timeout(7_000);
      const requestSignal = AbortSignal.any([upstreamSignal, timeoutSignal]);
      const res = await fetchFn(url, {
        signal: requestSignal,
        redirect: "manual",
        headers,
      });

      if (res.status === 304) {
        await res.body?.cancel().catch(() => {});
        if (!cached) {
          return { reason: "upstream_unavailable" };
        }
        const refreshedEtag = res.headers.get("etag")?.trim() || cached.etag;
        const headerUnavailable = res.headers.get("x-cirque-unavailable-slugs");
        let data = cached.data;
        if (headerUnavailable !== null) {
          const unavailableSlugs = parseNonEmptyCsvHeader(headerUnavailable);
          const { unavailableSlugs: _prev, ...rest } = cached.data;
          data = unavailableSlugs ? { ...rest, unavailableSlugs } : rest;
        }
        if (hasNoStoreCacheControl(res.headers.get("cache-control"))) {
          etagCache.delete(cacheKey);
        } else {
          setBoundedMcpEtagEntry(etagCache, cacheKey, { etag: refreshedEtag, data });
        }
        return { data };
      }

      if (!res.ok) {
        if (res.status === 503 && res.body && res.headers.get("content-type")?.includes("json")) {
          const body = await readApiBody(res.body);
          const reason = body.ok ? readUnavailableReason(body.text) : undefined;
          if (reason) return { reason };
        } else {
          await res.body?.cancel().catch(() => {});
        }
        const reason =
          res.status === 404
            ? "not_found"
            : res.status === 429
              ? "rate_limited"
              : "upstream_unavailable";
        return { reason };
      }
      const contentLength = res.headers.get("content-length");
      if (contentLength !== null) {
        const parsedLength = Number(contentLength);
        if (Number.isFinite(parsedLength) && parsedLength > MAX_API_BYTES) {
          await res.body?.cancel().catch(() => {});
          return { reason: "response_too_large" };
        }
      }
      if (!res.body) return { reason: "invalid_response" };
      const bodyResult = await readApiBody(res.body);
      if (!bodyResult.ok) return { reason: bodyResult.reason };
      let payload: unknown;
      try {
        payload = JSON.parse(bodyResult.text);
      } catch {
        return { reason: "invalid_response" };
      }
      const normalized =
        collection && Array.isArray(payload) ? { results: payload } : collection ? null : payload;
      if (!isPlainObject(normalized)) return { reason: "invalid_response" };
      const unavailableSlugs = parseNonEmptyCsvHeader(
        res.headers.get("x-cirque-unavailable-slugs"),
      );
      const data: JsonObject = unavailableSlugs
        ? { ...normalized, unavailableSlugs }
        : normalized;
      const etag = res.headers.get("etag")?.trim();
      const noStore = hasNoStoreCacheControl(res.headers.get("cache-control"));
      if (etag && !noStore) {
        setBoundedMcpEtagEntry(etagCache, cacheKey, { etag, data });
      } else if (noStore) {
        etagCache.delete(cacheKey);
      }
      return { data };
    } catch {
      return { reason: "upstream_unavailable" };
    }
  }

  return async function get(
    path: string,
    query?: Record<string, string>,
    collection = false,
    signal?: AbortSignal,
  ): Promise<McpApiResult> {
    const url = new URL(path, base);
    if (query) {
      for (const key in query) {
        if (Object.hasOwn(query, key)) {
          url.searchParams.set(key, query[key]!);
        }
      }
    }
    const source = { url: url.href, retrievedAt: new Date().toISOString() };
    if (signal?.aborted) {
      return { source, reason: "upstream_unavailable" };
    }

    const cacheKey = `${collection ? "col:" : "obj:"}${url.href}`;
    let flight = inFlightMap.get(cacheKey);
    if (!flight) {
      const controller = new AbortController();
      const promise = executeUpstreamGet(url, cacheKey, collection, controller.signal).finally(
        () => {
          if (inFlightMap.get(cacheKey)?.promise === promise) {
            inFlightMap.delete(cacheKey);
          }
        },
      );
      flight = { promise, controller, activeCallers: 0 };
      inFlightMap.set(cacheKey, flight);
    }

    flight.activeCallers += 1;
    let settled = false;
    let onCallerAbort: (() => void) | undefined;

    try {
      const outcome = await (signal
        ? new Promise<{ data?: JsonObject; reason?: string }>((resolve) => {
            onCallerAbort = () => {
              if (settled) return;
              settled = true;
              flight!.activeCallers -= 1;
              if (flight!.activeCallers <= 0) {
                flight!.controller.abort(signal.reason);
              }
              resolve({ reason: "upstream_unavailable" });
            };
            signal.addEventListener("abort", onCallerAbort, { once: true });
            flight!.promise.then((res) => {
              if (settled) return;
              settled = true;
              flight!.activeCallers -= 1;
              resolve(res);
            });
          })
        : flight.promise.then((res) => {
            settled = true;
            flight!.activeCallers -= 1;
            return res;
          }));

      source.retrievedAt = new Date().toISOString();
      if (outcome.data) {
        return { source, data: outcome.data };
      }
      return { source, reason: outcome.reason ?? "upstream_unavailable" };
    } finally {
      if (signal && onCallerAbort) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    }
  };
}
