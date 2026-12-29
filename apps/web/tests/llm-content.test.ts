import { describe, expect, test } from "bun:test";
import {
  buildLlmPageDocument,
  buildLlmsFullTxt,
  buildLlmsTxtIndex,
  formatLlmResponse,
  isEligibleLlmRoute,
  negotiateAcceptFormat,
  normalizePagePath,
} from "../src/lib/llm-content";
import { renderMarkdownDocument } from "../src/lib/markdown-renderer";
import { getFixtureForecast } from "../src/lib/fixtures";

describe("markdown-renderer", () => {
  test("renders structured headings, kv lists, and GFM tables with escaped pipes", () => {
    const md = renderMarkdownDocument({
      path: "/test",
      canonicalUrl: "https://cirque.ski/test",
      title: "Test Document",
      description: "Test",
      summary: "Summary line.",
      blocks: [
        { type: "heading", level: 2, text: "Metrics" },
        { type: "kv", items: [{ label: "CRPS", value: "2.71 cm" }] },
        {
          type: "table",
          headers: ["Name", "Notes"],
          rows: [["Alta | Little Cottonwood", "Deep powder"]],
        },
        { type: "list", items: ["First", "Second"] },
      ],
      data: {},
    });

    expect(md).toContain("# Test Document");
    expect(md).toContain("## Metrics");
    expect(md).toContain("- **CRPS:** 2.71 cm");
    expect(md).toContain("| Alta \\| Little Cottonwood | Deep powder |");
    expect(md).toContain("- First");
  });

  test("expands code fences past nested backticks and handles ragged rows and empty blocks", () => {
    const md = renderMarkdownDocument({
      path: "/edge",
      canonicalUrl: "https://cirque.ski/edge",
      title: "Edge Cases",
      description: "Edge",
      blocks: [
        { type: "heading", level: 3, text: "  Nested Code  " },
        {
          type: "code",
          language: "md",
          content: "Before\n```ts\nconst x = 1;\n```\nAfter",
        },
        { type: "list", items: [] },
        { type: "kv", items: [] },
        { type: "table", headers: [], rows: [["ignored"]] },
        {
          type: "table",
          headers: ["Col A", "Col B"],
          rows: [["Line 1\nLine 2"]],
        },
        { type: "raw", markdown: "  > Quoted note  " },
      ],
      data: {},
    });

    expect(md).toContain("### Nested Code");
    expect(md).toContain(
      "````md\nBefore\n```ts\nconst x = 1;\n```\nAfter\n````",
    );
    expect(md).toContain("| Line 1 Line 2 |  |");
    expect(md).toContain("> Quoted note");
  });
});

describe("llm-content negotiation and markdown/json generation", () => {
  test("normalizes .md and .json suffixes and index routes", () => {
    expect(normalizePagePath("/index.md")).toEqual({
      pagePath: "/",
      explicitFormat: "md",
    });
    expect(normalizePagePath("/research.json")).toEqual({
      pagePath: "/research",
      explicitFormat: "json",
    });
    expect(normalizePagePath("/forecast/alta.md")).toEqual({
      pagePath: "/forecast/alta",
      explicitFormat: "md",
    });
    expect(normalizePagePath("/about/")).toEqual({
      pagePath: "/about",
      explicitFormat: null,
    });
  });

  test("negotiates Accept header preference without overriding HTML browsers", () => {
    expect(negotiateAcceptFormat("text/markdown")).toBe("md");
    expect(negotiateAcceptFormat("application/json")).toBe("json");
    expect(
      negotiateAcceptFormat("text/html,application/xhtml+xml,application/json"),
    ).toBeNull();
  });

  test("checks eligible routes and excludes static assets", () => {
    expect(isEligibleLlmRoute("/research.md")).toBe(true);
    expect(isEligibleLlmRoute("/forecast/alta.json")).toBe(true);
    expect(isEligibleLlmRoute("/forecast/not-a-resort.md")).toBe(false);
    expect(isEligibleLlmRoute("/assets/app.js")).toBe(false);
  });

  test("builds /research, /, /accuracy, and /map markdown & json from shared registry", async () => {
    const doc = await buildLlmPageDocument("/research");
    expect(doc).not.toBeNull();
    expect(doc?.markdown).toContain("Cirque-3.0");
    expect(doc?.markdown).toContain("Diebold");

    const mdRes = formatLlmResponse(doc!, "md");
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");

    const jsonRes = formatLlmResponse(doc!, "json");
    expect(jsonRes.headers.get("Content-Type")).toContain("application/json");

    const homeDoc = await buildLlmPageDocument("/");
    expect(homeDoc?.markdown).toContain("792 mountain sensors");
    expect(homeDoc?.markdown).toContain("197,350 storms");
    expect(homeDoc?.markdown).toContain("Cirque-3.0-Edge-CONUS");
    expect(homeDoc?.markdown).toContain("Cirque-3.0-Edge-Global");
    expect(homeDoc?.markdown).not.toContain("Cirque-2");
    expect(homeDoc?.markdown).not.toContain("Cirque-1");
    expect(homeDoc?.markdown).not.toContain("80% of the time");
    expect(homeDoc?.markdown).not.toContain("8 in 10 storms on target");
    expect(homeDoc?.markdown).not.toContain("2× closer");

    const mapDoc = await buildLlmPageDocument("/map");
    expect(mapDoc?.markdown).toContain(
      "| Slug | Resort | Region | Country | Summit (m) |",
    );

    const indexTxt = buildLlmsTxtIndex();
    expect(indexTxt).toContain("/research.md");
    expect(indexTxt).toContain("Cirque-3.0");
    expect(indexTxt).not.toContain("Cirque-2");
    expect(indexTxt).not.toContain("Cirque-1");
    expect(buildLlmsFullTxt()).toContain("Cirque-3.0");
  });

  test("renders readable Markdown tables for /forecast/:slug when live payload is returned", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(getFixtureForecast("alta")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    try {
      const doc = await buildLlmPageDocument(
        "/forecast/alta",
        "https://api.cirque.ski",
      );
      expect(doc).not.toBeNull();
      expect(doc?.markdown).toContain("## Elevation Bands");
      expect(doc?.markdown).toContain("| Band | Elevation (m) | 24h Snow |");
      expect(doc?.markdown).not.toContain("```json");
      expect(doc?.json.forecast).toBeDefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
