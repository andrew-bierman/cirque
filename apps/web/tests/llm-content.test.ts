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

describe("llm-content negotiation and markdown/json generation", () => {
  test("normalizes .md and .json suffixes and index routes", () => {
    expect(normalizePagePath("/index.md")).toEqual({ pagePath: "/", explicitFormat: "md" });
    expect(normalizePagePath("/research.json")).toEqual({
      pagePath: "/research",
      explicitFormat: "json",
    });
    expect(normalizePagePath("/forecast/alta.md")).toEqual({
      pagePath: "/forecast/alta",
      explicitFormat: "md",
    });
    expect(normalizePagePath("/about/")).toEqual({ pagePath: "/about", explicitFormat: null });
  });

  test("negotiates Accept header preference without overriding HTML browsers", () => {
    expect(negotiateAcceptFormat("text/markdown")).toBe("md");
    expect(negotiateAcceptFormat("application/json")).toBe("json");
    expect(negotiateAcceptFormat("text/html,application/xhtml+xml,application/json")).toBeNull();
  });

  test("checks eligible routes and excludes static assets", () => {
    expect(isEligibleLlmRoute("/research.md")).toBe(true);
    expect(isEligibleLlmRoute("/forecast/alta.json")).toBe(true);
    expect(isEligibleLlmRoute("/forecast/not-a-resort.md")).toBe(false);
    expect(isEligibleLlmRoute("/assets/app.js")).toBe(false);
  });

  test("builds /research markdown & json and llms.txt index", async () => {
    const doc = await buildLlmPageDocument("/research");
    expect(doc).not.toBeNull();
    expect(doc?.markdown).toContain("Cirque-1");
    expect(doc?.markdown).toContain("Diebold");

    const mdRes = formatLlmResponse(doc!, "md");
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");

    const jsonRes = formatLlmResponse(doc!, "json");
    expect(jsonRes.headers.get("Content-Type")).toContain("application/json");

    expect(buildLlmsTxtIndex()).toContain("/research.md");
    expect(buildLlmsFullTxt()).toContain("Cirque-2.0-Edge-CONUS");
    expect(buildLlmsFullTxt()).toContain("Cirque-2.1-Edge-Global");
  });
});
