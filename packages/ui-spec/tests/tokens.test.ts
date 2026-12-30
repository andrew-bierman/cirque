import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AlertSeveritySchema } from "@cirque/contracts";
import {
  CIRQUE_TOKENS,
  CirqueTokenSetSchema,
  ColorHexSchema,
  StormSeverityKeySchema,
  StormSeverityTokensSchema,
  SURFACE_MAPPINGS,
  SurfaceMappingSchema,
  SurfacePlatformSchema,
  SurfaceRoleSchema,
  ThemeModeSchema,
  auditContrast,
  auditTokenPalette,
  contrastRatio,
  meetsWcagContrast,
  relativeLuminance,
  wcagThreshold,
} from "../src/index";

function readRepoFile(path: string): string {
  return readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
}

function readSourceTree(path: string, extensions: string[]): string {
  const root = new URL(`../../../${path}`, import.meta.url);
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext)))
    .map((entry) => readFileSync(join(entry.parentPath ?? root.pathname, entry.name), "utf8"))
    .join("\n");
}

describe("WCAG contrast auditor", () => {
  it("computes relative luminance and contrast ratio from sRGB channels", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
    expect(relativeLuminance("#777777")).toBeCloseTo(0.1844749945, 8);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 10);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 10);
    expect(contrastRatio("#123456", "#123456")).toBe(1);
  });

  it("rejects malformed hex colors instead of silently producing NaN", () => {
    expect(() => relativeLuminance("#fff")).toThrow("Expected #rrggbb");
    expect(() => contrastRatio("red", "#ffffff")).toThrow("Expected #rrggbb");
  });

  it("applies AA/AAA normal and large-text thresholds", () => {
    expect([wcagThreshold("AA"), wcagThreshold("AAA"), wcagThreshold("AA", true), wcagThreshold("AAA", true)]).toEqual([4.5, 7, 3, 4.5]);
    expect(meetsWcagContrast(4.5)).toBe(true);
    expect(meetsWcagContrast(4.49)).toBe(false);
    expect(meetsWcagContrast(3, { largeText: true })).toBe(true);
    expect(meetsWcagContrast(6.99, { level: "AAA" })).toBe(false);
    expect(auditContrast("#ffffff", "#000000")).toEqual({ ratio: 21, aa: true, aaa: true });
    expect(auditContrast("#767676", "#ffffff").aa).toBe(true);
    expect(auditContrast("#cccccc", "#ffffff").aaa).toBe(false);
  });
});

describe("semantic snow and severity tokens", () => {
  it("reuses the canonical contracts alert severity vocabulary for storm tokens", () => {
    expect(StormSeverityKeySchema.options).toEqual(AlertSeveritySchema.options);
    for (const mode of ThemeModeSchema.options) {
      expect(Object.keys(CIRQUE_TOKENS[mode].stormSeverity).sort()).toEqual(
        [...AlertSeveritySchema.options].sort(),
      );
    }
  });

  it("parses the full light/dark palette with every elevation band and severity key", () => {
    expect(CirqueTokenSetSchema.parse(CIRQUE_TOKENS)).toEqual(CIRQUE_TOKENS);
    for (const mode of ThemeModeSchema.options) {
      expect(Object.keys(CIRQUE_TOKENS[mode].elevationBands)).toEqual(["base", "mid", "summit"]);
      const { base, mid, summit } = CIRQUE_TOKENS[mode].elevationBands;
      expect(new Set([base, mid, summit].map((token) => token.background)).size).toBe(3);
    }
  });

  it("rejects invalid palette values, missing elevation bands, and non-canonical severity keys", () => {
    expect(ColorHexSchema.safeParse("#abcdef").success).toBe(true);
    expect(ColorHexSchema.safeParse("#abc").success).toBe(false);
    expect(ColorHexSchema.safeParse("rgb(0,0,0)").success).toBe(false);
    const { base: _base, ...missingBase } = CIRQUE_TOKENS.light.elevationBands;
    const light = { ...CIRQUE_TOKENS.light, elevationBands: missingBase };
    expect(CirqueTokenSetSchema.safeParse({ ...CIRQUE_TOKENS, light }).success).toBe(false);
    const { unknown: _unknown, ...missingUnknown } = CIRQUE_TOKENS.light.stormSeverity;
    expect(StormSeverityTokensSchema.safeParse(missingUnknown).success).toBe(false);
    expect(
      StormSeverityTokensSchema.safeParse({
        ...CIRQUE_TOKENS.light.stormSeverity,
        major: CIRQUE_TOKENS.light.stormSeverity.severe,
      }).success,
    ).toBe(false);
  });

  it("keeps every foreground and accent readable on its token background in both themes", () => {
    const entries = auditTokenPalette();
    expect(entries).toHaveLength(16);
    for (const entry of entries) {
      expect(entry.foreground.aa).toBe(true);
      expect(entry.accent.aa).toBe(true);
      expect(entry.foreground.ratio).toBeGreaterThanOrEqual(4.5);
      expect(entry.accent.ratio).toBeGreaterThanOrEqual(4.5);
    }
    expect(entries.filter((e) => e.mode === "light")).toHaveLength(8);
    expect(entries.filter((e) => e.scope === "elevationBands")).toHaveLength(6);
    expect(entries.filter((e) => e.scope === "stormSeverity").map((e) => e.token).sort()).toEqual(
      [...AlertSeveritySchema.options, ...AlertSeveritySchema.options].sort(),
    );
    expect(entries.some((e) => e.foreground.aaa)).toBe(true);
  });
});

describe("cross-platform surface mappings", () => {
  it("maps every semantic surface role for web, Apple Liquid Glass, and Android Material 3", () => {
    for (const platform of SurfacePlatformSchema.options) {
      const mapping = SurfaceMappingSchema.parse(SURFACE_MAPPINGS[platform]);
      expect(Object.keys(mapping)).toEqual(SurfaceRoleSchema.options);
      expect(Object.values(mapping).every((value) => value.length > 0)).toBe(true);
    }
  });

  it("maps web roles to classes and tokens that apps/web/src/index.css actually defines", () => {
    const webCss = readRepoFile("apps/web/src/index.css");
    for (const value of Object.values(SURFACE_MAPPINGS.web)) {
      if (value.startsWith("cirque-")) {
        expect(webCss).toMatch(new RegExp(`\\.${value}(?=[,\\s{])`));
      } else {
        const token = /^(?:bg|text|border)-(.+)$/.exec(value)?.[1];
        expect(token).toBeDefined();
        expect(webCss).toContain(`--color-${token}:`);
      }
    }
  });

  it("maps Apple roles to the real GlassSurface primitive and existing SwiftUI colors", () => {
    const glassSource = readRepoFile("apps/apple/Sources/CirqueUI/GlassSurface.swift");
    const appleSources = readSourceTree("apps/apple/Sources/CirqueUI", [".swift"]);
    expect(glassSource).toContain("func cirqueGlassSurface");
    expect(glassSource).toContain("struct CirqueGlassSurfaceModifier");
    expect(glassSource).toContain("glassEffect");
    expect(glassSource).toContain(".regularMaterial");
    expect(JSON.stringify(SURFACE_MAPPINGS.apple)).not.toContain("GlassSurface(material:");

    for (const value of Object.values(SURFACE_MAPPINGS.apple)) {
      if (value.includes(".cirqueGlassSurface(")) {
        expect(value).toContain(".cirqueGlassSurface(in:");
        expect(glassSource).toContain("interactive: Bool = false");
      } else {
        expect(appleSources).toContain(value);
      }
    }
    expect(SURFACE_MAPPINGS.apple.surfaceElevated).toContain("interactive: true");
  });

  it("maps Android roles to Material 3 colorScheme roles used or themed by the app", () => {
    const androidSources = readSourceTree("apps/android/app/src/main/java", [".kt"]);
    const androidTheme = readRepoFile(
      "apps/android/app/src/main/java/com/biermancollective/cirque/ui/theme/CirqueTheme.kt",
    );
    expect(SURFACE_MAPPINGS.android.inkSecondary).not.toBe(SURFACE_MAPPINGS.android.inkMuted);
    expect(SURFACE_MAPPINGS.android.inkMuted).toContain("onSurfaceVariant.copy(alpha =");

    for (const value of Object.values(SURFACE_MAPPINGS.android)) {
      const role = /^MaterialTheme\.colorScheme\.([A-Za-z0-9_]+)/.exec(value)?.[1];
      expect(role).toBeDefined();
      const usedInUi = androidSources.includes(`MaterialTheme.colorScheme.${role}`);
      const definedInTheme = new RegExp(`\\b${role}\\s*=`).test(androidTheme);
      expect(usedInUi || definedInTheme).toBe(true);
    }
  });
});
