import { status } from "elysia";

export const EDGE_SW_CACHE_CONTROL =
  "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600";

const TEXT_ENCODER = new TextEncoder();
const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);
const JSON_RESPONSE_HEADERS = { "content-type": "application/json; charset=utf-8" } as const;

interface PrecomputedConditionalPayload {
  serialized?: string;
  strongEtag?: Promise<string>;
  weakEtag?: Promise<string>;
}

const precomputedJsonCache = new WeakMap<object, PrecomputedConditionalPayload>();

/**
 * Marks an immutable cached response object so repeated `respondWithConditionalJson` calls
 * reuse its JSON serialization and SHA-256 ETag instead of re-stringifying and re-hashing
 * on every warm L1 hit.
 */
export function markImmutableJsonPayload(payload: object, serialized?: string): void {
  const existing = precomputedJsonCache.get(payload);
  if (!existing) {
    precomputedJsonCache.set(payload, serialized !== undefined ? { serialized } : {});
  } else if (serialized !== undefined && existing.serialized === undefined) {
    existing.serialized = serialized;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += HEX_TABLE[bytes[i]!]!;
  }
  return out;
}

function normalizeEtagToken(tag: string): string {
  const trimmed = tag.trim();
  if (
    trimmed.length >= 2 &&
    (trimmed.charCodeAt(0) === 87 || trimmed.charCodeAt(0) === 119) &&
    trimmed.charCodeAt(1) === 47
  ) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function mergeVaryHeader(existing: string | number | undefined, vary: string | string[]): string {
  if (existing === undefined && typeof vary === "string" && !vary.includes(",")) {
    return vary.trim();
  }
  const incoming = Array.isArray(vary) ? vary : vary.split(",");
  const seen = new Set<string>();
  const merged: string[] = [];
  const push = (token: string) => {
    const trimmed = token.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(trimmed);
  };
  if (typeof existing === "string") {
    for (const part of existing.split(",")) push(part);
  }
  for (const part of incoming) push(part);
  return merged.join(", ");
}

/**
 * Computes a deterministic strong or weak ETag header value from a JSON-serializable payload.
 */
export async function computeEtag(
  payload: unknown,
  options?: { weak?: boolean },
): Promise<string> {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  const bytes = TEXT_ENCODER.encode(serialized);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = bytesToHex(new Uint8Array(digest, 0, 16));
  const tag = `"${hex}"`;
  return options?.weak ? `W/${tag}` : tag;
}

/**
 * Checks whether an HTTP `If-None-Match` header matches the given ETag using RFC 9110 weak comparison.
 */
export function matchesIfNoneMatch(
  ifNoneMatchHeader: string | null | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatchHeader) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;

  const target = normalizeEtagToken(etag);
  if (!target) return false;

  const firstComma = trimmed.indexOf(",");
  if (firstComma === -1) {
    return normalizeEtagToken(trimmed) === target;
  }

  let start = 0;
  while (start <= trimmed.length) {
    const comma = trimmed.indexOf(",", start);
    const end = comma === -1 ? trimmed.length : comma;
    const candidate = normalizeEtagToken(trimmed.slice(start, end));
    if (candidate && (candidate === "*" || candidate === target)) {
      return true;
    }
    if (comma === -1) break;
    start = comma + 1;
  }
  return false;
}

export interface ConditionalJsonOptions<T> {
  request: Request;
  set: { headers: Record<string, string | number> };
  payload: T;
  cacheControl?: string;
  weak?: boolean;
  vary?: string | string[];
}

/**
 * Sets `Cache-Control: no-store` and returns a structured Elysia error response so error envelopes
 * are never accidentally cached by intermediaries.
 */
export function errorResponse<T extends Record<string, unknown>>(
  set: { headers: Record<string, string | number> },
  statusCode: number,
  body: T,
) {
  set.headers["Cache-Control"] = "no-store";
  return status(statusCode, body);
}

/**
 * Applies `ETag`, `Cache-Control`, and optional `Vary` headers, serializes JSON once, and returns
 * `304 Not Modified` when `If-None-Match` matches.
 */
export async function respondWithConditionalJson<T>({
  request,
  set,
  payload,
  cacheControl = EDGE_SW_CACHE_CONTROL,
  weak = false,
  vary,
}: ConditionalJsonOptions<T>): Promise<Response> {
  let serialized: string;
  let etag: string;
  const cachedEntry =
    typeof payload === "object" && payload !== null ? precomputedJsonCache.get(payload) : undefined;

  if (cachedEntry) {
    if (cachedEntry.serialized === undefined) {
      cachedEntry.serialized = JSON.stringify(payload);
    }
    serialized = cachedEntry.serialized;
    if (weak) {
      if (!cachedEntry.weakEtag) {
        cachedEntry.weakEtag = computeEtag(serialized, { weak: true }).catch((error) => {
          cachedEntry.weakEtag = undefined;
          throw error;
        });
      }
      etag = await cachedEntry.weakEtag;
    } else {
      if (!cachedEntry.strongEtag) {
        cachedEntry.strongEtag = computeEtag(serialized, { weak: false }).catch((error) => {
          cachedEntry.strongEtag = undefined;
          throw error;
        });
      }
      etag = await cachedEntry.strongEtag;
    }
  } else {
    serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
    etag = await computeEtag(serialized, { weak });
  }

  set.headers["ETag"] = etag;
  set.headers["Cache-Control"] = cacheControl;
  if (vary !== undefined) {
    const mergedVary = mergeVaryHeader(set.headers["Vary"], vary);
    if (mergedVary) {
      set.headers["Vary"] = mergedVary;
    }
  }

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304 });
  }

  return new Response(serialized, {
    status: 200,
    headers: JSON_RESPONSE_HEADERS,
  });
}
