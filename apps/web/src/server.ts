import handler from "@tanstack/react-start/server-entry";
import {
  buildLlmPageDocument,
  buildLlmsFullTxt,
  buildLlmsTxtIndex,
  formatLlmResponse,
  isEligibleLlmRoute,
  negotiateAcceptFormat,
  normalizePagePath,
} from "./lib/llm-content";

export default {
  async fetch(request: Request, ...rest: unknown[]): Promise<Response> {
    if (request.method === "GET" || request.method === "HEAD") {
      const url = new URL(request.url);
      if (url.pathname === "/llms.txt") {
        return new Response(buildLlmsTxtIndex(), {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
      if (url.pathname === "/llms-full.txt") {
        return new Response(buildLlmsFullTxt(), {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
      if (isEligibleLlmRoute(url.pathname)) {
        const { pagePath, explicitFormat } = normalizePagePath(url.pathname);
        const targetFormat = explicitFormat ?? negotiateAcceptFormat(request.headers.get("Accept"));
        if (targetFormat) {
          const doc = await buildLlmPageDocument(pagePath);
          if (doc) {
            return formatLlmResponse(doc, targetFormat);
          }
        }
      }
    }
    return (handler.fetch as (req: Request, ...args: unknown[]) => Promise<Response>)(
      request,
      ...rest,
    );
  },
};
