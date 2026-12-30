import { describe, expect, test } from "bun:test";
import {
  applySecurityHeaders,
  handleWebRequest,
} from "../src/lib/server-handler";

describe("web server handler and security headers", () => {
  test("serves /llms.txt and /llms-full.txt on GET with security headers and HSTS on HTTPS", async () => {
    const fallback = async () => new Response("fallback", { status: 500 });

    const indexRes = await handleWebRequest(
      new Request("https://cirque.ski/llms.txt"),
      fallback,
    );
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("Content-Type")).toContain("text/plain");
    expect(indexRes.headers.get("Cache-Control")).toBe("public, max-age=3600");
    expect(indexRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(indexRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(indexRes.headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(indexRes.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(indexRes.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(await indexRes.text()).toContain("Cirque");

    const fullRes = await handleWebRequest(
      new Request("https://cirque.ski/llms-full.txt"),
      fallback,
    );
    expect(fullRes.status).toBe(200);
    expect(await fullRes.text()).toContain("Cirque-3.0");
  });

  test("strips response body on HEAD requests for LLM routes and SSR fallback", async () => {
    const fallback = async () =>
      new Response("<html><body>ok</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });

    const headLlms = await handleWebRequest(
      new Request("https://cirque.ski/llms.txt", { method: "HEAD" }),
      fallback,
    );
    expect(headLlms.status).toBe(200);
    expect(headLlms.headers.get("Content-Type")).toContain("text/plain");
    expect(headLlms.headers.get("X-Frame-Options")).toBe("DENY");
    expect(await headLlms.text()).toBe("");

    const headMarkdown = await handleWebRequest(
      new Request("https://cirque.ski/research.md", { method: "HEAD" }),
      fallback,
    );
    expect(headMarkdown.status).toBe(200);
    expect(headMarkdown.headers.get("Content-Type")).toContain("text/markdown");
    expect(await headMarkdown.text()).toBe("");

    const headPage = await handleWebRequest(
      new Request("http://127.0.0.1:3000/dashboard", { method: "HEAD" }),
      fallback,
    );
    expect(headPage.status).toBe(200);
    expect(headPage.headers.get("X-Frame-Options")).toBe("DENY");
    expect(headPage.headers.get("Strict-Transport-Security")).toBeNull();
    expect(await headPage.text()).toBe("");
  });

  test("negotiates markdown/json routes while routing browser HTML and POST requests to SSR fallback", async () => {
    let fallbackCalls = 0;
    const fallback = async () => {
      fallbackCalls += 1;
      return new Response("<html>ssr</html>", {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    };

    const mdRes = await handleWebRequest(
      new Request("https://cirque.ski/research", {
        headers: { Accept: "text/markdown" },
      }),
      fallback,
    );
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(fallbackCalls).toBe(0);

    const htmlRes = await handleWebRequest(
      new Request("https://cirque.ski/research", {
        headers: { Accept: "text/html,application/xhtml+xml,application/json" },
      }),
      fallback,
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
    expect(htmlRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await htmlRes.text()).toBe("<html>ssr</html>");
    expect(fallbackCalls).toBe(1);

    const postRes = await handleWebRequest(
      new Request("https://cirque.ski/llms.txt", { method: "POST" }),
      fallback,
    );
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(fallbackCalls).toBe(2);
  });

  test("preserves stricter downstream CSP headers without overwriting them", async () => {
    const custom = new Response("ok", {
      status: 200,
      headers: {
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
    });
    const wrapped = await applySecurityHeaders(
      custom,
      new Request("https://cirque.ski/"),
    );
    expect(wrapped.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(wrapped.headers.get("X-Frame-Options")).toBe("DENY");
  });

  test("memoizes static LLM docs and handles HEAD /llms-full.txt cleanly", async () => {
    const fallback = async () => new Response("fallback", { status: 500 });
    const headFull = await handleWebRequest(
      new Request("https://cirque.ski/llms-full.txt", { method: "HEAD" }),
      fallback,
    );
    expect(headFull.status).toBe(200);
    expect(headFull.headers.get("Content-Type")).toContain("text/plain");
    expect(headFull.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
    expect(await headFull.text()).toBe("");

    const firstResearch = await handleWebRequest(
      new Request("https://cirque.ski/research.md"),
      fallback,
    );
    const secondResearch = await handleWebRequest(
      new Request("https://cirque.ski/research.md"),
      fallback,
    );
    expect(firstResearch.status).toBe(200);
    expect(secondResearch.status).toBe(200);
    expect(await firstResearch.text()).toBe(await secondResearch.text());
  });
});
