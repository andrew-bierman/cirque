import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { buildFallbackForecast } from "@cirque/weather-core";
import {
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
});
