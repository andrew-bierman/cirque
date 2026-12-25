import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V30_MODEL_R2_KEY,
  type CirqueEdgeModelInput,
  type CirqueEdgeModelWeights,
  DEFAULT_CIRQUE_EDGE_MODEL,
  EDGE_MLP_FEATURE_NAMES,
  EDGE_MLP_INPUT_DIM,
  MAX_EDGE_MLP_PARAMS,
  MAX_EDGE_MODEL_BYTES,
  type ObjectBucketLike,
  type QuantileMlpWeights,
  evaluateCirqueEdgeModel,
  isCirqueEdgeModelWeights,
  loadCirqueEdgeModel,
  loadEdgeModelForCountry,
  loadEdgeModelsForCountry,
  parseCirqueEdgeModelWeights,
} from "../src/index";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

function matrix(rows: number, cols: number, fill = 0.01): number[][] {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => fill * (((r * 7 + c * 3) % 11) - 5)),
  );
}

function vector(n: number, value: number): number[] {
  return Array.from({ length: n }, () => value);
}

/** Well-formed 14 -> 4 -> 3 MLP. Each call returns a fresh deep object safe to mutate. */
function validMlp(): QuantileMlpWeights {
  return {
    inputMean: vector(14, 0),
    inputStd: vector(14, 1),
    conformalOffsetCm: 0.4,
    mondrianConformal: {
      featureIndex: 2,
      binEdges: [8, 20],
      lowerOffsetsCm: [0.2, 0.6, 1.1],
      upperOffsetsCm: [0.5, 1.5, 3.0],
    },
    layers: [
      { weight: matrix(4, 14), bias: vector(4, 0.1), lnWeight: vector(4, 1), lnBias: vector(4, 0) },
      { weight: matrix(3, 4, 0.2), bias: [2.0, 1.0, 1.5] },
    ],
  };
}

function validWeights(version = "test-valid"): CirqueEdgeModelWeights {
  return { ...DEFAULT_CIRQUE_EDGE_MODEL, version, mlp: validMlp() };
}

type Json = Record<string, unknown>;

/** Applies `mutate` to a deep clone of a valid weights object viewed as loose JSON. */
function broken(mutate: (w: Json, mlp: Json, layers: Json[]) => void): unknown {
  const w = structuredClone(validWeights()) as unknown as Json;
  const mlp = w.mlp as Json;
  mutate(w, mlp, mlp.layers as Json[]);
  return w;
}

const STORM: CirqueEdgeModelInput = {
  precipMm: 18,
  precipSpreadMm: 3,
  tempC: -7,
  rhPct: 88,
  windKph: 24,
  windDirDeg: 290,
  aspectDeg: 330,
  slopeDeg: 26,
  elevationM: 2800,
  horizonHours: 24,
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
  size?: number;
  throwOnJson?: Error;
}

function makeBucket(entries: Record<string, BucketEntry>): {
  bucket: ObjectBucketLike;
  lookups: string[];
  jsonReads: string[];
} {
  const lookups: string[] = [];
  const jsonReads: string[] = [];
  const bucket: ObjectBucketLike = {
    async get(key: string) {
      lookups.push(key);
      const entry = entries[key];
      if (!entry) return null;
      return {
        size: entry.size,
        json: async () => {
          jsonReads.push(key);
          if (entry.throwOnJson) throw entry.throwOnJson;
          return entry.payload;
        },
      };
    },
  };
  return { bucket, lookups, jsonReads };
}

const MALFORMED: Array<[name: string, payload: unknown, reasonIncludes?: string]> = [
  // Not an object at all (truncated / wrong content type / empty upload)
  ["null payload", null],
  ["undefined payload", undefined],
  ["bare string", '{"version":"cirque-3.0-conus"'],
  ["bare number", 42],
  ["top-level array", [validWeights()]],
  ["empty object", {}, "version"],

  // Scalar edge weights
  ["missing version", broken((w) => delete w.version), "version"],
  ["empty version", broken((w) => (w.version = "")), "version"],
  ["numeric version", broken((w) => (w.version = 3.2)), "version"],
  ["missing sweBiasSlope", broken((w) => delete w.sweBiasSlope), "sweBiasSlope"],
  ["null sweBiasSlope", broken((w) => (w.sweBiasSlope = null)), "sweBiasSlope"],
  ["NaN sweBiasSlope", broken((w) => (w.sweBiasSlope = Number.NaN)), "sweBiasSlope"],
  ["zero sweBiasSlope", broken((w) => (w.sweBiasSlope = 0)), "sweBiasSlope"],
  ["negative sweSpreadScale", broken((w) => (w.sweSpreadScale = -1)), "sweSpreadScale"],
  ["Infinity slrBase", broken((w) => (w.slrBase = Number.POSITIVE_INFINITY)), "slrBase"],
  ["string slrBase", broken((w) => (w.slrBase = "9.2")), "slrBase"],
  ["negative slrDgzBoost", broken((w) => (w.slrDgzBoost = -0.1)), "slrDgzBoost"],
  ["negative slrWindPenalty", broken((w) => (w.slrWindPenalty = -0.1)), "slrWindPenalty"],
  ["NaN slrLakeEffectBoost", broken((w) => (w.slrLakeEffectBoost = Number.NaN))],
  ["negative windwardOrographicGain", broken((w) => (w.windwardOrographicGain = -1))],

  // MLP envelope
  ["mlp is null", broken((w) => (w.mlp = null)), "mlp"],
  ["mlp is an array", broken((w) => (w.mlp = [])), "mlp"],
  ["13 inputMean entries", broken((_, m) => (m.inputMean = vector(13, 0))), "mlp.inputMean"],
  ["15 inputMean entries", broken((_, m) => (m.inputMean = vector(15, 0))), "mlp.inputMean"],
  ["13 inputStd entries", broken((_, m) => (m.inputStd = vector(13, 1))), "mlp.inputStd"],
  ["negative inputStd", broken((_, m) => ((m.inputStd as number[])[3] = -1)), "mlp.inputStd.3"],
  ["null inputStd entry", broken((_, m) => ((m.inputStd as unknown[])[0] = null))],
  ["NaN inputMean entry", broken((_, m) => ((m.inputMean as number[])[5] = Number.NaN))],
  ["missing conformalOffsetCm", broken((_, m) => delete m.conformalOffsetCm)],
  ["Infinity conformalOffsetCm", broken((_, m) => (m.conformalOffsetCm = Number.NEGATIVE_INFINITY))],
  ["missing layers", broken((_, m) => delete m.layers), "mlp.layers"],
  ["zero layers", broken((_, m) => (m.layers = [])), "mlp.layers"],
  ["single layer", broken((_, m, l) => (m.layers = [l[0]])), "mlp.layers"],
  [
    "13 layers",
    broken((_, m, l) => (m.layers = Array.from({ length: 13 }, () => l[0]))),
    "mlp.layers",
  ],

  // Layer shapes: each of these produced NaN snowfall before shape validation existed
  [
    "first layer has 13 columns",
    broken((_, __, l) => (l[0]!.weight = matrix(4, 13))),
    "mlp.layers.0.weight",
  ],
  [
    "first layer has 15 columns",
    broken((_, __, l) => (l[0]!.weight = matrix(4, 15))),
    "mlp.layers.0.weight",
  ],
  [
    "ragged (truncated) weight row",
    broken((_, __, l) => (l[0]!.weight as number[][])[2]!.pop()),
    "row 2 has 13 columns, expected 14",
  ],
  [
    "hidden width mismatch between layers",
    broken((_, __, l) => (l[1]!.weight = matrix(3, 5))),
    "mlp.layers.1.weight",
  ],
  ["bias shorter than weight rows", broken((_, __, l) => (l[0]!.bias = vector(3, 0))), "bias"],
  ["bias longer than weight rows", broken((_, __, l) => (l[0]!.bias = vector(5, 0))), "bias"],
  ["lnWeight length mismatch", broken((_, __, l) => (l[0]!.lnWeight = vector(3, 1))), "lnWeight"],
  ["lnBias length mismatch", broken((_, __, l) => (l[0]!.lnBias = vector(9, 0))), "lnBias"],
  [
    "final layer emits 2 quantiles",
    broken((_, __, l) => {
      l[1]!.weight = matrix(2, 4);
      l[1]!.bias = [1, 1];
    }),
    "final layer has 2 outputs, expected 3",
  ],
  [
    "final layer emits 4 quantiles",
    broken((_, __, l) => {
      l[1]!.weight = matrix(4, 4);
      l[1]!.bias = [1, 1, 1, 1];
    }),
    "final layer has 4 outputs, expected 3",
  ],
  ["layer with zero rows", broken((_, __, l) => ((l[0]!.weight = []), (l[0]!.bias = [])))],
  ["null weight entry", broken((_, __, l) => ((l[0]!.weight as unknown[][])[1]![4] = null))],
  ["NaN weight entry", broken((_, __, l) => ((l[0]!.weight as number[][])[1]![4] = Number.NaN))],
  [
    "Infinity weight entry",
    broken((_, __, l) => ((l[1]!.weight as number[][])[0]![0] = Number.POSITIVE_INFINITY)),
  ],
  ["string weight entry", broken((_, __, l) => ((l[0]!.weight as unknown[][])[0]![0] = "0.1"))],
  ["weight row is not an array", broken((_, __, l) => ((l[0]!.weight as unknown[])[0] = 0.1))],
  ["null bias entry", broken((_, __, l) => ((l[1]!.bias as unknown[])[2] = null))],
  [
    "oversized hidden layer",
    broken((_, __, l) => {
      const width = Math.ceil(MAX_EDGE_MLP_PARAMS / EDGE_MLP_INPUT_DIM) + 1;
      l[0] = { weight: matrix(width, 14), bias: vector(width, 0) };
      l[1]!.weight = matrix(3, width);
    }),
    "parameters",
  ],

  // Mondrian conformal block
  ["mondrianConformal is null", broken((_, m) => (m.mondrianConformal = null))],
  ["featureIndex 14", broken((_, m) => ((m.mondrianConformal as Json).featureIndex = 14))],
  ["featureIndex -1", broken((_, m) => ((m.mondrianConformal as Json).featureIndex = -1))],
  ["fractional featureIndex", broken((_, m) => ((m.mondrianConformal as Json).featureIndex = 1.5))],
  [
    "unsorted binEdges",
    broken((_, m) => ((m.mondrianConformal as Json).binEdges = [20, 8])),
    "sorted",
  ],
  ["NaN bin edge", broken((_, m) => ((m.mondrianConformal as Json).binEdges = [8, Number.NaN]))],
  [
    "truncated lowerOffsetsCm",
    broken((_, m) => ((m.mondrianConformal as Json).lowerOffsetsCm = [0.2, 0.6])),
    "lowerOffsetsCm must have binEdges.length + 1 (3) entries, got 2",
  ],
  [
    "extra upperOffsetsCm",
    broken((_, m) => ((m.mondrianConformal as Json).upperOffsetsCm = [0.5, 1.5, 3, 6])),
    "upperOffsetsCm",
  ],
  ["empty upperOffsetsCm", broken((_, m) => ((m.mondrianConformal as Json).upperOffsetsCm = []))],
  [
    "null offset entry",
    broken((_, m) => ((m.mondrianConformal as Json).lowerOffsetsCm = [0.2, null, 1.1])),
  ],
];

describe("edge weights validation matrix", () => {
  // Plain loop rather than it.each: rows omit the optional third element, and bun treats a
  // third callback parameter as a `done` callback.
  for (const [name, payload, reasonIncludes] of MALFORMED) {
    it(`rejects ${name}`, () => {
      const parsed = parseCirqueEdgeModelWeights(payload);
      expect(parsed.ok).toBe(false);
      expect(isCirqueEdgeModelWeights(payload)).toBe(false);
      if (!parsed.ok && reasonIncludes !== undefined) {
        expect(parsed.reason).toContain(reasonIncludes);
      }
    });
  }

  it("accepts scalar-only weights, MLP weights, and strips unknown export keys", () => {
    expect(parseCirqueEdgeModelWeights(DEFAULT_CIRQUE_EDGE_MODEL).ok).toBe(true);
    expect(parseCirqueEdgeModelWeights(validWeights()).ok).toBe(true);

    // EdgeModelV3.to_dict() ships tree/calibration/metadata keys the Worker does not read.
    const withExtras = {
      ...validWeights("with-extras"),
      r2Key: "models/edge_model_v3.json",
      // Canonical order: a present-but-different list is rejected (edge-serving-contract.test.ts).
      sweFeatures: [...EDGE_MLP_FEATURE_NAMES],
      sweTrees: {},
      calibration: { sweBlendWeight: 0.65 },
      metadata: { nTrainSamples: 12 },
    };
    const parsed = parseCirqueEdgeModelWeights(withExtras);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.keys(parsed.weights)).not.toContain("sweTrees");
      expect(Object.keys(parsed.weights)).not.toContain("sweFeatures");
      expect(parsed.weights.mlp?.layers).toHaveLength(2);
    }
  });

  it("accepts a zero-edge Mondrian block and an MLP without LayerNorm vectors", () => {
    const w = validWeights();
    w.mlp!.mondrianConformal = {
      featureIndex: 0,
      binEdges: [],
      lowerOffsetsCm: [0.3],
      upperOffsetsCm: [0.9],
    };
    w.mlp!.layers[0] = { weight: matrix(4, 14), bias: vector(4, 0) };
    expect(parseCirqueEdgeModelWeights(w).ok).toBe(true);
    expectSaneOutput(evaluateCirqueEdgeModel(STORM, w));
  });
});

describe("edge weights loading fails closed with a logged reason", () => {
  let warn: ReturnType<typeof spyOn<Console, "warn">>;

  beforeEach(() => {
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0]));

  it("stays silent when the primary key loads", async () => {
    const { bucket, lookups } = makeBucket({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: { payload: validWeights("cirque-3.2-global-residual") },
    });
    const loaded = await loadEdgeModelForCountry(bucket, "CH");
    expect(loaded.version).toBe("cirque-3.2-global-residual");
    expect(lookups).toEqual([CIRQUE_GLOBAL_MODEL_R2_KEY]);
    expect(warnings()).toEqual([]);
  });

  it("falls back past a truncated JSON primary to the next model and logs why", async () => {
    const { bucket } = makeBucket({
      [CIRQUE_GLOBAL_MODEL_R2_KEY]: {
        throwOnJson: new SyntaxError("Unexpected end of JSON input"),
      },
      [CIRQUE_GLOBAL_V30_MODEL_R2_KEY]: { payload: validWeights("cirque-3.0-global") },
    });
    const loaded = await loadEdgeModelForCountry(bucket, "JP");
    expect(loaded.version).toBe("cirque-3.0-global");

    const logs = warnings();
    expect(logs).toHaveLength(2);
    expect(logs[0]).toContain("[edge-ml] rejected weights");
    expect(logs[0]).toContain(CIRQUE_GLOBAL_MODEL_R2_KEY);
    expect(logs[0]).toContain('"failure":"unreadable"');
    expect(logs[0]).toContain("Unexpected end of JSON input");
    expect(logs[1]).toContain("primary weights unavailable, using older model");
    expect(logs[1]).toContain('"primaryFailure":"unreadable"');
    expect(logs[1]).toContain('"usedVersion":"cirque-3.0-global"');
  });

  it("rejects a shape-corrupt primary with the failing path in the log", async () => {
    const ragged = broken((_, __, l) => (l[0]!.weight as number[][])[1]!.pop());
    const { bucket } = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: ragged },
      [CIRQUE_CONUS_V24_MODEL_R2_KEY]: { payload: validWeights("cirque-2.4-conus") },
    });
    const loaded = await loadEdgeModelForCountry(bucket, "US", 24);
    expect(loaded.version).toBe("cirque-2.4-conus");
    expect(warnings()[0]).toContain('"failure":"invalid"');
    expect(warnings()[0]).toContain("mlp.layers.0.weight: row 1 has 13 columns, expected 14");
  });

  it("refuses an oversized object without reading its body", async () => {
    const { bucket, jsonReads } = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: {
        payload: validWeights("too-big"),
        size: MAX_EDGE_MODEL_BYTES + 1,
      },
    });
    expect(await loadCirqueEdgeModel(bucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(jsonReads).toEqual([]);
    expect(warnings()[0]).toContain('"failure":"oversized"');

    const atLimit = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: validWeights("at-limit"), size: MAX_EDGE_MODEL_BYTES },
    });
    expect((await loadCirqueEdgeModel(atLimit.bucket)).version).toBe("at-limit");
  });

  it("returns the physics prior, never throwing, when R2 itself errors", async () => {
    const failing: ObjectBucketLike = {
      async get() {
        throw new Error("R2 internal error 10001");
      },
    };
    const models = await loadEdgeModelsForCountry(failing, "US");
    expect(models.shortHorizon).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(models.multiHorizon).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(models.shortHorizon.mlp).toBeUndefined();
    const logs = warnings();
    expect(logs.some((l) => l.includes("R2 internal error 10001"))).toBe(true);
    expect(logs.filter((l) => l.includes("no usable weights, using physics prior"))).toHaveLength(2);
  });

  it("logs exactly one line when every key is simply missing", async () => {
    const { bucket } = makeBucket({});
    expect(await loadEdgeModelForCountry(bucket, "CH")).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain('"primaryFailure":"missing"');
    expect(await loadEdgeModelForCountry(undefined, "CH")).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(warnings()).toHaveLength(1);
  });

  it("re-reads R2 on every load so a bad upload neither poisons nor outlives a repair", async () => {
    const entries: Record<string, BucketEntry> = {
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: { version: "broken" } },
    };
    const { bucket } = makeBucket(entries);
    expect(await loadCirqueEdgeModel(bucket)).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    entries[CIRQUE_CONUS_MODEL_R2_KEY] = { payload: validWeights("repaired") };
    expect((await loadCirqueEdgeModel(bucket)).version).toBe("repaired");
    entries[CIRQUE_CONUS_MODEL_R2_KEY] = { payload: validWeights("bumped") };
    expect((await loadCirqueEdgeModel(bucket)).version).toBe("bumped");
  });

  it("keys US short and multi-horizon lookups separately", async () => {
    const { bucket } = makeBucket({
      [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: validWeights("cirque-3.0-conus") },
      [CIRQUE_CONUS_MH_MODEL_R2_KEY]: { payload: { version: "cirque-3.1-conus-mh", mlp: {} } },
    });
    const models = await loadEdgeModelsForCountry(bucket, "us ");
    expect(models.shortHorizon.version).toBe("cirque-3.0-conus");
    // Corrupt MH weights degrade to the short-horizon model rather than to nothing.
    expect(models.multiHorizon.version).toBe("cirque-3.0-conus");
  });

  it("rejects the SLR/bias-blend training artifact if it is uploaded to an edge key", async () => {
    // apps/engine/artifacts/model_weights.json is the `slrModel` + `biasBlend` forest export
    // (schemaVersion 1). It is a different model family from CirqueEdgeModelWeights and no
    // TypeScript code consumes it, so the only correct Worker behaviour is to refuse it.
    const artifact: unknown = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "apps/engine/artifacts/model_weights.json"), "utf8"),
    );
    expect(artifact).toHaveProperty("slrModel");
    expect(artifact).toHaveProperty("biasBlend");
    expect(isCirqueEdgeModelWeights(artifact)).toBe(false);

    const { bucket } = makeBucket({ [CIRQUE_CONUS_MODEL_R2_KEY]: { payload: artifact } });
    const loaded = await loadCirqueEdgeModel(bucket);
    expect(loaded).toEqual(DEFAULT_CIRQUE_EDGE_MODEL);
    expect(warnings()[0]).toContain('"failure":"invalid"');
    expectSaneOutput(evaluateCirqueEdgeModel(STORM, loaded));
  });
});

describe("inference never emits non-finite or crossed quantiles", () => {
  const unvalidated = (payload: unknown) => payload as CirqueEdgeModelWeights;

  it.each([
    ["bias longer than weight rows", broken((_, __, l) => (l[0]!.bias = vector(5, 0)))],
    ["hidden width mismatch", broken((_, __, l) => (l[1]!.weight = matrix(3, 6)))],
    ["NaN weight", broken((_, __, l) => ((l[1]!.weight as number[][])[1]![1] = Number.NaN))],
    ["null inputStd", broken((_, m) => ((m.inputStd as unknown[])[1] = undefined))],
    [
      "overflowing weights",
      broken((_, __, l) => {
        l[0]!.weight = matrix(4, 14, 1e306);
        l[0]!.lnWeight = undefined;
        l[0]!.lnBias = undefined;
      }),
    ],
  ])(
    "falls back to the scalar SWE x SLR path for unvalidated weights with %s",
    (_name, payload) => {
      const out = evaluateCirqueEdgeModel(STORM, unvalidated(payload));
      expectSaneOutput(out);
      // Identical to what the same weights produce with the MLP removed.
      const { mlp: _mlp, ...scalarOnly } = validWeights();
      expect(out).toEqual(evaluateCirqueEdgeModel(STORM, scalarOnly));
      expect(out.snowP50Cm).toBeGreaterThan(0);
    },
  );

  const nan = Number.NaN;
  const hostileInputs: Array<[string, CirqueEdgeModelInput]> = [
    ["all NaN", { precipMm: nan, tempC: nan, rhPct: nan, windKph: nan, elevationM: nan }],
    [
      "all null (untyped upstream JSON)",
      {
        precipMm: null,
        precipSpreadMm: null,
        tempC: null,
        rhPct: null,
        windKph: null,
        windDirDeg: null,
        aspectDeg: null,
        slopeDeg: null,
        elevationM: null,
        horizonHours: null,
        dgzProximity: null,
        lakeEffectIndex: null,
        snowFraction: null,
      } as unknown as CirqueEdgeModelInput,
    ],
    ["infinite precip", { ...STORM, precipMm: Number.POSITIVE_INFINITY }],
    ["negative precip and spread", { ...STORM, precipMm: -5, precipSpreadMm: -2 }],
    ["Dead Sea elevation", { ...STORM, elevationM: -430 }],
    ["above Everest", { ...STORM, elevationM: 9500 }],
    ["absurd elevation", { ...STORM, elevationM: 1e9 }],
    ["wind direction and aspect far outside 0-360", { ...STORM, windDirDeg: -725, aspectDeg: 1e6 }],
    ["slope beyond vertical", { ...STORM, slopeDeg: 400 }],
    ["15-day horizon", { ...STORM, horizonHours: 360 }],
    ["zero and negative horizon", { ...STORM, horizonHours: -24 }],
    ["hurricane wind at -60 C", { ...STORM, windKph: 400, tempC: -60, rhPct: 1 }],
    ["warm rain", { ...STORM, tempC: 12, rhPct: 100 }],
    ["1 m of liquid", { ...STORM, precipMm: 1000, precipSpreadMm: 400 }],
    ["snowFraction above 1", { ...STORM, snowFraction: 7 }],
    ["lake effect index out of range", { ...STORM, lakeEffectIndex: 99 }],
  ];

  it.each(hostileInputs)("stays finite, non-negative and monotone for %s", (_name, input) => {
    expectSaneOutput(evaluateCirqueEdgeModel(input, validWeights()));
    expectSaneOutput(evaluateCirqueEdgeModel(input, DEFAULT_CIRQUE_EDGE_MODEL));
  });

  it("is symmetric across hemispheres and the dateline (no lat/lon enters the edge model)", () => {
    // Aspect is the only geographic input: a north-facing slope in either hemisphere and a
    // wind direction expressed as 359.9 or -0.1 degrees must give the same answer.
    const a = evaluateCirqueEdgeModel({ ...STORM, windDirDeg: 359.9, aspectDeg: 0 }, validWeights());
    const b = evaluateCirqueEdgeModel({ ...STORM, windDirDeg: -0.1, aspectDeg: 360 }, validWeights());
    expect(a).toEqual(b);
  });
});

describe("edge model cost at production size", () => {
  it("validates and evaluates a 14-128-64-32-3 MLP well inside Worker CPU budgets", () => {
    const weights: CirqueEdgeModelWeights = {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "prod-shaped",
      mlp: {
        inputMean: vector(14, 0),
        inputStd: vector(14, 1),
        conformalOffsetCm: 0,
        layers: [
          {
            weight: matrix(128, 14),
            bias: vector(128, 0),
            lnWeight: vector(128, 1),
            lnBias: vector(128, 0),
          },
          {
            weight: matrix(64, 128),
            bias: vector(64, 0),
            lnWeight: vector(64, 1),
            lnBias: vector(64, 0),
          },
          {
            weight: matrix(32, 64),
            bias: vector(32, 0),
            lnWeight: vector(32, 1),
            lnBias: vector(32, 0),
          },
          { weight: matrix(3, 32), bias: [1, 1, 1] },
        ],
      },
    };
    const json = JSON.stringify(weights);

    const t0 = performance.now();
    const parsed = parseCirqueEdgeModelWeights(JSON.parse(json));
    const loadMs = performance.now() - t0;
    expect(parsed.ok).toBe(true);

    // One forecast = 3 bands x (24h + 48h + up to 15 daily windows) = 51 evaluations.
    const t1 = performance.now();
    for (let i = 0; i < 51; i++) {
      expectSaneOutput(evaluateCirqueEdgeModel({ ...STORM, precipMm: 5 + i }, weights));
    }
    const evalMs = performance.now() - t1;

    // Generous ceilings (CI and this box are noisy); typical is a few ms each.
    expect(loadMs).toBeLessThan(500);
    expect(evalMs).toBeLessThan(500);
  });
});
