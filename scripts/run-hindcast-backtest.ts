#!/usr/bin/env bun

import { readFileSync } from "node:fs";
import {
  type CalibrationObservationRecord,
  formatBacktestMarkdownReport,
  runWalkForwardCalibrationBacktest,
} from "../packages/weather-core/src/index";

interface CliOptions {
  inputPath?: string;
  format: "markdown" | "json";
  resort?: string;
  halfLifeDays: number;
  includeModelAnalysis: boolean;
  smoke: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    format: "markdown",
    halfLifeDays: 14,
    includeModelAnalysis: false,
    smoke: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--input" && argv[i + 1]) {
      opts.inputPath = argv[++i];
    } else if (arg === "--format" && argv[i + 1]) {
      const fmt = argv[++i];
      if (fmt === "json" || fmt === "markdown") opts.format = fmt;
      else throw new Error(`Unsupported --format "${fmt}" (expected markdown|json)`);
    } else if (arg === "--resort" && argv[i + 1]) {
      opts.resort = argv[++i];
    } else if (arg === "--half-life" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("Invalid --half-life (expected positive number of days)");
      }
      opts.halfLifeDays = parsed;
    } else if (arg === "--include-model-analysis") {
      opts.includeModelAnalysis = true;
    } else if (arg === "--smoke") {
      opts.smoke = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: bun scripts/run-hindcast-backtest.ts [--input <file.json> | --smoke]",
          "",
          "Options:",
          "  --input <path>             JSON array of CalibrationObservationRecord or /v1/accuracy/ledger response",
          "  --smoke                    Run deterministic harness smoke verification (not real training data)",
          "  --resort <slug>            Filter to one resort slug",
          "  --half-life <days>         Exponential recency half-life in days (default: 14)",
          "  --include-model-analysis   Include non-SNOTEL model_analysis rows in calibration",
          "  --format <markdown|json>   Output format (default: markdown)",
        ].join("\n"),
      );
      process.exit(0);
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
    rawModelErrors: Record<string, number>;
  }>;
}

function loadRecordsFromJson(raw: unknown): CalibrationObservationRecord[] {
  if (Array.isArray(raw)) {
    return raw as CalibrationObservationRecord[];
  }
  if (raw && typeof raw === "object" && "entries" in raw && "scores" in raw) {
    const payload = raw as LedgerResponseShape;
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
        truthSource: "station",
        edgeModelVersion: entry.edgeModelVersion,
      });
    }
    return joined;
  }
  throw new Error("Input JSON must be a CalibrationObservationRecord[] or /v1/accuracy/ledger payload");
}

/** Deterministic multi-regime smoke dataset for validating the backtest harness itself. */
function buildSmokeDataset(): CalibrationObservationRecord[] {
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

const opts = parseArgs(process.argv.slice(2));
if (!opts.inputPath && !opts.smoke) {
  console.error("Provide --input <file.json> or --smoke (see --help).");
  process.exit(1);
}

const records = opts.smoke
  ? buildSmokeDataset()
  : loadRecordsFromJson(JSON.parse(readFileSync(opts.inputPath!, "utf8")));

const result = runWalkForwardCalibrationBacktest(records, {
  resortSlug: opts.resort,
  halfLifeDays: opts.halfLifeDays,
  stationOnly: !opts.includeModelAnalysis,
});

if (opts.format === "json") {
  console.log(JSON.stringify(result, null, 2));
} else {
  if (opts.smoke) {
    console.log("> Note: Synthetic smoke harness check (not real SNOTEL verification data).\n");
  }
  console.log(formatBacktestMarkdownReport(result));
}
