import type { SnowQuality, SnowRange } from "@cirque/contracts";

export type UnitSystem = "imperial" | "metric";

const UNIT_STORAGE_KEY = "cirque.unit-system";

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

function formatSnowAmount(value: number, unit: UnitSystem, decimals?: number): string {
  if (decimals !== undefined) {
    return value.toFixed(decimals);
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
  if (options?.includeUnit === false) {
    return formatted;
  }
  return unit === "imperial" ? `${formatted}"` : `${formatted} cm`;
}

export function formatSnowInterval(range: SnowRange, unit: UnitSystem): string {
  const low = formatSnowAmount(convertSnowNumber(range.p10Cm, unit), unit);
  const high = formatSnowAmount(convertSnowNumber(range.p90Cm, unit), unit);
  return unit === "imperial" ? `${low}–${high}"` : `${low}–${high} cm`;
}

export function formatSnowRange(range: SnowRange, unit: UnitSystem): string {
  const p50 = formatSnow(range.p50Cm, unit);
  const interval = formatSnowInterval(range, unit);
  return `${p50} (${interval})`;
}

export function formatTemp(c: number, unit: UnitSystem): string {
  const value = unit === "imperial" ? Math.round(cToF(c)) : Math.round(c);
  return `${value}${tempUnitLabel(unit)}`;
}

export function formatWind(kph: number, unit: UnitSystem): string {
  const value = unit === "imperial" ? Math.round(kphToMph(kph)) : Math.round(kph);
  return `${value} ${windUnitLabel(unit)}`;
}

export function formatElevation(m: number, unit: UnitSystem, exactFt?: number): string {
  if (unit === "imperial") {
    const ft = exactFt !== undefined ? Math.round(exactFt) : Math.round(mToFt(m));
    return `${ft.toLocaleString("en-US")} ft`;
  }
  return `${Math.round(m).toLocaleString("en-US")} m`;
}

export function formatSwe(mm: number, unit: UnitSystem): string {
  if (unit === "imperial") {
    return `${mmToIn(mm).toFixed(1)} in`;
  }
  return `${Math.round(mm)} mm`;
}

export function formatSlr(slr: number): string {
  if (slr <= 0) {
    return "—";
  }
  return `${Math.round(slr)}:1`;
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
