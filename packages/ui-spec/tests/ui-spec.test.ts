import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core/testing";
import {
  type CirqueUiSpec,
  CirqueUiSpecSchema,
  buildForecastBriefingSpec,
  renderUiSpecToMarkdown,
} from "../src/index";

describe("@cirque/ui-spec", () => {
  it("builds a schema-valid json-render spec for a resort forecast without dangling children", () => {
    const alta = getResortBySlug("alta")!;
    const forecast = buildFallbackForecast(alta, {}, new Date("2026-12-14T00:00:00Z"));
    const spec = buildForecastBriefingSpec(alta, forecast);

    expect(CirqueUiSpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.root).toBe("root");
    expect(spec.elements[spec.root]).toBeDefined();

    for (const el of Object.values(spec.elements)) {
      for (const childId of el.children ?? []) {
        expect(spec.elements[childId]).toBeDefined();
      }
    }
  });

  it("renders a CirqueUiSpec into clean GFM Markdown with sections and tables", () => {
    const alta = getResortBySlug("alta")!;
    const forecast = buildFallbackForecast(alta, {}, new Date("2026-12-14T00:00:00Z"));
    const spec = buildForecastBriefingSpec(alta, forecast);

    const md = renderUiSpecToMarkdown(spec, `${alta.name} — Mountain Forecast`);
    expect(md).toContain(`# ${alta.name} — Mountain Forecast`);
    expect(md).toContain("## Elevation Bands");
    expect(md).toContain("| Band | Elevation (m) | 24h Snow |");
    expect(md).toContain("## Daily Mid-Mountain Outlook");
    expect(md).toContain("## NWP Model Breakdown (Mid-Mountain)");
  });

  it("builds a fallback spec when forecast is null pointing to the live API endpoint", () => {
    const alta = getResortBySlug("alta")!;
    const spec = buildForecastBriefingSpec(alta, null);

    expect(CirqueUiSpecSchema.safeParse(spec).success).toBe(true);
    const md = renderUiSpecToMarkdown(spec, `${alta.name} — Mountain Forecast`);
    expect(md).toContain("https://api.cirque.ski/v1/resorts/alta/forecast");
    expect(md).not.toContain("/forecast/alta.json");
  });

  it("renders Badge, Metric, Text code blocks with triple-backtick escaping, and escaped Table cells", () => {
    const spec: CirqueUiSpec = CirqueUiSpecSchema.parse({
      root: "root",
      elements: {
        root: {
          type: "Stack",
          props: { direction: "vertical", gap: "md" },
          children: [
            "sec",
            "badge",
            "empty-badge",
            "metric-plain",
            "metric-detail",
            "code-text",
            "table",
          ],
        },
        sec: {
          type: "Section",
          props: { title: "Telemetry", subtitle: "Live snapshot" },
        },
        badge: {
          type: "Badge",
          props: { label: "  Powder Day  ", tone: "accent" },
        },
        "empty-badge": {
          type: "Badge",
          props: { label: "   ", tone: "neutral" },
        },
        "metric-plain": {
          type: "Metric",
          props: { label: "24h Snow", value: "18 cm" },
        },
        "metric-detail": {
          type: "Metric",
          props: { label: "48h Snow", value: "34 cm", detail: "p10–p90: 26–44 cm" },
        },
        "code-text": {
          type: "Text",
          props: {
            variant: "code",
            text: "```json\n{\"snowCm\": 34}\n```",
          },
        },
        table: {
          type: "Table",
          props: {
            headers: ["Peak | Zone", "Notes"],
            rows: [
              ["Alta | Collins", "Heavy\nsnow"],
              ["Snowbird"],
            ],
          },
        },
      },
    });

    const md = renderUiSpecToMarkdown(spec, "Briefing");
    expect(md).toContain("## Telemetry\n\nLive snapshot");
    expect(md).toContain("**Powder Day**");
    expect(md).not.toContain("****");
    expect(md).toContain("- **24h Snow:** 18 cm");
    expect(md).toContain("- **48h Snow:** 34 cm — p10–p90: 26–44 cm");
    expect(md).toContain("````\n```json\n{\"snowCm\": 34}\n```\n````");
    expect(md).toContain("| Peak \\| Zone | Notes |");
    expect(md).toContain("| Alta \\| Collins | Heavy snow |");
    expect(md).toContain("| Snowbird |  |");
  });

  it("handles cyclic child graphs and missing child IDs safely without infinite loops", () => {
    const cyclicSpec: CirqueUiSpec = CirqueUiSpecSchema.parse({
      root: "a",
      elements: {
        a: {
          type: "Section",
          props: { title: "Node A" },
          children: ["b", "does-not-exist"],
        },
        b: {
          type: "Text",
          props: { text: "Node B", variant: "body" },
          children: ["a"],
        },
      },
    });

    const md = renderUiSpecToMarkdown(cyclicSpec);
    expect(md).toBe("## Node A\n\nNode B\n");
  });

  it("rejects invalid element props at schema validation time via discriminatedUnion", () => {
    const invalidCases = [
      {
        root: "root",
        elements: {
          root: { type: "Table", props: { headers: [], rows: [] } },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Metric", props: { label: "Snow" } },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Badge", props: { label: "Alert", tone: "purple" } },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Text", props: { text: 123 } },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "Section", props: {} },
        },
      },
      {
        root: "root",
        elements: {
          root: { type: "UnknownWidget", props: {} },
        },
      },
    ];

    for (const badSpec of invalidCases) {
      expect(CirqueUiSpecSchema.safeParse(badSpec).success).toBe(false);
    }
  });

  it("keeps multi-line metric / key-value / section text on a single Markdown line", () => {
    const spec: CirqueUiSpec = CirqueUiSpecSchema.parse({
      root: "root",
      elements: {
        root: { type: "Stack", props: { direction: "vertical", gap: "md" }, children: ["s", "m", "kv"] },
        s: { type: "Section", props: { title: "Line one\nLine two" } },
        m: { type: "Metric", props: { label: "Wind\n", value: "20\r\nkph", detail: "   " } },
        kv: { type: "KeyValueList", props: { items: [{ label: "A", value: "x\n- injected" }] } },
      },
    });
    const md = renderUiSpecToMarkdown(spec);
    expect(md).toContain("## Line one Line two");
    expect(md).toContain("- **Wind:** 20 kph\n");
    expect(md).not.toContain("kph —");
    expect(md).toContain("- **A:** x - injected");
    expect(md.split("\n").filter((l) => l.startsWith("- ")).length).toBe(2);
  });
});
