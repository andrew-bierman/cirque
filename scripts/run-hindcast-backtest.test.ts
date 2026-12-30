import { describe, expect, test } from "bun:test";
import type { CalibrationObservationRecord } from "../packages/weather-core/src/index";
import {
  buildSmokeDataset,
  computeStormContingencyMetrics,
  filterRecordsForOptions,
  formatContingencyMarkdown,
  loadRecordsFromJson,
  parseArgs,
} from "./run-hindcast-backtest";

function makeRecord(
  overrides: Partial<CalibrationObservationRecord> = {},
): CalibrationObservationRecord {
  return {
    resortSlug: "alta",
    horizonHours: 24,
    issuedAt: "2026-12-10T06:00:00.000Z",
    targetWindowStart: "2026-12-10T06:00:00.000Z",
    targetWindowEnd: "2026-12-11T06:00:00.000Z",
    observedSnowCm: 10,
    cirqueP10Cm: 6,
    cirqueP50Cm: 10,
    cirqueP90Cm: 15,
    withinP10P90: true,
    rawModelErrors: {},
    truthSource: "station",
    edgeModelVersion: "cirque-3.0-conus",
    ...overrides,
  };
}

describe("parseArgs", () => {
  test("parses default options", () => {
    expect(parseArgs([])).toEqual({
      format: "markdown",
      halfLifeDays: 14,
      stormThresholdCm: 2.5,
      minRecords: 0,
      includeModelAnalysis: false,
      smoke: false,
      help: false,
    });
  });

  test("parses all explicit flags", () => {
    expect(
      parseArgs([
        "--input",
        "ledger.json",
        "--output",
        "report.md",
        "--format",
        "json",
        "--resort",
        "snowbird",
        "--half-life",
        "21",
        "--storm-threshold",
        "5",
        "--min-records",
        "10",
        "--include-model-analysis",
        "--smoke",
      ]),
    ).toEqual({
      inputPath: "ledger.json",
      outputPath: "report.md",
      format: "json",
      resort: "snowbird",
      halfLifeDays: 21,
      stormThresholdCm: 5,
      minRecords: 10,
      includeModelAnalysis: true,
      smoke: true,
      help: false,
    });
  });

  test.each([
    [["--format", "csv"], "Unsupported --format"],
    [["--half-life", "0"], "Invalid --half-life"],
    [["--half-life", "-3"], "Invalid --half-life"],
    [["--storm-threshold", "0"], "Invalid --storm-threshold"],
    [["--min-records", "-1"], "Invalid --min-records"],
    [["--min-records", "2.5"], "Invalid --min-records"],
    [["--input"], "Missing value for --input"],
    [["--input", "--smoke"], "Missing value for --input"],
    [["--bogus"], "Unknown option"],
  ])("rejects invalid arguments %j", (argv, expectedMessage) => {
    expect(() => parseArgs(argv)).toThrow(expectedMessage);
  });
});

describe("loadRecordsFromJson", () => {
  test("returns CalibrationObservationRecord arrays directly", () => {
    const records = [makeRecord({ resortSlug: "jackson-hole" })];
    expect(loadRecordsFromJson(records)).toEqual(records);
  });

  test("joins /v1/accuracy/ledger entries and scores while skipping unmatched score IDs", () => {
    const payload = {
      entries: [
        {
          id: "run-1",
          resortSlug: "alta",
          issuedAt: "2026-12-12T06:00:00.000Z",
          targetWindowStart: "2026-12-12T06:00:00.000Z",
          targetWindowEnd: "2026-12-13T06:00:00.000Z",
          horizonHours: 24,
          cirqueP10Cm: 8,
          cirqueP50Cm: 12,
          cirqueP90Cm: 18,
          edgeModelVersion: "cirque-3.0-conus",
        },
      ],
      scores: [
        {
          ledgerId: "run-1",
          observedSnowCm: 14,
          withinP10P90: true,
          rawModelErrors: { noaa_hrrr: -1.5 },
        },
        {
          ledgerId: "orphan-run",
          observedSnowCm: 4,
          withinP10P90: false,
          rawModelErrors: {},
        },
      ],
    };

    const joined = loadRecordsFromJson(payload);
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({
      resortSlug: "alta",
      observedSnowCm: 14,
      cirqueP50Cm: 12,
      truthSource: "station",
      rawModelErrors: { noaa_hrrr: -1.5 },
    });
  });

  test("rejects malformed payloads", () => {
    expect(() => loadRecordsFromJson({ nope: true })).toThrow(
      "Input JSON must be a CalibrationObservationRecord[] or /v1/accuracy/ledger payload",
    );
    expect(() => loadRecordsFromJson({ entries: "bad", scores: [] })).toThrow(
      "Ledger payload requires array fields",
    );
  });
});

describe("filterRecordsForOptions", () => {
  test("filters by resort slug and truthSource", () => {
    const records = [
      makeRecord({ resortSlug: "alta", truthSource: "station" }),
      makeRecord({ resortSlug: "alta", truthSource: "model_analysis" }),
      makeRecord({ resortSlug: "vail", truthSource: "station" }),
    ];

    expect(
      filterRecordsForOptions(records, {
        resort: "alta",
        includeModelAnalysis: false,
      }),
    ).toHaveLength(1);

    expect(
      filterRecordsForOptions(records, {
        resort: "alta",
        includeModelAnalysis: true,
      }),
    ).toHaveLength(2);
  });
});

describe("computeStormContingencyMetrics", () => {
  test("computes hits, misses, false alarms, correct negatives, and storm interval coverage", () => {
    const records = [
      // Hit inside [p10, p90]
      makeRecord({ observedSnowCm: 12, cirqueP10Cm: 8, cirqueP50Cm: 11, cirqueP90Cm: 16 }),
      // Hit outside [p10, p90]
      makeRecord({ observedSnowCm: 25, cirqueP10Cm: 8, cirqueP50Cm: 12, cirqueP90Cm: 16 }),
      // Miss (observed storm, forecast below threshold)
      makeRecord({ observedSnowCm: 5, cirqueP10Cm: 0, cirqueP50Cm: 1.5, cirqueP90Cm: 4 }),
      // False alarm (observed dry, forecast storm)
      makeRecord({ observedSnowCm: 0.5, cirqueP10Cm: 1, cirqueP50Cm: 4, cirqueP90Cm: 7 }),
      // Correct negative (dry day, not counted in storm interval coverage)
      makeRecord({ observedSnowCm: 0, cirqueP10Cm: 0, cirqueP50Cm: 0.2, cirqueP90Cm: 1 }),
    ];

    const metrics = computeStormContingencyMetrics(records, 2.5);
    expect(metrics).toEqual({
      thresholdCm: 2.5,
      totalDays: 5,
      hits: 2,
      misses: 1,
      falseAlarms: 1,
      correctNegatives: 1,
      pod: 0.667,
      far: 0.333,
      csi: 0.5,
      biasRatio: 1,
      stormIntervalCoverage: 0.25,
    });

    const markdown = formatContingencyMarkdown(metrics);
    expect(markdown).toContain("## Storm-Day Contingency (>= 2.5 cm)");
    expect(markdown).toContain("66.7%");
    expect(markdown).toContain("33.3%");
    expect(markdown).toContain("50.0%");
  });

  test("handles empty and all-dry datasets without division-by-zero", () => {
    const empty = computeStormContingencyMetrics([]);
    expect(empty.pod).toBeNull();
    expect(empty.far).toBeNull();
    expect(empty.csi).toBeNull();
    expect(empty.biasRatio).toBeNull();
    expect(empty.stormIntervalCoverage).toBeNull();

    const dryOnly = computeStormContingencyMetrics([
      makeRecord({ observedSnowCm: 0, cirqueP10Cm: 0, cirqueP50Cm: 0, cirqueP90Cm: 0.5 }),
    ]);
    expect(dryOnly.correctNegatives).toBe(1);
    expect(dryOnly.pod).toBeNull();
    expect(dryOnly.csi).toBeNull();
    expect(formatContingencyMarkdown(dryOnly)).toContain("| Hit Rate (POD) | n/a |");
  });

  test("buildSmokeDataset produces 24 deterministic station records", () => {
    const smoke = buildSmokeDataset();
    expect(smoke).toHaveLength(24);
    expect(smoke.every((r) => r.truthSource === "station" && r.resortSlug === "alta")).toBe(true);
    const metrics = computeStormContingencyMetrics(smoke, 2.5);
    expect(metrics.totalDays).toBe(24);
    expect(metrics.hits).toBeGreaterThan(15);
  });
});
