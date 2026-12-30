import type { SnowQuality, SnowRange } from "@cirque/contracts";

export type UnitSystem = "imperial" | "metric";

const UNIT_STORAGE_KEY = "cirque.unit-system";
const ELEVATION_INTL_FORMAT = new Intl.NumberFormat("en-US");

export function cmToIn(cm: number): number {
  return cm / 2.54;
}

export function inToCm(inches: number): number {
  return inches * 2.54;
}

export function cToF(c: number): number {
  return (c * 9) / 5 + 32;
}

export function fToC(f: number): number {
  return ((f - 32) * 5) / 9;
}

export function kphToMph(kph: number): number {
  return kph * 0.621371;
}

export function mToFt(m: number): number {
  return m * 3.28084;
}

export function mmToIn(mm: number): number {
  return mm / 25.4;
}

export function snowUnitLabel(unit: UnitSystem): "in" | "cm" {
  return unit === "imperial" ? "in" : "cm";
}

export function tempUnitLabel(unit: UnitSystem): "°F" | "°C" {
  return unit === "imperial" ? "°F" : "°C";
}

export function windUnitLabel(unit: UnitSystem): "mph" | "kph" {
  return unit === "imperial" ? "mph" : "kph";
}

export function elevationUnitLabel(unit: UnitSystem): "ft" | "m" {
  return unit === "imperial" ? "ft" : "m";
}

export function convertSnowNumber(cm: number, unit: UnitSystem): number {
  return unit === "imperial" ? cmToIn(cm) : cm;
}

/** Placeholder rendered for missing or non-finite measurements. */
export const MISSING_VALUE_LABEL = "—";

/** `null` and `undefined` would otherwise coerce to 0 and render a plausible-looking reading. */
function isMissingNumber(value: number | null | undefined): boolean {
  return value == null || !Number.isFinite(value);
}

/** Strips the sign from a fixed-point string that rounds to zero ("-0.0" → "0.0"). */
function normalizeNegativeZero(fixed: string): string {
  return fixed.startsWith("-") && Number(fixed) === 0 ? fixed.slice(1) : fixed;
}

function formatSnowAmount(value: number, unit: UnitSystem, decimals?: number): string {
  if (!Number.isFinite(value)) {
    return MISSING_VALUE_LABEL;
  }
  if (decimals !== undefined) {
    return normalizeNegativeZero(value.toFixed(decimals));
  }
  if (value <= 0.04) {
    return "0";
  }
  if (unit === "imperial") {
    if (value < 1) {
      return value.toFixed(1);
    }
    if (value < 10) {
      return String(Number(value.toFixed(1)));
    }
    return String(Math.round(value));
  }
  if (value < 1) {
    return value.toFixed(1);
  }
  return String(Math.round(value));
}

export function formatSnow(
  cm: number,
  unit: UnitSystem,
  options?: { decimals?: number; includeUnit?: boolean },
): string {
  const converted = convertSnowNumber(cm, unit);
  const formatted = formatSnowAmount(converted, unit, options?.decimals);
  if (options?.includeUnit === false || formatted === MISSING_VALUE_LABEL) {
    return formatted;
  }
  return unit === "imperial" ? `${formatted}"` : `${formatted} cm`;
}

/**
 * Formats a snow amount that is already in display units (inches or cm) with the
 * same precision rules as `formatSnow`, without a unit suffix.
 */
export function formatSnowDisplayValue(value: number, unit: UnitSystem): string {
  return formatSnowAmount(value, unit);
}

export function formatSnowInterval(range: SnowRange, unit: UnitSystem): string {
  const low = formatSnowAmount(convertSnowNumber(range.p10Cm, unit), unit);
  const high = formatSnowAmount(convertSnowNumber(range.p90Cm, unit), unit);
  if (low === MISSING_VALUE_LABEL || high === MISSING_VALUE_LABEL) {
    return MISSING_VALUE_LABEL;
  }
  return unit === "imperial" ? `${low}–${high}"` : `${low}–${high} cm`;
}

export function formatSnowRange(range: SnowRange, unit: UnitSystem): string {
  const p50 = formatSnow(range.p50Cm, unit);
  const interval = formatSnowInterval(range, unit);
  return `${p50} (${interval})`;
}

export function formatTemp(c: number, unit: UnitSystem): string {
  // `null` would otherwise coerce to 0 °C and render a plausible-looking "32°F".
  if (isMissingNumber(c)) {
    return MISSING_VALUE_LABEL;
  }
  const value = unit === "imperial" ? Math.round(cToF(c)) : Math.round(c);
  return `${value}${tempUnitLabel(unit)}`;
}

export function formatWind(kph: number, unit: UnitSystem): string {
  if (isMissingNumber(kph)) {
    return MISSING_VALUE_LABEL;
  }
  const value = unit === "imperial" ? Math.round(kphToMph(kph)) : Math.round(kph);
  return `${value} ${windUnitLabel(unit)}`;
}

export function formatElevation(m: number, unit: UnitSystem, exactFt?: number): string {
  if (unit === "imperial") {
    const ft = isMissingNumber(exactFt) ? (isMissingNumber(m) ? null : mToFt(m)) : exactFt;
    return ft == null
      ? MISSING_VALUE_LABEL
      : `${ELEVATION_INTL_FORMAT.format(Math.round(ft) || 0)} ft`;
  }
  if (isMissingNumber(m)) {
    return MISSING_VALUE_LABEL;
  }
  return `${ELEVATION_INTL_FORMAT.format(Math.round(m) || 0)} m`;
}

export function formatSwe(mm: number, unit: UnitSystem): string {
  if (!Number.isFinite(mm)) {
    return MISSING_VALUE_LABEL;
  }
  if (unit === "imperial") {
    return `${normalizeNegativeZero(mmToIn(mm).toFixed(1))} in`;
  }
  return `${Math.round(mm)} mm`;
}

export function formatSlr(slr: number): string {
  if (!Number.isFinite(slr) || slr <= 0) {
    return MISSING_VALUE_LABEL;
  }
  return `${Math.round(slr)}:1`;
}

/** Formats a verification error magnitude (MAE, RMSE) stored in centimetres. */
export function formatErrorCm(cm: number, unit: UnitSystem): string {
  if (!Number.isFinite(cm)) {
    return MISSING_VALUE_LABEL;
  }
  if (unit === "imperial") {
    return `${normalizeNegativeZero(cmToIn(cm).toFixed(2))}"`;
  }
  return `${normalizeNegativeZero(cm.toFixed(1))} cm`;
}

/**
 * Formats a signed verification bias stored in centimetres. The sign is derived
 * from the rounded value, so a bias that rounds to zero renders unsigned.
 */
export function formatBiasCm(cm: number, unit: UnitSystem): string {
  if (!Number.isFinite(cm)) {
    return MISSING_VALUE_LABEL;
  }
  const fixed = normalizeNegativeZero(
    unit === "imperial" ? cmToIn(cm).toFixed(2) : cm.toFixed(1),
  );
  const sign = Number(fixed) > 0 ? "+" : "";
  return `${sign}${fixed}${unit === "imperial" ? '"' : " cm"}`;
}

/** Formats a percentage with an explicit sign: "+12.5%", "-3.2%", "0.0%". */
export function formatSignedPercent(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) {
    return MISSING_VALUE_LABEL;
  }
  const fixed = normalizeNegativeZero(value.toFixed(decimals));
  const sign = Number(fixed) > 0 ? "+" : "";
  return `${sign}${fixed}%`;
}

export interface SnowQualityMeta {
  label: string;
  shortLabel: string;
  tone: "blower" | "powder" | "packed" | "heavy" | "wind" | "mixed" | "dry";
}

const SNOW_QUALITY_MAP: Record<SnowQuality, SnowQualityMeta> = {
  blower: { label: "Blower Powder", shortLabel: "Blower", tone: "blower" },
  dry_powder: { label: "Dry Powder", shortLabel: "Dry Powder", tone: "powder" },
  packed_powder: { label: "Packed Powder", shortLabel: "Packed", tone: "packed" },
  wet_heavy: { label: "Wet & Heavy", shortLabel: "Dense", tone: "heavy" },
  wind_affected: { label: "Wind Affected", shortLabel: "Wind-Scoured", tone: "wind" },
  mixed_rain_snow: { label: "Mixed Rain/Snow", shortLabel: "Mixed", tone: "mixed" },
  dry: { label: "Dry / Clear", shortLabel: "Dry", tone: "dry" },
};

export function getSnowQualityMeta(quality: SnowQuality): SnowQualityMeta {
  return SNOW_QUALITY_MAP[quality];
}

export function loadUnitSystem(storage?: Storage): UnitSystem {
  const target =
    storage ?? (typeof window !== "undefined" && window.localStorage ? window.localStorage : null);
  if (!target) {
    return "imperial";
  }
  try {
    const saved = target.getItem(UNIT_STORAGE_KEY);
    return saved === "metric" || saved === "imperial" ? saved : "imperial";
  } catch {
    return "imperial";
  }
}

export function saveUnitSystem(unit: UnitSystem, storage?: Storage): void {
  const target =
    storage ?? (typeof window !== "undefined" && window.localStorage ? window.localStorage : null);
  if (!target) {
    return;
  }
  try {
    target.setItem(UNIT_STORAGE_KEY, unit);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
