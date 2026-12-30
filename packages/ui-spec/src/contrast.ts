export type WcagLevel = "AA" | "AAA";

export interface WcagContrastOptions {
  level?: WcagLevel;
  /** Large text (>= 18pt regular or >= 14pt bold) and graphical objects use the relaxed thresholds. */
  largeText?: boolean;
}

export interface ContrastAudit {
  ratio: number;
  aa: boolean;
  aaa: boolean;
}

const HEX_RE = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

function toLinearChannel(hexPair: string): number {
  const srgb = Number.parseInt(hexPair, 16) / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance for an opaque `#rrggbb` sRGB color. */
export function relativeLuminance(hex: string): number {
  const match = HEX_RE.exec(hex);
  if (!match) {
    throw new Error(`Expected #rrggbb hex color, received: ${hex}`);
  }
  const r = toLinearChannel(match[1]!);
  const g = toLinearChannel(match[2]!);
  const b = toLinearChannel(match[3]!);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two opaque `#rrggbb` sRGB colors (1–21). */
export function contrastRatio(foreground: string, background: string): number {
  const fg = relativeLuminance(foreground);
  const bg = relativeLuminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

export function wcagThreshold(level: WcagLevel = "AA", largeText = false): number {
  if (level === "AAA") {
    return largeText ? 4.5 : 7;
  }
  return largeText ? 3 : 4.5;
}

export function meetsWcagContrast(ratio: number, options: WcagContrastOptions = {}): boolean {
  return ratio >= wcagThreshold(options.level ?? "AA", options.largeText ?? false);
}

/** Evaluate a foreground/background pair against both WCAG AA and AAA normal-text thresholds. */
export function auditContrast(foreground: string, background: string): ContrastAudit {
  const ratio = contrastRatio(foreground, background);
  return {
    ratio,
    aa: meetsWcagContrast(ratio, { level: "AA" }),
    aaa: meetsWcagContrast(ratio, { level: "AAA" }),
  };
}
