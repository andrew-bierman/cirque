/**
 * Serving-contract tests for the Worker's edge reader: what it does with weights and inputs
 * that are schema-shaped but would still wreck a forecast.
 *
 * The headline case is taken from the live `cirque-3.2-global-residual` export, whose
 * `windward_alignment` and `slope_deg` columns were constant in training (`inputStd` at the
 * exporter's 1e-6 floor). Any serving value other than the training constant became a z-score
 * in the millions and the MLP returned the same quantiles for 2 mm and 60 mm of precip.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V30_MODEL_R2_KEY,
  type CirqueEdgeModelInput,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  loadCirqueEdgeModel,
  loadEdgeModelForCountry,
  loadEdgeModelsForCountry,
  parseCirqueEdgeModelWeights,
} from "../src/index";

const FEATURE_NAMES = [
  "nwp_p10_swe_mm",
  "nwp_p50_swe_mm",
  "nwp_p90_swe_mm",
  "nwp_model_spread_mm",
  "temp_c",
  "temp_700mb_c",
  "dgz_fraction",
  "ridge_wind_kph",
  "windward_alignment",
  "elevation_anomaly_m",
  "slope_deg",
  "aspect_sin",
  "aspect_cos",
  "lake_effect_signal",
];
const ALIGN = 8;
const SLOPE = 10;

/** Deterministic pseudo-random weights in [-0.5, 0.5): every column matters, like a real init. */
function matrix(rows: number, cols: number, salt: number): number[][] {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => {
      const x = Math.sin((r + 1) * 12.9898 + (c + 1) * 78.233 + salt) * 43758.5453;
      return Math.round((x - Math.floor(x) - 0.5) * 1e6) / 1e6;
    }),
  );
}

/**
 * 14 -> 8 -> 3 MLP standardised like the live global export: realistic means/stds, with the
 * alignment and slope columns constant in training (mean 0.9659 / 18, std at `degenerateStd`).
 */
function globalShapedMlp(degenerateStd = 1e-6): QuantileMlpWeights {
  const inputStd = [7.7, 9.87, 12.63, 2.47, 5.3, 5.32, 0.33, 17.5, 0, 407.76, 0, 0.57, 0.67, 0.023];
  inputStd[ALIGN] = degenerateStd;
  inputStd[SLOPE] = degenerateStd;
  const first = matrix(8, 14, 1);
  // Make precip (features 0-2) the dominant learned signal so storms scale the output.
  for (const [r, row] of first.entries()) {
    row[1] = 0.6 + 0.05 * r;
    row[2] = 0.4;
  }
  return {
    inputMean: [7.6, 9.75, 12.48, 2.44, -6.09, -10.51, 0.35, 25.7, 0.9659, 136.4, 18, -0.47, 0.08, 0],
    inputStd,
    conformalOffsetCm: 0,
    layers: [
      { weight: first, bias: matrix(1, 8, 2)[0]!, lnWeight: Array(8).fill(1), lnBias: Array(8).fill(0) },
      { weight: matrix(3, 8, 3).map((row) => row.map((v) => v * 4)), bias: [1.5, 2, 2.5] },
    ],
  };
}

function weightsWith(mlp: QuantileMlpWeights, version = "contract-test"): CirqueEdgeModelWeights {
  return { ...DEFAULT_CIRQUE_EDGE_MODEL, version, mlp };
}

/** Same MLP with the first-layer weights of `columns` zeroed: the "feature sits at its mean" oracle. */
function withColumnsIgnored(mlp: QuantileMlpWeights, columns: number[]): QuantileMlpWeights {
  const clone = structuredClone(mlp);
  for (const row of clone.layers[0]!.weight) {
    for (const c of columns) row[c] = 0;
  }
  return clone;
}

const STORM: CirqueEdgeModelInput = {
  precipMm: 18,
  precipSpreadMm: 3,
  tempC: -7,
  rhPct: 88,
  windKph: 24,
  windDirDeg: 290,
  aspectDeg: 200,
  slopeDeg: 31,
  elevationM: 2800,
  horizonHours: 24,
  snowFraction: 1,
};

function expectSaneOutput(out: ReturnType<typeof evaluateCirqueEdgeModel>): void {
  for (const value of Object.values(out)) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  expect(out.sweP10Mm).toBeLessThanOrEqual(out.sweP50Mm);
  expect(out.sweP50Mm).toBeLessThanOrEqual(out.sweP90Mm);
  expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
  expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);
}

interface BucketEntry {
  payload?: unknown;
  text?: string;
  size?: number;
}

function makeBucket(
  entries: Record<string, BucketEntry>,
  options?: { getThrows?: Error },
): { bucket: ObjectBucketLike; lookups: string[] } {
  const lookups: string[] = [];
  const bucket: ObjectBucketLike = {
    async get(key: string) {
      lookups.push(key);
      if (options?.getThrows) throw options.getThrows;
      const entry = entries[key];
      if (!entry) return null;
      return {
        size: entry.size ?? entry.text?.length,
        // `text` goes through the real JSON.parse, exactly as R2's `.json()` does.
        json: async () => (entry.text !== undefined ? JSON.parse(entry.text) : entry.payload),
      };
    },
  };
  return { bucket, lookups };
}

let warn: ReturnType<typeof spyOn<Console, "warn">>;
const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

describe("columns that were constant in training", () => {
  const precips = [2, 10, 30, 60];

  it("do not swamp the forecast: snowfall still responds to precipitation", () => {
    const weights = weightsWith(globalShapedMlp());
    const p50 = precips.map(
      (precipMm) =>
        evaluateCirqueEdgeModel({ ...STORM, precipMm, precipSpreadMm: 0.3 * precipMm }, weights)
          .snowP50Cm,
    );
    // Before the fix all four were identical: the two degenerate z-scores (~1e6) owned LayerNorm.
    expect(new Set(p50).size).toBe(precips.length);
    expect(Math.max(...p50) - Math.min(...p50)).toBeGreaterThan(0.1);
  });

  it("are served at their training mean, whatever terrain the resort reports", () => {
    const mlp = globalShapedMlp();
    const oracle = weightsWith(withColumnsIgnored(mlp, [ALIGN, SLOPE]));
    const terrains: Array<Partial<CirqueEdgeModelInput>> = [
      {},
      { slopeDeg: 12, aspectDeg: 20, windDirDeg: 200 },
      { slopeDeg: 18.00001 },
      { slopeDeg: undefined, aspectDeg: undefined, windDirDeg: undefined },
      { slopeDeg: 45, windDirDeg: 110 },
    ];
    for (const precipMm of precips) {
      for (const terrain of terrains) {
        const input = { ...STORM, precipMm, ...terrain };
        const got = evaluateCirqueEdgeModel(input, weightsWith(mlp));
        expectSaneOutput(got);
        expect(got).toEqual(evaluateCirqueEdgeModel(input, oracle));
      }
    }
  });

  it.each([0, 1e-6, 1e-3])("treats inputStd %p as constant-in-training", (std) => {
    const mlp = globalShapedMlp(std);
    const oracle = weightsWith(withColumnsIgnored(mlp, [ALIGN, SLOPE]));
    expect(evaluateCirqueEdgeModel(STORM, weightsWith(mlp))).toEqual(
      evaluateCirqueEdgeModel(STORM, oracle),
    );
  });

  it("leaves a narrow but genuinely trained column alone", () => {
    const mlp = globalShapedMlp(0.25);
    const oracle = weightsWith(withColumnsIgnored(mlp, [ALIGN, SLOPE]));
    expect(evaluateCirqueEdgeModel(STORM, weightsWith(mlp)).snowP50Cm).not.toBe(
      evaluateCirqueEdgeModel(STORM, oracle).snowP50Cm,
    );
  });

  it("keeps evaluateQuantileMlp a literal mirror of Python's evaluate_exported_mlp", () => {
    // The raw forward pass still applies the documented max(1e-6, std) floor; the pinning
    // above is part of the Worker's feature assembly, not of the exported network.
    const mlp = globalShapedMlp();
    const atMean = [...mlp.inputMean];
    const offMean = [...atMean];
    offMean[SLOPE] = 24;
    expect(evaluateQuantileMlp(offMean, mlp)).not.toEqual(evaluateQuantileMlp(atMean, mlp));
  });
});

describe("feature-name contract (sweFeatures)", () => {
  const base = () => ({ ...weightsWith(globalShapedMlp()), sweFeatures: [...FEATURE_NAMES] });

  it("accepts the canonical 14 names and keeps them out of the parsed weights", () => {
    const parsed = parseCirqueEdgeModelWeights(base());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.keys(parsed.weights)).not.toContain("sweFeatures");
      expect(parsed.weights.mlp?.layers).toHaveLength(2);
    }
    // Legacy and hand-built weights carry no feature list at all.
    expect(parseCirqueEdgeModelWeights(weightsWith(globalShapedMlp())).ok).toBe(true);
  });

  const swapped = [...FEATURE_NAMES];
  [swapped[0], swapped[2]] = [swapped[2]!, swapped[0]!];
  const cases: Array<[string, unknown, string]> = [
    ["reordered names", swapped, "sweFeatures.0"],
    ["a missing name", FEATURE_NAMES.slice(0, 13), "sweFeatures"],
    ["an extra name", [...FEATURE_NAMES, "hrrr_asnow_cm"], "sweFeatures"],
    [
      "a renamed column",
      FEATURE_NAMES.map((n) => (n === "aspect_sin" ? "aspect_deg" : n)),
      "sweFeatures.11",
    ],
    ["an empty list", [], "sweFeatures"],
    ["a non-array", "nwp_p10_swe_mm", "sweFeatures"],
    ["non-string entries", FEATURE_NAMES.map((_, i) => i), "sweFeatures"],
    ["null", null, "sweFeatures"],
  ];

  for (const [name, sweFeatures, reasonIncludes] of cases) {
    it(`rejects ${name}`, () => {
      const parsed = parseCirqueEdgeModelWeights({ ...base(), sweFeatures });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toContain(reasonIncludes);
    });
  }

  it("falls back past a reordered-feature upload and says which column moved", async () => {
    const { bucket } = makeBucket({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: { ...base(), sweFeatures: swapped } },
      [CIRQUE_GLOBAL_V30_MODEL_R2_KEY]: { payload: { ...base(), version: "cirque-3.0-global" } },
    });
    const loaded = await loadEdgeModelForCountry(bucket, "CH");
    expect(loaded.version).toBe("cirque-3.0-global");
    expect(warnings()[0]).toContain('"failure":"invalid"');
    expect(warnings()[0]).toContain("nwp_p90_swe_mm");
    expect(warnings()[0]).toContain("nwp_p10_swe_mm");
  });
});

describe("finite but absurd numbers", () => {
  const rejected: Array<[string, (w: Record<string, unknown>, mlp: QuantileMlpWeights) => void]> = [
    ["sweBiasSlope 1e308", (w) => (w.sweBiasSlope = 1e308)],
    ["sweSpreadScale 1e12", (w) => (w.sweSpreadScale = 1e12)],
    ["slrBase 1e308", (w) => (w.slrBase = 1e308)],
    ["slrWindPenalty 1e308", (w) => (w.slrWindPenalty = 1e308)],
    ["windwardOrographicGain 1e308", (w) => (w.windwardOrographicGain = 1e308)],
    ["a 1e300 dense weight", (_, mlp) => (mlp.layers[0]!.weight[0]![0] = 1e300)],
    ["a -1e300 bias", (_, mlp) => (mlp.layers[1]!.bias[0] = -1e300)],
    ["a 1e300 LayerNorm gain", (_, mlp) => (mlp.layers[0]!.lnWeight![0] = 1e300)],
    ["a 1e300 inputMean", (_, mlp) => (mlp.inputMean[4] = 1e300)],
    ["a 1e300 conformal offset", (_, mlp) => (mlp.conformalOffsetCm = 1e300)],
    ["a 200-character version", (w) => (w.version = "v".repeat(200))],
  ];

  for (const [name, mutate] of rejected) {
    it(`rejects weights with ${name}`, () => {
      const w = structuredClone(weightsWith(globalShapedMlp())) as unknown as Record<string, unknown>;
      mutate(w, w.mlp as QuantileMlpWeights);
      expect(parseCirqueEdgeModelWeights(w).ok).toBe(false);
    });
  }

  it("still accepts the magnitudes real exports use", () => {
    const w = structuredClone(weightsWith(globalShapedMlp(), "cirque-3.2-global-residual"));
    w.sweSpreadScale = 1.5;
    w.slrBase = 9.2976;
    w.mlp!.inputMean[9] = 136.370377;
    w.mlp!.inputStd[9] = 407.759612;
    w.mlp!.mondrianConformal = {
      featureIndex: 2,
      binEdges: [8, 20, 40, 65],
      lowerOffsetsCm: [0.4575, 0.059, 0.4556, 1.574, 9.5573],
      upperOffsetsCm: [1.6504, 1.072, 2.073, 9.898, 20.8437],
      binCounts: [10223, 8383, 3451, 657, 164],
      alpha: 0.2,
    };
    expect(parseCirqueEdgeModelWeights(w).ok).toBe(true);
  });

  const big = 1e308;
  const hostile: Array<[string, CirqueEdgeModelInput]> = [
    ["precip at 1e308 mm", { ...STORM, precipMm: big }],
    ["precip at MAX_VALUE", { ...STORM, precipMm: Number.MAX_VALUE, precipSpreadMm: big }],
    ["spread at 1e308 mm", { ...STORM, precipSpreadMm: big }],
    ["temperature at 1e308 C", { ...STORM, tempC: big, snowFraction: undefined }],
    ["temperature at -1e308 C", { ...STORM, tempC: -big, snowFraction: undefined }],
    ["wind at 1e308 kph", { ...STORM, windKph: big }],
    ["opposite 1e308 degree bearings", { ...STORM, windDirDeg: big, aspectDeg: -big }],
    ["elevation at 1e308 m", { ...STORM, elevationM: big }],
    ["elevation at -1e308 m", { ...STORM, elevationM: -big }],
    ["horizon at 1e308 h", { ...STORM, horizonHours: big }],
    ["humidity at 1e308 %", { ...STORM, rhPct: big, snowFraction: undefined }],
  ];

  it.each(hostile)("stays finite and monotone for %s", (_name, input) => {
    expectSaneOutput(evaluateCirqueEdgeModel(input, DEFAULT_CIRQUE_EDGE_MODEL));
    expectSaneOutput(evaluateCirqueEdgeModel(input, weightsWith(globalShapedMlp(0.25))));
    expectSaneOutput(evaluateCirqueEdgeModel(input, weightsWith(globalShapedMlp())));
  });
});

describe("weights that slip past validation", () => {
  it("logs once per weights object when the MLP goes non-finite and the scalar path takes over", () => {
    const mlp = globalShapedMlp();
    mlp.layers[1]!.weight[0]![0] = Number.NaN;
    const weights = weightsWith(mlp, "unvalidated-nan");
    const first = evaluateCirqueEdgeModel(STORM, weights);
    for (let i = 0; i < 50; i++) evaluateCirqueEdgeModel({ ...STORM, precipMm: 5 + i }, weights);
    expectSaneOutput(first);
    const { mlp: _mlp, ...scalarOnly } = weights;
    expect(first).toEqual(evaluateCirqueEdgeModel(STORM, scalarOnly));

    const logs = warnings().filter((line) => line.includes("non-finite"));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("[edge-ml]");
    expect(logs[0]).toContain('"version":"unvalidated-nan"');
  });
});

describe("weights loading: real JSON text, shared reads, hostile keys", () => {
  const valid = (version: string) => weightsWith(globalShapedMlp(0.25), version);

  it("treats Python's NaN / Infinity literals as an unreadable object and falls back", async () => {
    // json.dumps(weights) without allow_nan=False writes these bare tokens.
    for (const literal of ["NaN", "Infinity", "-Infinity"]) {
      warn.mockClear();
      const text = JSON.stringify(valid("cirque-3.2-global-residual")).replace(
        '"sweBiasSlope":1.04',
        `"sweBiasSlope":${literal}`,
      );
      expect(text).toContain(`"sweBiasSlope":${literal}`);
      const { bucket } = makeBucket({
        [CIRQUE_GLOBAL_MODEL_R2_KEY]: { text },
        [CIRQUE_GLOBAL_V30_MODEL_R2_KEY]: { payload: valid("cirque-3.0-global") },
      });
      const loaded = await loadEdgeModelForCountry(bucket, "CH");
      expect(loaded.version).toBe("cirque-3.0-global");
      expect(warnings()[0]).toContain('"failure":"unreadable"');
      expect(warnings()[0]).toContain(CIRQUE_GLOBAL_MODEL_R2_KEY);
    }
  });

  it("rejects numbers that JSON.parse overflows to Infinity", async () => {
    const text = JSON.stringify(valid("overflow")).replace('"slrBase":9.2', '"slrBase":1e999');
    const { bucket } = makeBucket({ [CIRQUE_CONUS_MODEL_R2_KEY]: { text } });
    expect(await loadCirqueEdgeModel(bucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(warnings()[0]).toContain('"failure":"invalid"');
    expect(warnings()[0]).toContain("slrBase");
  });

  it("ignores weights smuggled under __proto__ / constructor keys and pollutes nothing", async () => {
    const good = JSON.stringify(valid("smuggled"));
    const text = `{"__proto__":${good},"constructor":{"prototype":${good}},"version":"shell"}`;
    const { bucket } = makeBucket({ [CIRQUE_CONUS_MODEL_R2_KEY]: { text } });
    expect(await loadCirqueEdgeModel(bucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(warnings()[0]).toContain('"failure":"invalid"');
    expect(({} as Record<string, unknown>).mlp).toBeUndefined();
    expect(({} as Record<string, unknown>).sweBiasSlope).toBeUndefined();

    // A valid object carrying an extra __proto__ key loads, and the key does not survive.
    const withProto = `{"__proto__":{"polluted":true},${good.slice(1)}`;
    const second = makeBucket({ [CIRQUE_CONUS_MODEL_R2_KEY]: { text: withProto } });
    const loaded = await loadCirqueEdgeModel(second.bucket);
    expect(loaded.version).toBe("smuggled");
    expect((loaded as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(loaded)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("reads each R2 key once when both US horizons walk the same fallback chain", async () => {
    // Multi-horizon weights not promoted yet: the 48h chain falls back to the 24h model.
    const { bucket, lookups } = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: valid("cirque-3.0-conus") },
    });
    const models = await loadEdgeModelsForCountry(bucket, "US");
    expect(models.shortHorizon.version).toBe("cirque-3.0-conus");
    expect(models.multiHorizon.version).toBe("cirque-3.0-conus");
    expect([...lookups].sort()).toEqual([CIRQUE_CONUS_MH_MODEL_R2_KEY, CIRQUE_CONUS_MODEL_R2_KEY].sort());
  });

  it("does not double the R2 calls or the rejection logs when both US chains degrade", async () => {
    const corrupt = { version: "cirque-3.0-conus", mlp: {} };
    const { bucket, lookups } = makeBucket({
      [CIRQUE_CONUS_MH_MODEL_R2_KEY]: { payload: corrupt },
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: corrupt },
      [CIRQUE_CONUS_V24_MODEL_R2_KEY]: { payload: valid("cirque-2.4-conus") },
    });
    const models = await loadEdgeModelsForCountry(bucket, "US");
    expect(models.shortHorizon.version).toBe("cirque-2.4-conus");
    expect(models.multiHorizon.version).toBe("cirque-2.4-conus");
    expect(new Set(lookups).size).toBe(lookups.length);
    expect(lookups).toHaveLength(3);
    expect(warnings().filter((l) => l.includes("rejected weights"))).toHaveLength(2);
    // Each horizon still explains its own demotion.
    expect(warnings().filter((l) => l.includes("using older model"))).toHaveLength(2);

    const outage = makeBucket({}, { getThrows: new Error("R2 internal error 10001") });
    await loadEdgeModelsForCountry(outage.bucket, "US");
    expect(new Set(outage.lookups).size).toBe(outage.lookups.length);
  });

  it("does not throw for a resort record with no country", async () => {
    const { bucket } = makeBucket({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: valid("cirque-3.2-global-residual") },
    });
    for (const country of [undefined, null, 0] as unknown as string[]) {
      const models = await loadEdgeModelsForCountry(bucket, country);
      expect(models.shortHorizon.version).toBe("cirque-3.2-global-residual");
      expect((await loadEdgeModelForCountry(bucket, country, 48)).version).toBe(
        "cirque-3.2-global-residual",
      );
    }
  });
});
