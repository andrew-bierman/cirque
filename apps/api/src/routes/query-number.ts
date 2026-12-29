const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Parses a numeric query value. `Number()` alone also reads "0x10", "0b11" and "0o7", so a typo
 * would turn into a plausible number; strings must be plain decimals. Returns NaN otherwise.
 */
export function parseDecimalNumber(raw: string | number): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : Number.NaN;
  const trimmed = raw.trim();
  if (!DECIMAL_NUMBER_RE.test(trimmed)) return Number.NaN;
  return Number(trimmed);
}
