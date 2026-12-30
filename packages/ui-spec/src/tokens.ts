import { AlertSeveritySchema, type AlertSeverity } from "@cirque/contracts";
import { z } from "zod";
import { type ContrastAudit, auditContrast } from "./contrast";

export const ColorHexSchema = z.string().regex(/^#[0-9a-f]{6}$/i, "Expected an opaque #rrggbb color");
export const ThemeModeSchema = z.enum(["light", "dark"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

/** Storm severity keys reuse the canonical cross-platform alert severity vocabulary. */
export const StormSeverityKeySchema = AlertSeveritySchema;
export type StormSeverityKey = AlertSeverity;

/** Elevated snow-tone surface with readable ink and accent pairs on top of it. */
export const SnowTokenSchema = z.object({
  background: ColorHexSchema,
  foreground: ColorHexSchema,
  accent: ColorHexSchema,
});
export type SnowToken = z.infer<typeof SnowTokenSchema>;

export const StormSeverityTokensSchema = z.object({
  extreme: SnowTokenSchema,
  severe: SnowTokenSchema,
  moderate: SnowTokenSchema,
  minor: SnowTokenSchema,
  unknown: SnowTokenSchema,
}).strict();
export type StormSeverityTokens = z.infer<typeof StormSeverityTokensSchema>;

export const ThemeTokensSchema = z.object({
  elevationBands: z.object({ base: SnowTokenSchema, mid: SnowTokenSchema, summit: SnowTokenSchema }),
  stormSeverity: StormSeverityTokensSchema,
});
export type ThemeTokens = z.infer<typeof ThemeTokensSchema>;

export const CirqueTokenSetSchema = z.object({ light: ThemeTokensSchema, dark: ThemeTokensSchema });
export type CirqueTokenSet = z.infer<typeof CirqueTokenSetSchema>;

/** Canonical reference palette for elevation bands and storm severity across Cirque surfaces. */
export const CIRQUE_TOKENS: CirqueTokenSet = CirqueTokenSetSchema.parse({
  light: {
    elevationBands: {
      base: { background: "#e0f2fe", foreground: "#075985", accent: "#0369a1" },
      mid: { background: "#ccfbf1", foreground: "#115e59", accent: "#0f766e" },
      summit: { background: "#e0e7ff", foreground: "#3730a3", accent: "#4338ca" },
    },
    stormSeverity: {
      unknown: { background: "#f1f5f9", foreground: "#334155", accent: "#475569" },
      minor: { background: "#fef3c7", foreground: "#78350f", accent: "#92400e" },
      moderate: { background: "#ffedd5", foreground: "#7c2d12", accent: "#9a3412" },
      severe: { background: "#fee2e2", foreground: "#7f1d1d", accent: "#991b1b" },
      extreme: { background: "#1e1b4b", foreground: "#fef2f2", accent: "#fca5a5" },
    },
  },
  dark: {
    elevationBands: {
      base: { background: "#0c4a6e", foreground: "#e0f2fe", accent: "#7dd3fc" },
      mid: { background: "#115e59", foreground: "#ccfbf1", accent: "#5eead4" },
      summit: { background: "#312e81", foreground: "#e0e7ff", accent: "#a5b4fc" },
    },
    stormSeverity: {
      unknown: { background: "#1e293b", foreground: "#e2e8f0", accent: "#cbd5e1" },
      minor: { background: "#78350f", foreground: "#fef3c7", accent: "#fcd34d" },
      moderate: { background: "#7c2d12", foreground: "#ffedd5", accent: "#fdba74" },
      severe: { background: "#7f1d1d", foreground: "#fee2e2", accent: "#fca5a5" },
      extreme: { background: "#fef2f2", foreground: "#7f1d1d", accent: "#991b1b" },
    },
  },
});

export const SurfaceRoleSchema = z.enum([
  "canvas", "surface", "surfaceElevated", "surfaceSubtle",
  "border", "ink", "inkSecondary", "inkMuted",
]);
export type SurfaceRole = z.infer<typeof SurfaceRoleSchema>;

export const SurfaceMappingSchema = z.object({
  canvas: z.string().min(1), surface: z.string().min(1),
  surfaceElevated: z.string().min(1), surfaceSubtle: z.string().min(1),
  border: z.string().min(1), ink: z.string().min(1),
  inkSecondary: z.string().min(1), inkMuted: z.string().min(1),
});
export type SurfaceMapping = z.infer<typeof SurfaceMappingSchema>;

export const SurfacePlatformSchema = z.enum(["web", "apple", "android"]);
export type SurfacePlatform = z.infer<typeof SurfacePlatformSchema>;

/** Platform primitives for each semantic surface role: Web Liquid Glass, Apple Liquid Glass, Android Material 3. */
export const SURFACE_MAPPINGS: Record<SurfacePlatform, SurfaceMapping> = {
  web: {
    canvas: "bg-canvas",
    surface: "cirque-liquid-card",
    surfaceElevated: "cirque-glass",
    surfaceSubtle: "bg-surface-subtle",
    border: "border-border",
    ink: "text-ink",
    inkSecondary: "text-ink-secondary",
    inkMuted: "text-ink-muted",
  },
  apple: {
    canvas: "Color(uiColor: .systemGroupedBackground)",
    surface: ".cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous))",
    surfaceElevated:
      ".cirqueGlassSurface(in: RoundedRectangle(cornerRadius: 10, style: .continuous), interactive: true)",
    surfaceSubtle: "Color(uiColor: .secondarySystemGroupedBackground)",
    border: "Color.primary.opacity(0.18)",
    ink: "Color.primary",
    inkSecondary: "Color.secondary",
    inkMuted: "Color.secondary.opacity(0.6)",
  },
  android: {
    canvas: "MaterialTheme.colorScheme.background",
    surface: "MaterialTheme.colorScheme.surface",
    surfaceElevated: "MaterialTheme.colorScheme.surfaceContainerHigh",
    surfaceSubtle: "MaterialTheme.colorScheme.surfaceContainerLow",
    border: "MaterialTheme.colorScheme.outlineVariant",
    ink: "MaterialTheme.colorScheme.onSurface",
    inkSecondary: "MaterialTheme.colorScheme.onSurfaceVariant",
    inkMuted: "MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)",
  },
};

export interface TokenContrastEntry {
  mode: ThemeMode;
  scope: "elevationBands" | "stormSeverity";
  token: string;
  foreground: ContrastAudit;
  accent: ContrastAudit;
}

/** Audit foreground and accent contrast against the token background for both themes. */
export function auditTokenPalette(tokens: CirqueTokenSet = CIRQUE_TOKENS): TokenContrastEntry[] {
  const entries: TokenContrastEntry[] = [];
  for (const mode of ThemeModeSchema.options) {
    const theme = tokens[mode];
    const scopes = [
      ["elevationBands", theme.elevationBands], ["stormSeverity", theme.stormSeverity],
    ] as const;
    for (const [scope, group] of scopes) {
      for (const [token, value] of Object.entries(group)) {
        entries.push({ mode, scope, token,
          foreground: auditContrast(value.foreground, value.background),
          accent: auditContrast(value.accent, value.background) });
      }
    }
  }
  return entries;
}
