import { getEnvApiBaseUrl } from "./api";
import {
  buildLlmPageDocument,
  buildLlmsFullTxt,
  buildLlmsTxtIndex,
  formatLlmResponse,
  isEligibleLlmRoute,
  negotiateAcceptFormat,
  normalizePagePath,
} from "./llm-content";

export const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const HSTS_HEADER = "max-age=31536000; includeSubDomains";

/**
 * Attach baseline security headers without clobbering stricter downstream headers,
 * and strip response bodies cleanly for HTTP HEAD requests.
 */
export async function applySecurityHeaders(
  response: Response,
  request: Request,
): Promise<Response> {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }
  try {
    if (
      new URL(request.url).protocol === "https:" &&
      !headers.has("Strict-Transport-Security")
    ) {
      headers.set("Strict-Transport-Security", HSTS_HEADER);
    }
  } catch {
    // Ignore malformed request URLs; keep non-HSTS security headers.
  }

  if (request.method === "HEAD") {
    await response.body?.cancel();
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleWebRequest(
  request: Request,
  fallback: (req: Request) => Promise<Response>,
): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    const url = new URL(request.url);
    if (url.pathname === "/llms.txt") {
      const response = new Response(buildLlmsTxtIndex(), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
      return applySecurityHeaders(response, request);
    }
    if (url.pathname === "/llms-full.txt") {
      const response = new Response(buildLlmsFullTxt(), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
      return applySecurityHeaders(response, request);
    }
    if (isEligibleLlmRoute(url.pathname)) {
      const { pagePath, explicitFormat } = normalizePagePath(url.pathname);
      const targetFormat =
        explicitFormat ?? negotiateAcceptFormat(request.headers.get("Accept"));
      if (targetFormat) {
        // With no API configured, use this server's own /v1 proxy rather than production
        const doc = await buildLlmPageDocument(
          pagePath,
          getEnvApiBaseUrl() || url.origin,
        );
        if (doc) {
          return applySecurityHeaders(
            formatLlmResponse(doc, targetFormat),
            request,
          );
        }
      }
    }
  }

  const response = await fallback(request);
  return applySecurityHeaders(response, request);
}
