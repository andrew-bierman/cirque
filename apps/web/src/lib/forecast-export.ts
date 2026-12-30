import type { ChartText } from "@/lib/chart-text";
import { type StormSlabAdvisory } from "@/lib/resort-header-utils";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
  formatWind,
  getSnowQualityMeta,
} from "@/lib/units";
import type {
  BandForecast,
  ElevationBand,
  ForecastResponse,
} from "@cirque/contracts";

const CSV_NEEDS_QUOTE_RE = /[",\r\n]/;
const CSV_DOUBLE_QUOTE_RE = /"/g;
const FILENAME_NON_ALNUM_RE = /[^a-z0-9]+/g;
const FILENAME_EDGE_DASH_RE = /^-+|-+$/g;

function escapeCsvCell(value: string): string {
  if (CSV_NEEDS_QUOTE_RE.test(value)) {
    return `"${value.replace(CSV_DOUBLE_QUOTE_RE, '""')}"`;
  }
  return value;
}

function serializeCsvRow(cells: readonly (string | undefined)[]): string {
  let line = "";
  for (let i = 0; i < cells.length; i++) {
    if (i > 0) line += ",";
    line += escapeCsvCell(cells[i] ?? "");
  }
  return line;
}

/** Serializes a chart's tabular `ChartText` into RFC 4180 CSV text. */
export function serializeChartTextToCsv(text: ChartText): string {
  const lines: string[] = [];
  if (text.columns.length > 0) {
    lines.push(serializeCsvRow(text.columns));
  }
  for (let i = 0; i < text.rows.length; i++) {
    lines.push(serializeCsvRow(text.rows[i]!));
  }
  return lines.join("\n");
}

/** Builds a clean `.csv` filename for a chart title. */
export function buildChartCsvFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(FILENAME_NON_ALNUM_RE, "-")
    .replace(FILENAME_EDGE_DASH_RE, "");
  return `cirque-${slug || "chart-data"}.csv`;
}

/** Copies plain text to the clipboard with a legacy textarea fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below when Clipboard API is unavailable or blocked.
    }
  }
  if (typeof document !== "undefined") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

/** Triggers a browser CSV file download when running in a DOM environment. */
export function downloadCsvFile(filename: string, csv: string): boolean {
  if (
    !csv ||
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }
  try {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(objectUrl);
    return true;
  } catch {
    return false;
  }
}

export interface ResortBriefingParams {
  forecast: ForecastResponse;
  bandForecast: BandForecast;
  activeBandMeta: ElevationBand;
  snowLineM: number;
  powderTier: string;
  slabAdvisory: StormSlabAdvisory;
  unit: UnitSystem;
  url?: string;
}

/** Formats a concise plain-text storm briefing ready to paste into chat or notes. */
export function formatResortBriefingText({
  forecast,
  bandForecast,
  activeBandMeta,
  snowLineM,
  powderTier,
  slabAdvisory,
  unit,
  url,
}: ResortBriefingParams): string {
  const elevation = formatElevation(
    bandForecast.elevationM,
    unit,
    bandForecast.elevationFt,
  );
  const quality = getSnowQualityMeta(bandForecast.snowQuality).label;
  const lines = [
    `${forecast.resortName} (${activeBandMeta.label}, ${elevation}) — ${powderTier} (${bandForecast.powderScore.toFixed(1)}/10)`,
    `24h Snow: ${formatSnow(bandForecast.snow24h.p50Cm, unit)} (${formatSnowInterval(bandForecast.snow24h, unit)}) · 48h: ${formatSnow(bandForecast.snow48h.p50Cm, unit)} · 7d: ${formatSnow(bandForecast.snow7d.p50Cm, unit)}`,
    `Conditions: ${formatTemp(bandForecast.currentTempC, unit)}, Wind ${formatWind(bandForecast.currentWindKph, unit)}, ${quality}, SLR ${formatSlr(bandForecast.avgSlr24h)} · Snow line ${formatElevation(snowLineM, unit)}`,
    `Storm Intel: Peak ${forecast.briefing.bestWindow} · Wind hold: ${forecast.briefing.windHoldRisk} · Model agreement: ${forecast.briefing.modelAgreementPct}%`,
  ];

  if (slabAdvisory.active) {
    lines.push(
      `Advisory: Wind-Slab Advisory (${formatSnow(slabAdvisory.snow24hCm, unit)} / 24h + ${formatWind(slabAdvisory.maxWind24hKph, unit)} sustained)`,
    );
  }
  if (url) {
    lines.push(`Forecast: ${url}`);
  }
  return lines.join("\n");
}
