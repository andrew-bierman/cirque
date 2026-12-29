#!/usr/bin/env bun

import { readFileSync, writeFileSync } from "node:fs";
import {
  type CalibrationObservationRecord,
  formatBacktestMarkdownReport,
  runWalkForwardCalibrationBacktest,
} from "../packages/weather-core/src/index";

export interface CliOptions {
  inputPath?: string;
  outputPath?: string;
  format: "markdown" | "json";
  resort?: string;
  halfLifeDays: number;
  stormThresholdCm: number;
  minRecords: number;
  includeModelAnalysis: boolean;
  smoke: boolean;
  help: boolean;
}

export interface StormContingencyMetrics {
  thresholdCm: number;
  totalDays: number;
  hits: number;
  misses: number;
  falseAlarms: number;
  correctNegatives: number;
  /** Probability of Detection: hits / (hits + misses), null if no observed storm days. */
  pod: number | null;
  /** False Alarm Ratio: falseAlarms / (hits + falseAlarms), null if no forecast storm days. */
  far: number | null;
  /** Critical Success Index (Threat Score): hits / (hits + misses + falseAlarms), null if no storm events. */
  csi: number | null;
  /** Frequency bias: (hits + falseAlarms) / (hits + misses), null if no observed storm days. */
  biasRatio: number | null;
  /** Fraction of storm days (observed >= threshold OR forecast >= threshold) inside [p10, p90]. */
  stormIntervalCoverage: number | null;
}

export const USAGE_TEXT = [
  "Usage: bun scripts/run-hindcast-backtest.ts [--input <file.json> | --smoke]",
  "",
  "Options:",
  "  --input <path>             JSON array of CalibrationObservationRecord or /v1/accuracy/ledger response",
  "  --output <path>            Write report to a file in addition to stdout",
  "  --smoke                    Run deterministic harness smoke verification (not real training data)",
  "  --resort <slug>            Filter to one resort slug",
  "  --half-life <days>         Exponential recency half-life in days (default: 14)",
  "  --storm-threshold <cm>     Storm-day snowfall threshold in cm for contingency metrics (default: 2.5)",
  "  --min-records <n>          Fail with exit code 2 if fewer than n records remain after filtering (default: 0)",
  "  --include-model-analysis   Include non-SNOTEL model_analysis rows in calibration",
  "  --format <markdown|json>   Output format (default: markdown)",
  "  -h, --help                 Show this help message",
].join("\n");

function requireFlagValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    format: "markdown",
    halfLifeDays: 14,
    stormThresholdCm: 2.5,
    minRecords: 0,
    includeModelAnalysis: false,
    smoke: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--input") {
      opts.inputPath = requireFlagValue(argv, i, "--input");
      i++;
    } else if (arg === "--output") {
      opts.outputPath = requireFlagValue(argv, i, "--output");
      i++;
    } else if (arg === "--format") {
      const fmt = requireFlagValue(argv, i, "--format");
      i++;
      if (fmt === "json" || fmt === "markdown") opts.format = fmt;
      else throw new Error(`Unsupported --format "${fmt}" (expected markdown|json)`);
    } else if (arg === "--resort") {
      opts.resort = requireFlagValue(argv, i, "--resort");
      i++;
    } else if (arg === "--half-life") {
      const parsed = Number(requireFlagValue(argv, i, "--half-life"));
      i++;
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("Invalid --half-life (expected positive number of days)");
      }
      opts.halfLifeDays = parsed;
    } else if (arg === "--storm-threshold") {
      const parsed = Number(requireFlagValue(argv, i, "--storm-threshold"));
      i++;
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("Invalid --storm-threshold (expected positive number in cm)");
      }
      opts.stormThresholdCm = parsed;
    } else if (arg === "--min-records") {
      const parsed = Number(requireFlagValue(argv, i, "--min-records"));
      i++;
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error("Invalid --min-records (expected non-negative integer)");
      }
      opts.minRecords = parsed;
    } else if (arg === "--include-model-analysis") {
      opts.includeModelAnalysis = true;
    } else if (arg === "--smoke") {
      opts.smoke = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown option "${arg}"`);
    }
  }
  return opts;
}

interface LedgerResponseShape {
  entries: Array<{
    id: string;
    resortSlug: string;
    issuedAt: string;
    targetWindowStart: string;
    targetWindowEnd: string;
    horizonHours: number;
    cirqueP10Cm: number;
    cirqueP50Cm: number;
    cirqueP90Cm: number;
    edgeModelVersion?: string;
  }>;
  scores: Array<{
    ledgerId: string;
    observedSnowCm: number;
    withinP10P90: boolean;
    truthSource?: "station" | "model_analysis";
    rawModelErrors?: Record<string, number>;
  }>;
}

export function loadRecordsFromJson(raw: unknown): CalibrationObservationRecord[] {
  if (Array.isArray(raw)) {
    return raw as CalibrationObservationRecord[];
  }
  if (raw && typeof raw === "object" && "entries" in raw && "scores" in raw) {
    const payload = raw as LedgerResponseShape;
    if (!Array.isArray(payload.entries) || !Array.isArray(payload.scores)) {
      throw new Error("Ledger payload requires array fields 'entries' and 'scores'");
    }
    const entryById = new Map(payload.entries.map((entry) => [entry.id, entry]));
    const joined: CalibrationObservationRecord[] = [];
    for (const score of payload.scores) {
      const entry = entryById.get(score.ledgerId);
      if (!entry) continue;
      joined.push({
        resortSlug: entry.resortSlug,
        horizonHours: entry.horizonHours,
        issuedAt: entry.issuedAt,
        targetWindowStart: entry.targetWindowStart,
        targetWindowEnd: entry.targetWindowEnd,
        observedSnowCm: score.observedSnowCm,
        cirqueP10Cm: entry.cirqueP10Cm,
        cirqueP50Cm: entry.cirqueP50Cm,
        cirqueP90Cm: entry.cirqueP90Cm,
        withinP10P90: score.withinP10P90,
        rawModelErrors: score.rawModelErrors ?? {},
        truthSource: score.truthSource ?? "station",
        edgeModelVersion: entry.edgeModelVersion,
      });
    }
    return joined;
  }
  throw new Error("Input JSON must be a CalibrationObservationRecord[] or /v1/accuracy/ledger payload");
}

function roundRatio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 1000;
}

/**
 * Computes binary storm-day contingency scores (POD, FAR, CSI, frequency bias)
 * and storm-day P10-P90 interval coverage on the filtered record set.
 */
export function computeStormContingencyMetrics(
  records: readonly CalibrationObservationRecord[],
  thresholdCm = 2.5,
): StormContingencyMetrics {
  let hits = 0;
  let misses = 0;
  let falseAlarms = 0;
  let correctNegatives = 0;
  let stormEventDays = 0;
  let stormDaysInInterval = 0;

  for (const record of records) {
    if (!Number.isFinite(record.observedSnowCm) || !Number.isFinite(record.cirqueP50Cm)) {
      continue;
    }
    const observedStorm = record.observedSnowCm >= thresholdCm;
    const forecastStorm = record.cirqueP50Cm >= thresholdCm;

    if (observedStorm && forecastStorm) hits++;
    else if (observedStorm && !forecastStorm) misses++;
    else if (!observedStorm && forecastStorm) falseAlarms++;
    else correctNegatives++;

    if (observedStorm || forecastStorm) {
      stormEventDays++;
      const inside =
        record.observedSnowCm >= record.cirqueP10Cm &&
        record.observedSnowCm <= record.cirqueP90Cm;
      if (inside) stormDaysInInterval++;
    }
  }

  return {
    thresholdCm,
    totalDays: hits + misses + falseAlarms + correctNegatives,
    hits,
    misses,
    falseAlarms,
    correctNegatives,
    pod: roundRatio(hits, hits + misses),
    far: roundRatio(falseAlarms, hits + falseAlarms),
    csi: roundRatio(hits, hits + misses + falseAlarms),
    biasRatio: roundRatio(hits + falseAlarms, hits + misses),
    stormIntervalCoverage: roundRatio(stormDaysInInterval, stormEventDays),
  };
}

export function formatContingencyMarkdown(metrics: StormContingencyMetrics): string {
  const pct = (value: number | null) =>
    value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
  const ratio = (value: number | null) =>
    value === null ? "n/a" : value.toFixed(2);

  return [
    `## Storm-Day Contingency (>= ${metrics.thresholdCm} cm)`,
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Checked days | ${metrics.totalDays} (H=${metrics.hits}, M=${metrics.misses}, FA=${metrics.falseAlarms}, CN=${metrics.correctNegatives}) |`,
    `| Hit Rate (POD) | ${pct(metrics.pod)} |`,
    `| False Alarm Ratio (FAR) | ${pct(metrics.far)} |`,
    `| Critical Success Index (CSI) | ${pct(metrics.csi)} |`,
    `| Frequency Bias | ${ratio(metrics.biasRatio)} |`,
    `| Storm-Day P10-P90 Coverage | ${pct(metrics.stormIntervalCoverage)} |`,
  ].join("\n");
}

/** Deterministic multi-regime smoke dataset for validating the backtest harness itself. */
export function buildSmokeDataset(): CalibrationObservationRecord[] {
  const startMs = Date.parse("2026-12-01T06:00:00.000Z");
  const observedPattern = [0, 6, 14, 28, 3, 0, 18, 34, 11, 0, 8, 22, 31, 5, 16, 26, 9, 0, 19, 36, 12, 7, 24, 15];
  const records: CalibrationObservationRecord[] = [];
  for (let day = 0; day < observedPattern.length; day++) {
    const obs = observedPattern[day]!;
    const issuedAt = new Date(startMs + day * 24 * 3600_000).toISOString();
    const targetWindowEnd = new Date(startMs + (day + 1) * 24 * 3600_000).toISOString();
    // Simulate a resort with systematic ~18% under-forecasting & overly tight intervals
    const p50 = obs > 0 ? Math.round(obs * 0.82 * 10) / 10 : 0.4;
    const p10 = Math.max(0, Math.round((p50 * 0.85) * 10) / 10);
    const p90 = Math.round((p50 * 1.15) * 10) / 10;
    records.push({
      resortSlug: "alta",
      horizonHours: 24,
      issuedAt,
      targetWindowStart: issuedAt,
      targetWindowEnd,
      observedSnowCm: obs,
      cirqueP10Cm: p10,
      cirqueP50Cm: p50,
      cirqueP90Cm: p90,
      withinP10P90: obs >= p10 && obs <= p90,
      rawModelErrors: {
        noaa_hrrr: Math.round((day % 2 === 0 ? 1 : -1) * obs * 0.06 * 10) / 10,
        noaa_nbm: Math.round((day % 2 === 0 ? 1 : -1) * obs * 0.14 * 10) / 10,
        ecmwf_ifs: Math.round((day % 2 === 0 ? 1 : -1) * obs * 0.28 * 10) / 10,
        noaa_gfs: Math.round((day % 2 === 0 ? 1 : -1) * obs * 0.52 * 10) / 10,
      },
      truthSource: "station",
      edgeModelVersion: "cirque-3.0-conus",
    });
  }
  return records;
}

export function filterRecordsForOptions(
  records: readonly CalibrationObservationRecord[],
  opts: Pick<CliOptions, "resort" | "includeModelAnalysis">,
): CalibrationObservationRecord[] {
  return records.filter((record) => {
    if (opts.resort && record.resortSlug !== opts.resort) return false;
    if (!opts.includeModelAnalysis && record.truthSource !== "station") return false;
    return true;
  });
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE_TEXT);
    process.exit(0);
  }
  if (!opts.inputPath && !opts.smoke) {
    console.error("Provide --input <file.json> or --smoke (see --help).");
    process.exit(1);
  }

  const allRecords = opts.smoke
    ? buildSmokeDataset()
    : loadRecordsFromJson(JSON.parse(readFileSync(opts.inputPath!, "utf8")));

  const filteredRecords = filterRecordsForOptions(allRecords, opts);
  if (filteredRecords.length < opts.minRecords) {
    console.error(
      `Expected at least ${opts.minRecords} records after filtering, found ${filteredRecords.length}.`,
    );
    process.exit(2);
  }

  const result = runWalkForwardCalibrationBacktest(allRecords, {
    resortSlug: opts.resort,
    halfLifeDays: opts.halfLifeDays,
    stationOnly: !opts.includeModelAnalysis,
  });
  const contingency = computeStormContingencyMetrics(filteredRecords, opts.stormThresholdCm);

  let rendered: string;
  if (opts.format === "json") {
    rendered = JSON.stringify({ ...result, stormContingency: contingency }, null, 2);
  } else {
    const sections: string[] = [];
    if (opts.smoke) {
      sections.push("> Note: Synthetic smoke harness check (not real SNOTEL verification data).");
    }
    sections.push(formatBacktestMarkdownReport(result));
    sections.push(formatContingencyMarkdown(contingency));
    rendered = sections.join("\n\n");
  }

  if (opts.outputPath) {
    writeFileSync(opts.outputPath, `${rendered}\n`, "utf8");
  }
  console.log(rendered);
}

if (import.meta.main) {
  main();
}
