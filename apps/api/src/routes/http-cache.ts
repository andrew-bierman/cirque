import { status } from "elysia";

export const EDGE_SW_CACHE_CONTROL =
  "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600";

const WEAK_PREFIX_RE = /^[Ww]\//;

function normalizeEtagToken(tag: string): string {
  return tag.trim().replace(WEAK_PREFIX_RE, "");
}

function mergeVaryHeader(existing: string | number | undefined, vary: string | string[]): string {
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
  const bytes = new TextEncoder().encode(serialized);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest.slice(0, 16)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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
  return trimmed
    .split(",")
    .map((part) => normalizeEtagToken(part))
    .filter(Boolean)
    .some((candidate) => candidate === "*" || candidate === target);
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
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  const etag = await computeEtag(serialized, { weak });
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
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
