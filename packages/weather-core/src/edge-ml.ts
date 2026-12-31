import { perRequest } from "./request-scope";
import { z } from "zod";
export interface ObjectBucketGetOptions {
  onlyIf?: { etagDoesNotMatch?: string };
}

export interface ObjectBucketObjectLike {
  json?: () => Promise<unknown>;
  size?: number;
  etag?: string;
  httpEtag?: string;
  body?: { cancel?: () => Promise<unknown> } | null;
}

export interface ObjectBucketLike {
  get(key: string, options?: ObjectBucketGetOptions): Promise<ObjectBucketObjectLike | null>;
}

import { clamp, computeSnowFraction, computeWetBulbTempC, roundTo } from "./physics";

export const CIRQUE_CONUS_MODEL_R2_KEY = "models/cirque-3.0-conus.json";
export const CIRQUE_CONUS_MH_MODEL_R2_KEY = "models/cirque-3.1-conus-mh.json";
export const CIRQUE_CONUS_V24_MODEL_R2_KEY = "models/cirque-2.4-conus.json";
export const CIRQUE_CONUS_V20_MODEL_R2_KEY = "models/cirque-2.0-conus.json";
export const CIRQUE_GLOBAL_MODEL_R2_KEY = "models/cirque-3.2-global-residual.json";
export const CIRQUE_GLOBAL_V30_MODEL_R2_KEY = "models/cirque-3.0-global.json";
export const CIRQUE_GLOBAL_V23_MODEL_R2_KEY = "models/cirque-2.3-global.json";
export const CIRQUE_GLOBAL_V22_MODEL_R2_KEY = "models/cirque-2.2-global.json";
export const CIRQUE_GLOBAL_V21_MODEL_R2_KEY = "models/cirque-2.1-global.json";
export const CIRQUE_GLOBAL_V20_MODEL_R2_KEY = "models/cirque-2.0-global.json";
export const EDGE_MODEL_V3_R2_KEY = "models/edge_model_v3.json";
export const EDGE_MODEL_V4_R2_KEY = "models/edge_model_v4.json";
export const EDGE_MODEL_V5_R2_KEY = "models/edge_model_v5.json";
export const EDGE_MODEL_GLOBAL_V4_R2_KEY = "models/edge_model_global_v4.json";
export const EDGE_MODEL_GLOBAL_V5_R2_KEY = "models/edge_model_global_v5.json";
export const EDGE_MODEL_GLOBAL_V6_R2_KEY = "models/edge_model_global_v6.json";
export const EDGE_MODEL_GLOBAL_V7_R2_KEY = "models/edge_model_global_v7.json";

/**
 * Selects the regional Cirque Edge model R2 key (`cirque-3.1-conus-mh` for US >= 48h,
 * `cirque-3.0-conus` for US < 48h, `cirque-3.2-global-residual` outside US).
 */
export function selectEdgeModelKey(country: string, horizonHours = 24): string {
  // A resort row without a country must route to the global model, not throw a 500.
  if (typeof country === "string" && country.trim().toUpperCase() === "US") {
    return horizonHours >= 48 ? CIRQUE_CONUS_MH_MODEL_R2_KEY : CIRQUE_CONUS_MODEL_R2_KEY;
  }
  return CIRQUE_GLOBAL_MODEL_R2_KEY;
}

const QUANTILE_Z90 = 1.2816;
const SLR_REL_UNCERTAINTY = 0.12;

/** Input width of the distilled quantile MLP (`SWE_FEATURE_NAMES` in `apps/engine`). */
export const EDGE_MLP_INPUT_DIM = 14;
/** Output width of the distilled quantile MLP (q10, q50 - q10, q90 - q50 pre-softplus). */
export const EDGE_MLP_OUTPUT_DIM = 3;
/** Hard ceiling on a weights object read from R2 (live artifacts are 270-370 KB). */
export const MAX_EDGE_MODEL_BYTES = 1024 * 1024;
/** Hard ceiling on dense-layer parameters, bounding per-forecast Worker CPU (live MLPs are ~12k). */
export const MAX_EDGE_MLP_PARAMS = 250_000;
const MAX_EDGE_MLP_LAYERS = 12;
/**
 * Column order of the 14 MLP inputs (`SWE_FEATURE_NAMES` in
 * `apps/engine/src/cirque_engine/ml/joint_quantile.py`), which is also the order
 * `evaluateCirqueEdgeModel` assembles them in. Exports carry it as `sweFeatures`.
 */
export const EDGE_MLP_FEATURE_NAMES = [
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
] as const;
/**
 * An exported `inputStd` at or below this marks a column that was constant in training
 * (exporters floor the std at 1e-6, older ones at 1e-3). Its first-layer weights never
 * received a gradient, so the only meaningful serving value is the training mean.
 */
export const EDGE_MLP_DEGENERATE_STD = 1e-3;
/**
 * Magnitude ceilings. Live scalar weights are below 10 and live MLP numbers below 500
 * (`inputStd` of the elevation column); anything near these limits is a corrupt export.
 * Together with the input clamps in `evaluateCirqueEdgeModel` they keep every intermediate
 * far from float64 overflow, so validated weights cannot produce Infinity or NaN.
 */
export const MAX_EDGE_SCALAR_WEIGHT = 1e3;
export const MAX_EDGE_MLP_ABS_VALUE = 1e6;
const MAX_EDGE_VERSION_LENGTH = 128;

const mlpNumber = () => z.number().finite().min(-MAX_EDGE_MLP_ABS_VALUE).max(MAX_EDGE_MLP_ABS_VALUE);
const scalarWeight = () => z.number().finite().max(MAX_EDGE_SCALAR_WEIGHT);

export const QuantileMlpLayerSchema = z.object({
  weight: z.array(z.array(mlpNumber())),
  bias: z.array(mlpNumber()),
  lnWeight: z.array(mlpNumber()).optional(),
  lnBias: z.array(mlpNumber()).optional(),
});

/**
 * Mondrian conformal offsets. Mirrors the checks in `apply_mondrian_conformal`
 * (`apps/engine/src/cirque_engine/ml/scientific_eval.py`): sorted edges and exactly
 * `binEdges.length + 1` offsets per side, so a truncated export is rejected instead of
 * silently clamping every heavy storm into the last surviving bin.
 */
export const MondrianConformalSchema = z
  .object({
    featureIndex: z
      .number()
      .int()
      .min(0)
      .max(EDGE_MLP_INPUT_DIM - 1),
    binEdges: z.array(mlpNumber()),
    lowerOffsetsCm: z.array(mlpNumber()).min(1),
    upperOffsetsCm: z.array(mlpNumber()).min(1),
    binCounts: z.array(z.number().int().nonnegative()).optional(),
    alpha: z.number().finite().positive().max(1).optional(),
  })
  .superRefine((m, ctx) => {
    for (let i = 1; i < m.binEdges.length; i++) {
      if (m.binEdges[i]! < m.binEdges[i - 1]!) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["binEdges", i],
          message: "binEdges must be sorted ascending",
        });
        break;
      }
    }
    const expected = m.binEdges.length + 1;
    for (const key of ["lowerOffsetsCm", "upperOffsetsCm"] as const) {
      if (m[key].length !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} must have binEdges.length + 1 (${expected}) entries, got ${m[key].length}`,
        });
      }
    }
  });

export type MondrianConformal = z.infer<typeof MondrianConformalSchema>;

/**
 * Exported quantile MLP. Beyond per-number finiteness this enforces the layer shapes the
 * forward pass indexes into (14 inputs, chained widths, 3 outputs, matching bias and
 * LayerNorm lengths): a ragged or truncated matrix would otherwise read `undefined`
 * and propagate NaN into the forecast.
 */
export const QuantileMlpWeightsSchema = z
  .object({
    inputMean: z.array(mlpNumber()).length(EDGE_MLP_INPUT_DIM),
    inputStd: z.array(mlpNumber().min(0)).length(EDGE_MLP_INPUT_DIM),
    conformalOffsetCm: mlpNumber(),
    mondrianConformal: MondrianConformalSchema.optional(),
    layers: z.array(QuantileMlpLayerSchema).min(2).max(MAX_EDGE_MLP_LAYERS),
  })
  .superRefine((mlp, ctx) => {
    let inDim = EDGE_MLP_INPUT_DIM;
    let params = 0;
    for (let l = 0; l < mlp.layers.length; l++) {
      const layer = mlp.layers[l]!;
      const outDim = layer.weight.length;
      const fail = (field: string, message: string) =>
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["layers", l, field], message });
      if (outDim === 0) {
        fail("weight", "layer has no output rows");
        return;
      }
      const badRow = layer.weight.findIndex((row) => row.length !== inDim);
      if (badRow !== -1) {
        fail(
          "weight",
          `row ${badRow} has ${layer.weight[badRow]!.length} columns, expected ${inDim}`,
        );
        return;
      }
      if (layer.bias.length !== outDim) {
        fail("bias", `bias has ${layer.bias.length} entries, expected ${outDim}`);
        return;
      }
      for (const key of ["lnWeight", "lnBias"] as const) {
        const vec = layer[key];
        if (vec !== undefined && vec.length !== outDim) {
          fail(key, `${key} has ${vec.length} entries, expected ${outDim}`);
          return;
        }
      }
      params += outDim * (inDim + 1);
      if (params > MAX_EDGE_MLP_PARAMS) {
        fail("weight", `MLP exceeds ${MAX_EDGE_MLP_PARAMS} parameters`);
        return;
      }
      inDim = outDim;
    }
    if (inDim !== EDGE_MLP_OUTPUT_DIM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layers", mlp.layers.length - 1, "weight"],
        message: `final layer has ${inDim} outputs, expected ${EDGE_MLP_OUTPUT_DIM}`,
      });
    }
  });

export type QuantileMlpWeights = z.infer<typeof QuantileMlpWeightsSchema>;

/**
 * `sweFeatures` is the column order the exporter trained with. The Worker assembles its
 * 14 inputs positionally, so a list that is present but differs from
 * `EDGE_MLP_FEATURE_NAMES` (reordered, renamed, 18 teacher features) would feed every
 * weight the wrong column without any error. Absent is accepted for legacy/hand-built
 * weights; the validated list is dropped from the parsed result.
 */
export const CirqueEdgeModelWeightsSchema = z
  .object({
    version: z.string().min(1).max(MAX_EDGE_VERSION_LENGTH),
    sweBiasSlope: scalarWeight().positive(),
    sweSpreadScale: scalarWeight().positive(),
    slrBase: scalarWeight().positive(),
    slrDgzBoost: scalarWeight().min(0),
    slrWindPenalty: scalarWeight().min(0),
    slrLakeEffectBoost: scalarWeight().min(0),
    windwardOrographicGain: scalarWeight().min(0),
    mlp: QuantileMlpWeightsSchema.optional(),
    sweFeatures: z.array(z.string()).optional(),
  })
  .superRefine((model, ctx) => {
    const names = model.sweFeatures;
    if (names === undefined) return;
    if (names.length !== EDGE_MLP_FEATURE_NAMES.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sweFeatures"],
        message: `sweFeatures has ${names.length} names, expected ${EDGE_MLP_FEATURE_NAMES.length}`,
      });
      return;
    }
    const moved = names.findIndex((name, i) => name !== EDGE_MLP_FEATURE_NAMES[i]);
    if (moved !== -1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sweFeatures", moved],
        message: `feature ${moved} is "${names[moved]!.slice(0, 64)}", expected "${EDGE_MLP_FEATURE_NAMES[moved]}"`,
      });
    }
  })
  .transform(({ sweFeatures: _sweFeatures, ...weights }) => weights);

/**
 * Portable JSON-serializable weights matching `apps/engine`'s Cirque Edge model.
 */
export interface CirqueEdgeModelWeights {
  version: string;
  sweBiasSlope: number;
  sweSpreadScale: number;
  slrBase: number;
  slrDgzBoost: number;
  slrWindPenalty: number;
  slrLakeEffectBoost: number;
  windwardOrographicGain: number;
  mlp?: QuantileMlpWeights;
}

export const DEFAULT_CIRQUE_EDGE_MODEL: CirqueEdgeModelWeights = {
  version: "cirque-2.0-prior",
  sweBiasSlope: 1.04,
  sweSpreadScale: 1.15,
  slrBase: 9.2,
  slrDgzBoost: 5.8,
  slrWindPenalty: 0.09,
  slrLakeEffectBoost: 2.4,
  windwardOrographicGain: 0.18,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMlpNum(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -MAX_EDGE_MLP_ABS_VALUE &&
    value <= MAX_EDGE_MLP_ABS_VALUE
  );
}

function validateMlpVector(
  value: unknown,
  path: string,
  expectedLength: number,
  options?: { nonNegative?: boolean; lengthMessage?: string },
): { ok: true; vec: number[] } | { ok: false; reason: string } {
  if (!Array.isArray(value)) {
    return { ok: false, reason: `${path}: expected array` };
  }
  if (value.length !== expectedLength) {
    return {
      ok: false,
      reason: `${path}: ${options?.lengthMessage ?? `expected ${expectedLength} entries, got ${value.length}`}`,
    };
  }
  const nonNegative = options?.nonNegative === true;
  for (let i = 0; i < expectedLength; i++) {
    const v = value[i];
    if (!isMlpNum(v) || (nonNegative && v < 0)) {
      return { ok: false, reason: `${path}.${i}: invalid number` };
    }
  }
  return { ok: true, vec: value as number[] };
}

function validateScalarWeight(
  raw: Record<string, unknown>,
  field: string,
  requirePositive: boolean,
): { ok: true; value: number } | { ok: false; reason: string } {
  const v = raw[field];
  if (
    typeof v !== "number" ||
    !Number.isFinite(v) ||
    v > MAX_EDGE_SCALAR_WEIGHT ||
    (requirePositive ? v <= 0 : v < 0)
  ) {
    return { ok: false, reason: `${field}: invalid scalar weight` };
  }
  return { ok: true, value: v };
}

function validateMondrianConformal(
  raw: unknown,
): { ok: true; value: MondrianConformal } | { ok: false; reason: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: "mlp.mondrianConformal: expected object" };
  }
  const featureIndex = raw.featureIndex;
  if (
    typeof featureIndex !== "number" ||
    !Number.isInteger(featureIndex) ||
    featureIndex < 0 ||
    featureIndex > EDGE_MLP_INPUT_DIM - 1
  ) {
    return { ok: false, reason: "mlp.mondrianConformal.featureIndex: invalid feature index" };
  }
  const binEdges = raw.binEdges;
  if (!Array.isArray(binEdges)) {
    return { ok: false, reason: "mlp.mondrianConformal.binEdges: expected array" };
  }
  for (let i = 0; i < binEdges.length; i++) {
    const edge = binEdges[i];
    if (!isMlpNum(edge)) {
      return { ok: false, reason: `mlp.mondrianConformal.binEdges.${i}: invalid number` };
    }
    if (i > 0 && edge < (binEdges[i - 1] as number)) {
      return {
        ok: false,
        reason: `mlp.mondrianConformal.binEdges.${i}: binEdges must be sorted ascending`,
      };
    }
  }
  const expectedOffsets = binEdges.length + 1;
  const lower = validateMlpVector(
    raw.lowerOffsetsCm,
    "mlp.mondrianConformal.lowerOffsetsCm",
    expectedOffsets,
    {
      lengthMessage: `lowerOffsetsCm must have binEdges.length + 1 (${expectedOffsets}) entries, got ${Array.isArray(raw.lowerOffsetsCm) ? raw.lowerOffsetsCm.length : 0}`,
    },
  );
  if (!lower.ok) return lower;
  const upper = validateMlpVector(
    raw.upperOffsetsCm,
    "mlp.mondrianConformal.upperOffsetsCm",
    expectedOffsets,
    {
      lengthMessage: `upperOffsetsCm must have binEdges.length + 1 (${expectedOffsets}) entries, got ${Array.isArray(raw.upperOffsetsCm) ? raw.upperOffsetsCm.length : 0}`,
    },
  );
  if (!upper.ok) return upper;

  let binCounts: number[] | undefined;
  if (raw.binCounts !== undefined) {
    if (!Array.isArray(raw.binCounts)) {
      return { ok: false, reason: "mlp.mondrianConformal.binCounts: expected array" };
    }
    for (let i = 0; i < raw.binCounts.length; i++) {
      const c = raw.binCounts[i];
      if (typeof c !== "number" || !Number.isInteger(c) || c < 0) {
        return { ok: false, reason: `mlp.mondrianConformal.binCounts.${i}: expected non-negative integer` };
      }
    }
    binCounts = raw.binCounts as number[];
  }

  let alpha: number | undefined;
  if (raw.alpha !== undefined) {
    if (typeof raw.alpha !== "number" || !Number.isFinite(raw.alpha) || raw.alpha <= 0 || raw.alpha > 1) {
      return { ok: false, reason: "mlp.mondrianConformal.alpha: expected number in (0, 1]" };
    }
    alpha = raw.alpha;
  }

  return {
    ok: true,
    value: {
      featureIndex,
      binEdges: binEdges as number[],
      lowerOffsetsCm: lower.vec,
      upperOffsetsCm: upper.vec,
      ...(binCounts !== undefined ? { binCounts } : {}),
      ...(alpha !== undefined ? { alpha } : {}),
    },
  };
}

function validateQuantileMlp(
  raw: unknown,
): { ok: true; value: QuantileMlpWeights } | { ok: false; reason: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: "mlp: expected object" };
  }
  const inputMean = validateMlpVector(raw.inputMean, "mlp.inputMean", EDGE_MLP_INPUT_DIM);
  if (!inputMean.ok) return inputMean;
  const inputStd = validateMlpVector(raw.inputStd, "mlp.inputStd", EDGE_MLP_INPUT_DIM, {
    nonNegative: true,
  });
  if (!inputStd.ok) return inputStd;
  const conformalOffsetCm = raw.conformalOffsetCm;
  if (!isMlpNum(conformalOffsetCm)) {
    return { ok: false, reason: "mlp.conformalOffsetCm: invalid number" };
  }
  let mondrianConformal: MondrianConformal | undefined;
  if (raw.mondrianConformal !== undefined) {
    const parsedMondrian = validateMondrianConformal(raw.mondrianConformal);
    if (!parsedMondrian.ok) return parsedMondrian;
    mondrianConformal = parsedMondrian.value;
  }

  const rawLayers = raw.layers;
  if (!Array.isArray(rawLayers) || rawLayers.length < 2 || rawLayers.length > MAX_EDGE_MLP_LAYERS) {
    return {
      ok: false,
      reason: `mlp.layers: expected between 2 and ${MAX_EDGE_MLP_LAYERS} layers`,
    };
  }

  const layers: QuantileMlpWeights["layers"] = new Array(rawLayers.length);
  let inDim = EDGE_MLP_INPUT_DIM;
  let params = 0;

  for (let l = 0; l < rawLayers.length; l++) {
    const layer = rawLayers[l];
    if (!isPlainRecord(layer)) {
      return { ok: false, reason: `mlp.layers.${l}: expected object` };
    }
    const weight = layer.weight;
    if (!Array.isArray(weight)) {
      return { ok: false, reason: `mlp.layers.${l}.weight: expected matrix` };
    }
    const outDim = weight.length;
    if (outDim === 0) {
      return { ok: false, reason: `mlp.layers.${l}.weight: layer has no output rows` };
    }
    params += outDim * (inDim + 1);
    if (params > MAX_EDGE_MLP_PARAMS) {
      return {
        ok: false,
        reason: `mlp.layers.${l}.weight: MLP exceeds ${MAX_EDGE_MLP_PARAMS} parameters`,
      };
    }
    for (let r = 0; r < outDim; r++) {
      const row = weight[r];
      if (!Array.isArray(row)) {
        return { ok: false, reason: `mlp.layers.${l}.weight.${r}: expected row array` };
      }
      if (row.length !== inDim) {
        return {
          ok: false,
          reason: `mlp.layers.${l}.weight: row ${r} has ${row.length} columns, expected ${inDim}`,
        };
      }
      for (let c = 0; c < inDim; c++) {
        if (!isMlpNum(row[c])) {
          return { ok: false, reason: `mlp.layers.${l}.weight.${r}.${c}: invalid number` };
        }
      }
    }

    const bias = validateMlpVector(layer.bias, `mlp.layers.${l}.bias`, outDim, {
      lengthMessage: `bias has ${Array.isArray(layer.bias) ? layer.bias.length : 0} entries, expected ${outDim}`,
    });
    if (!bias.ok) return bias;

    let lnWeight: number[] | undefined;
    if (layer.lnWeight !== undefined) {
      const parsedLnW = validateMlpVector(layer.lnWeight, `mlp.layers.${l}.lnWeight`, outDim, {
        lengthMessage: `lnWeight has ${Array.isArray(layer.lnWeight) ? layer.lnWeight.length : 0} entries, expected ${outDim}`,
      });
      if (!parsedLnW.ok) return parsedLnW;
      lnWeight = parsedLnW.vec;
    }

    let lnBias: number[] | undefined;
    if (layer.lnBias !== undefined) {
      const parsedLnB = validateMlpVector(layer.lnBias, `mlp.layers.${l}.lnBias`, outDim, {
        lengthMessage: `lnBias has ${Array.isArray(layer.lnBias) ? layer.lnBias.length : 0} entries, expected ${outDim}`,
      });
      if (!parsedLnB.ok) return parsedLnB;
      lnBias = parsedLnB.vec;
    }

    layers[l] = {
      weight: weight as number[][],
      bias: bias.vec,
      ...(lnWeight !== undefined ? { lnWeight } : {}),
      ...(lnBias !== undefined ? { lnBias } : {}),
    };
    inDim = outDim;
  }

  if (inDim !== EDGE_MLP_OUTPUT_DIM) {
    return {
      ok: false,
      reason: `mlp.layers.${rawLayers.length - 1}.weight: final layer has ${inDim} outputs, expected ${EDGE_MLP_OUTPUT_DIM}`,
    };
  }

  return {
    ok: true,
    value: {
      inputMean: inputMean.vec,
      inputStd: inputStd.vec,
      conformalOffsetCm,
      ...(mondrianConformal !== undefined ? { mondrianConformal } : {}),
      layers,
    },
  };
}

/**
 * Runtime type guard validating an unknown payload against `CirqueEdgeModelWeights`.
 */
export function isCirqueEdgeModelWeights(value: unknown): value is CirqueEdgeModelWeights {
  return parseCirqueEdgeModelWeights(value).ok;
}

export type EdgeModelParseResult =
  | { ok: true; weights: CirqueEdgeModelWeights }
  | { ok: false; reason: string };

/**
 * Validates an unknown payload directly (avoiding per-float Zod overhead across ~12k-25k MLP
 * entries) and, on rejection, reports the first failing path
 * (`mlp.layers.1.weight: row 3 has 12 columns, expected 128`) for the load log.
 */
export function parseCirqueEdgeModelWeights(value: unknown): EdgeModelParseResult {
  if (!isPlainRecord(value)) {
    return { ok: false, reason: "(root): expected object" };
  }
  const version = value.version;
  if (typeof version !== "string" || version.length === 0 || version.length > MAX_EDGE_VERSION_LENGTH) {
    return { ok: false, reason: "version: expected non-empty string" };
  }

  const sweBiasSlope = validateScalarWeight(value, "sweBiasSlope", true);
  if (!sweBiasSlope.ok) return sweBiasSlope;
  const sweSpreadScale = validateScalarWeight(value, "sweSpreadScale", true);
  if (!sweSpreadScale.ok) return sweSpreadScale;
  const slrBase = validateScalarWeight(value, "slrBase", true);
  if (!slrBase.ok) return slrBase;
  const slrDgzBoost = validateScalarWeight(value, "slrDgzBoost", false);
  if (!slrDgzBoost.ok) return slrDgzBoost;
  const slrWindPenalty = validateScalarWeight(value, "slrWindPenalty", false);
  if (!slrWindPenalty.ok) return slrWindPenalty;
  const slrLakeEffectBoost = validateScalarWeight(value, "slrLakeEffectBoost", false);
  if (!slrLakeEffectBoost.ok) return slrLakeEffectBoost;
  const windwardOrographicGain = validateScalarWeight(value, "windwardOrographicGain", false);
  if (!windwardOrographicGain.ok) return windwardOrographicGain;

  const sweFeatures = value.sweFeatures;
  if (sweFeatures !== undefined) {
    if (!Array.isArray(sweFeatures)) {
      return { ok: false, reason: "sweFeatures: expected string array" };
    }
    if (sweFeatures.length !== EDGE_MLP_FEATURE_NAMES.length) {
      return {
        ok: false,
        reason: `sweFeatures: sweFeatures has ${sweFeatures.length} names, expected ${EDGE_MLP_FEATURE_NAMES.length}`,
      };
    }
    for (let i = 0; i < EDGE_MLP_FEATURE_NAMES.length; i++) {
      const name = sweFeatures[i];
      if (typeof name !== "string") {
        return { ok: false, reason: `sweFeatures.${i}: expected string` };
      }
      if (name !== EDGE_MLP_FEATURE_NAMES[i]) {
        return {
          ok: false,
          reason: `sweFeatures.${i}: feature ${i} is "${name.slice(0, 64)}", expected "${EDGE_MLP_FEATURE_NAMES[i]}"`,
        };
      }
    }
  }

  let mlp: QuantileMlpWeights | undefined;
  if (value.mlp !== undefined) {
    const parsedMlp = validateQuantileMlp(value.mlp);
    if (!parsedMlp.ok) return parsedMlp;
    mlp = parsedMlp.value;
  }

  return {
    ok: true,
    weights: {
      version,
      sweBiasSlope: sweBiasSlope.value,
      sweSpreadScale: sweSpreadScale.value,
      slrBase: slrBase.value,
      slrDgzBoost: slrDgzBoost.value,
      slrWindPenalty: slrWindPenalty.value,
      slrLakeEffectBoost: slrLakeEffectBoost.value,
      windwardOrographicGain: windwardOrographicGain.value,
      ...(mlp !== undefined ? { mlp } : {}),
    },
  };
}

export interface CirqueEdgeModelInput {
  precipMm: number;
  precipSpreadMm?: number;
  tempC: number;
  temp700mbC?: number;
  rhPct?: number;
  windKph?: number;
  windDirDeg?: number;
  aspectDeg?: number;
  slopeDeg?: number;
  elevationM?: number;
  horizonHours?: number;
  dgzProximity?: number;
  lakeEffectIndex?: number | boolean;
  snowFraction?: number;
}

export interface CirqueEdgeModelOutput {
  sweP10Mm: number;
  sweP50Mm: number;
  sweP90Mm: number;
  slrP50: number;
  snowP10Cm: number;
  snowP50Cm: number;
  snowP90Cm: number;
}

/** Why a weights object at an R2 key was not used. `missing` is the only non-anomalous one. */
export type EdgeModelLoadFailure = "missing" | "oversized" | "unreadable" | "invalid";

type EdgeModelLoadResult =
  | { weights: CirqueEdgeModelWeights }
  | { weights: null; failure: EdgeModelLoadFailure; detail?: string };

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

function warnEdgeModel(event: string, fields: Record<string, unknown>): void {
  console.warn(`[edge-ml] ${event} ${JSON.stringify(fields)}`);
}

interface EtagCachedEdgeModel {
  etag: string;
  weights: CirqueEdgeModelWeights;
}

let inFlightEdgeModelReads = perRequest(() => new WeakMap<
  ObjectBucketLike,
  Map<string, Promise<EdgeModelLoadResult>>
>());
let etagValidatedEdgeModels = new WeakMap<
  ObjectBucketLike,
  Map<string, EtagCachedEdgeModel>
>();

/** Clears isolate-local R2 edge-model coalescing and ETag-validated caches. */
export function clearEdgeModelCaches(): void {
  inFlightEdgeModelReads = perRequest(() => new WeakMap());
  etagValidatedEdgeModels = new WeakMap();
}

function getBucketMap<T>(
  store: WeakMap<ObjectBucketLike, Map<string, T>>,
  bucket: ObjectBucketLike,
): Map<string, T> {
  let map = store.get(bucket);
  if (!map) {
    map = new Map();
    store.set(bucket, map);
  }
  return map;
}

function extractObjectEtag(obj: ObjectBucketObjectLike): string | null {
  if (typeof obj.etag === "string" && obj.etag.length > 0) return obj.etag;
  if (typeof obj.httpEtag === "string" && obj.httpEtag.length > 0) return obj.httpEtag;
  return null;
}

/**
 * Reads and validates one weights object. Never throws: every failure is returned with a
 * reason, and everything except a plain missing key is logged, so a corrupt upload that
 * silently demotes the forecast to an older model or to physics leaves a trace.
 *
 * Concurrent loads for the same `(bucket, key)` coalesce into a single R2 read and parse,
 * and objects carrying a matching R2 `etag`/`httpEtag` reuse the previously validated weights
 * (preserving the compiled Float64Array MLP cache without re-running Zod over ~12k floats).
 */
async function readEdgeModelByKey(
  bucket: ObjectBucketLike | undefined,
  key: string,
): Promise<EdgeModelLoadResult> {
  if (!bucket) {
    return { weights: null, failure: "missing" };
  }

  const bucketInFlight = getBucketMap(inFlightEdgeModelReads(), bucket);
  const existingFlight = bucketInFlight.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const loadPromise = (async (): Promise<EdgeModelLoadResult> => {
    const etagCache = getBucketMap(etagValidatedEdgeModels, bucket);
    const cached = etagCache.get(key);
    let failure: EdgeModelLoadFailure = "unreadable";
    let detail: string;
    try {
      const obj = cached
        ? await bucket.get(key, { onlyIf: { etagDoesNotMatch: cached.etag } })
        : await bucket.get(key);
      if (!obj) {
        etagCache.delete(key);
        return { weights: null, failure: "missing" };
      }
      if (typeof obj.size === "number" && obj.size > MAX_EDGE_MODEL_BYTES) {
        await obj.body?.cancel?.().catch(() => {});
        etagCache.delete(key);
        failure = "oversized";
        detail = `${obj.size} bytes exceeds ${MAX_EDGE_MODEL_BYTES}`;
      } else {
        const rawEtag = extractObjectEtag(obj);
        if (cached && (typeof obj.json !== "function" || (rawEtag !== null && cached.etag === rawEtag))) {
          await obj.body?.cancel?.().catch(() => {});
          return { weights: cached.weights };
        }
        if (typeof obj.json !== "function") {
          etagCache.delete(key);
          failure = "unreadable";
          detail = "object body unavailable";
        } else {
          const parsed = parseCirqueEdgeModelWeights(await obj.json());
          if (parsed.ok) {
            if (rawEtag) {
              etagCache.set(key, { etag: rawEtag, weights: parsed.weights });
            } else {
              etagCache.delete(key);
            }
            return { weights: parsed.weights };
          }
          etagCache.delete(key);
          failure = "invalid";
          detail = parsed.reason;
        }
      }
    } catch (error) {
      detail = describeError(error);
    }
    warnEdgeModel("rejected weights", { key, failure, detail });
    return { weights: null, failure, detail };
  })().finally(() => {
    if (bucketInFlight.get(key) === loadPromise) {
      bucketInFlight.delete(key);
    }
  });

  bucketInFlight.set(key, loadPromise);
  return loadPromise;
}

/** Reads shared by the fallback chains of one load, so no key is fetched or logged twice. */
type EdgeModelReads = Map<string, Promise<EdgeModelLoadResult>>;

function loadEdgeModelByKey(
  bucket: ObjectBucketLike | undefined,
  key: string,
  reads?: EdgeModelReads,
): Promise<EdgeModelLoadResult> {
  const pending = reads?.get(key) ?? readEdgeModelByKey(bucket, key);
  reads?.set(key, pending);
  return pending;
}

/**
 * Loads `CirqueEdgeModelWeights` from R2 with safe fallback to `DEFAULT_CIRQUE_EDGE_MODEL`.
 */
export async function loadCirqueEdgeModel(
  bucket?: ObjectBucketLike,
  key: string = CIRQUE_CONUS_MODEL_R2_KEY,
): Promise<CirqueEdgeModelWeights> {
  return (await loadEdgeModelByKey(bucket, key)).weights ?? DEFAULT_CIRQUE_EDGE_MODEL;
}

/**
 * Loads regional Cirque Edge weights (`cirque-3.x-conus` for US, `cirque-3.2-global-residual`
 * outside US) with safe fallback through legacy R2 keys and `DEFAULT_CIRQUE_EDGE_MODEL`.
 * Any result other than the primary key is logged with the reason the primary was skipped.
 */
export async function loadEdgeModelForCountry(
  bucket: ObjectBucketLike | undefined,
  country: string,
  horizonHours = 24,
): Promise<CirqueEdgeModelWeights> {
  return loadEdgeModelChain(bucket, country, horizonHours);
}

const CONUS_MH_CANDIDATE_KEYS: readonly string[] = [
  CIRQUE_CONUS_MH_MODEL_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_CONUS_V20_MODEL_R2_KEY,
  EDGE_MODEL_V5_R2_KEY,
  EDGE_MODEL_V4_R2_KEY,
  EDGE_MODEL_V3_R2_KEY,
];

const CONUS_SHORT_CANDIDATE_KEYS: readonly string[] = [
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_CONUS_V20_MODEL_R2_KEY,
  EDGE_MODEL_V5_R2_KEY,
  EDGE_MODEL_V4_R2_KEY,
  EDGE_MODEL_V3_R2_KEY,
];

const GLOBAL_CANDIDATE_KEYS: readonly string[] = [
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V30_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V23_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V22_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V21_MODEL_R2_KEY,
  CIRQUE_GLOBAL_V20_MODEL_R2_KEY,
  EDGE_MODEL_GLOBAL_V7_R2_KEY,
  EDGE_MODEL_GLOBAL_V6_R2_KEY,
  EDGE_MODEL_GLOBAL_V5_R2_KEY,
  EDGE_MODEL_GLOBAL_V4_R2_KEY,
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_CONUS_V24_MODEL_R2_KEY,
  CIRQUE_CONUS_V20_MODEL_R2_KEY,
  EDGE_MODEL_V5_R2_KEY,
  EDGE_MODEL_V4_R2_KEY,
  EDGE_MODEL_V3_R2_KEY,
];

async function loadEdgeModelChain(
  bucket: ObjectBucketLike | undefined,
  country: string,
  horizonHours: number,
  reads?: EdgeModelReads,
): Promise<CirqueEdgeModelWeights> {
  const primaryKey = selectEdgeModelKey(country, horizonHours);
  const candidateKeys =
    primaryKey === CIRQUE_CONUS_MH_MODEL_R2_KEY
      ? CONUS_MH_CANDIDATE_KEYS
      : primaryKey === CIRQUE_CONUS_MODEL_R2_KEY
        ? CONUS_SHORT_CANDIDATE_KEYS
        : GLOBAL_CANDIDATE_KEYS;
  let primaryFailure: EdgeModelLoadFailure = "missing";
  for (const key of candidateKeys) {
    const result = await loadEdgeModelByKey(bucket, key, reads);
    if (result.weights) {
      if (key !== primaryKey) {
        warnEdgeModel("primary weights unavailable, using older model", {
          primaryKey,
          primaryFailure,
          usedKey: key,
          usedVersion: result.weights.version,
        });
      }
      return result.weights;
    }
    if (key === primaryKey) {
      primaryFailure = result.failure;
    }
  }
  if (bucket) {
    warnEdgeModel("no usable weights, using physics prior", {
      primaryKey,
      primaryFailure,
      usedVersion: DEFAULT_CIRQUE_EDGE_MODEL.version,
    });
  }
  return DEFAULT_CIRQUE_EDGE_MODEL;
}

export interface RegionalEdgeModels {
  shortHorizon: CirqueEdgeModelWeights;
  multiHorizon: CirqueEdgeModelWeights;
}

/**
 * Loads both short-horizon (24h) and multi-horizon (48h+) Cirque Edge weights
 * for a resort country, avoiding duplicate R2 lookups when both resolve to the same key.
 */
export async function loadEdgeModelsForCountry(
  bucket: ObjectBucketLike | undefined,
  country: string,
): Promise<RegionalEdgeModels> {
  if (!bucket) {
    return {
      shortHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
      multiHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
    };
  }
  const shortKey = selectEdgeModelKey(country, 24);
  const mhKey = selectEdgeModelKey(country, 48);
  if (shortKey === mhKey) {
    const model = await loadEdgeModelForCountry(bucket, country, 24);
    return { shortHorizon: model, multiHorizon: model };
  }
  // The 48h chain falls back through every key of the 24h chain: share the reads.
  const reads: EdgeModelReads = new Map();
  const [shortHorizon, multiHorizon] = await Promise.all([
    loadEdgeModelChain(bucket, country, 24, reads),
    loadEdgeModelChain(bucket, country, 48, reads),
  ]);
  return { shortHorizon, multiHorizon };
}

const GELU_SQRT_2_OVER_PI = Math.sqrt(2 / Math.PI);

function softplus(x: number): number {
  return x > 20 ? x : Math.log1p(Math.exp(x));
}

function gelu(x: number): number {
  return 0.5 * x * (1 + Math.tanh(GELU_SQRT_2_OVER_PI * (x + 0.044715 * x * x * x)));
}

function layerNorm(vec: number[], weight?: number[], bias?: number[]): number[] {
  const n = vec.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vec[i]!;
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = vec[i]! - mean;
    sq += d * d;
  }
  const invStd = 1 / Math.sqrt(sq / n + 1e-5);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const norm = (vec[i]! - mean) * invStd;
    out[i] = norm * (weight?.[i] ?? 1) + (bias?.[i] ?? 0);
  }
  return out;
}

interface CompiledMlpLayer {
  inDim: number;
  outDim: number;
  weights: Float64Array;
  bias: Float64Array;
  lnWeight: Float64Array | null;
  lnBias: Float64Array | null;
}

interface CompiledQuantileMlp {
  inputDim: number;
  inputMean: Float64Array;
  inputStdClamped: Float64Array;
  pinMask: Uint8Array;
  layers: CompiledMlpLayer[];
  bufA: Float64Array;
  bufB: Float64Array;
}

const compiledMlpCache = new WeakMap<QuantileMlpWeights, CompiledQuantileMlp | null>();

function compileQuantileMlp(mlp: QuantileMlpWeights): CompiledQuantileMlp | null {
  const cached = compiledMlpCache.get(mlp);
  if (cached !== undefined) {
    return cached;
  }

  const inputDim = mlp.inputMean.length;
  if (inputDim === 0 || mlp.inputStd.length !== inputDim || mlp.layers.length === 0) {
    compiledMlpCache.set(mlp, null);
    return null;
  }

  const inputMean = new Float64Array(inputDim);
  const inputStdClamped = new Float64Array(inputDim);
  const pinMask = new Uint8Array(inputDim);
  for (let i = 0; i < inputDim; i++) {
    inputMean[i] = mlp.inputMean[i]!;
    const std = mlp.inputStd[i]!;
    inputStdClamped[i] = Math.max(1e-6, std);
    pinMask[i] = std <= EDGE_MLP_DEGENERATE_STD ? 1 : 0;
  }

  const layers: CompiledMlpLayer[] = [];
  let maxWidth = inputDim;
  let prevDim = inputDim;

  for (let l = 0; l < mlp.layers.length; l++) {
    const layer = mlp.layers[l]!;
    const outDim = layer.weight.length;
    if (outDim === 0 || layer.bias.length !== outDim) {
      compiledMlpCache.set(mlp, null);
      return null;
    }

    const weights = new Float64Array(outDim * prevDim);
    for (let r = 0; r < outDim; r++) {
      const row = layer.weight[r]!;
      if (row.length !== prevDim) {
        compiledMlpCache.set(mlp, null);
        return null;
      }
      const offset = r * prevDim;
      for (let c = 0; c < prevDim; c++) {
        weights[offset + c] = row[c]!;
      }
    }

    const bias = new Float64Array(outDim);
    for (let r = 0; r < outDim; r++) {
      bias[r] = layer.bias[r]!;
    }

    let lnWeight: Float64Array | null = null;
    if (layer.lnWeight !== undefined) {
      if (layer.lnWeight.length !== outDim) {
        compiledMlpCache.set(mlp, null);
        return null;
      }
      lnWeight = new Float64Array(outDim);
      for (let r = 0; r < outDim; r++) lnWeight[r] = layer.lnWeight[r]!;
    }

    let lnBias: Float64Array | null = null;
    if (layer.lnBias !== undefined) {
      if (layer.lnBias.length !== outDim) {
        compiledMlpCache.set(mlp, null);
        return null;
      }
      lnBias = new Float64Array(outDim);
      for (let r = 0; r < outDim; r++) lnBias[r] = layer.lnBias[r]!;
    }

    layers.push({ inDim: prevDim, outDim, weights, bias, lnWeight, lnBias });
    if (outDim > maxWidth) maxWidth = outDim;
    prevDim = outDim;
  }

  const compiled: CompiledQuantileMlp = {
    inputDim,
    inputMean,
    inputStdClamped,
    pinMask,
    layers,
    bufA: new Float64Array(maxWidth),
    bufB: new Float64Array(maxWidth),
  };
  compiledMlpCache.set(mlp, compiled);
  return compiled;
}

function finalizeQuantileMlpOutput(
  out0: number,
  out1: number,
  out2: number,
  features: readonly number[] | Float64Array,
  mlp: QuantileMlpWeights,
): { p10Cm: number; p50Cm: number; p90Cm: number } {
  const q10 = softplus(out0);
  const q50 = q10 + softplus(out1);
  const q90 = q50 + softplus(out2);
  let lowerOffset = mlp.conformalOffsetCm;
  let upperOffset = mlp.conformalOffsetCm;
  if (mlp.mondrianConformal) {
    const cond = features[mlp.mondrianConformal.featureIndex] ?? 0;
    let bin = 0;
    for (const edge of mlp.mondrianConformal.binEdges) {
      if (cond >= edge) bin += 1;
      else break;
    }
    const maxBin =
      Math.min(
        mlp.mondrianConformal.lowerOffsetsCm.length,
        mlp.mondrianConformal.upperOffsetsCm.length,
      ) - 1;
    const clampedBin = Math.max(0, Math.min(maxBin, bin));
    lowerOffset = mlp.mondrianConformal.lowerOffsetsCm[clampedBin] ?? lowerOffset;
    upperOffset = mlp.mondrianConformal.upperOffsetsCm[clampedBin] ?? upperOffset;
  }
  const p50Cm = roundTo(Math.max(0, q50), 2);
  const p10Cm = roundTo(clamp(q10 - lowerOffset, 0, p50Cm), 2);
  const p90Cm = roundTo(Math.max(p50Cm, q90 + upperOffset), 2);
  return { p10Cm, p50Cm, p90Cm };
}

function evaluateCompiledQuantileMlp(
  features: readonly number[] | Float64Array,
  mlp: QuantileMlpWeights,
  compiled: CompiledQuantileMlp,
): { p10Cm: number; p50Cm: number; p90Cm: number } {
  let src = compiled.bufA;
  let dst = compiled.bufB;
  const { inputDim, inputMean, inputStdClamped, layers } = compiled;
  for (let i = 0; i < inputDim; i++) {
    src[i] = (features[i]! - inputMean[i]!) / inputStdClamped[i]!;
  }

  const lastLayerIdx = layers.length - 1;
  for (let l = 0; l <= lastLayerIdx; l++) {
    const { inDim, outDim, weights, bias, lnWeight, lnBias } = layers[l]!;
    for (let r = 0; r < outDim; r++) {
      const offset = r * inDim;
      let acc = bias[r]!;
      for (let c = 0; c < inDim; c++) {
        acc += weights[offset + c]! * src[c]!;
      }
      dst[r] = acc;
    }

    if (l < lastLayerIdx) {
      let sum = 0;
      for (let i = 0; i < outDim; i++) sum += dst[i]!;
      const mean = sum / outDim;
      let sq = 0;
      for (let i = 0; i < outDim; i++) {
        const d = dst[i]! - mean;
        sq += d * d;
      }
      const invStd = 1 / Math.sqrt(sq / outDim + 1e-5);
      if (lnWeight !== null && lnBias !== null) {
        for (let i = 0; i < outDim; i++) {
          const affine = (dst[i]! - mean) * invStd * lnWeight[i]! + lnBias[i]!;
          dst[i] =
            0.5 *
            affine *
            (1 + Math.tanh(GELU_SQRT_2_OVER_PI * (affine + 0.044715 * affine * affine * affine)));
        }
      } else if (lnWeight === null && lnBias === null) {
        for (let i = 0; i < outDim; i++) {
          const affine = (dst[i]! - mean) * invStd;
          dst[i] =
            0.5 *
            affine *
            (1 + Math.tanh(GELU_SQRT_2_OVER_PI * (affine + 0.044715 * affine * affine * affine)));
        }
      } else {
        for (let i = 0; i < outDim; i++) {
          const norm = (dst[i]! - mean) * invStd;
          const affine = norm * (lnWeight ? lnWeight[i]! : 1) + (lnBias ? lnBias[i]! : 0);
          dst[i] =
            0.5 *
            affine *
            (1 + Math.tanh(GELU_SQRT_2_OVER_PI * (affine + 0.044715 * affine * affine * affine)));
        }
      }
    }

    const prevSrc = src;
    src = dst;
    dst = prevSrc;
  }

  const outDim = layers[lastLayerIdx]!.outDim;
  return finalizeQuantileMlpOutput(
    outDim > 0 ? src[0]! : 0,
    outDim > 1 ? src[1]! : 0,
    outDim > 2 ? src[2]! : 0,
    features,
    mlp,
  );
}

/**
 * Pure-TypeScript forward pass for the calibrated monotonic PyTorch Quantile MLP.
 * Uses a lazily compiled contiguous Float64Array layout with reusable scratch buffers
 * and fused in-place LayerNorm + GELU for zero-allocation Worker inference.
 */
export function evaluateQuantileMlp(
  features: readonly number[] | Float64Array,
  mlp: QuantileMlpWeights,
): { p10Cm: number; p50Cm: number; p90Cm: number } {
  const compiled = compileQuantileMlp(mlp);
  if (compiled && features.length === compiled.inputDim) {
    return evaluateCompiledQuantileMlp(features, mlp, compiled);
  }

  let x = Array.from(
    features,
    (v, i) => (v - mlp.inputMean[i]!) / Math.max(1e-6, mlp.inputStd[i]!),
  );
  for (let l = 0; l < mlp.layers.length; l++) {
    const layer = mlp.layers[l]!;
    const out = new Array<number>(layer.bias.length);
    for (let r = 0; r < layer.weight.length; r++) {
      const row = layer.weight[r]!;
      let acc = layer.bias[r]!;
      for (let c = 0; c < row.length; c++) acc += row[c]! * x[c]!;
      out[r] = acc;
    }
    if (l < mlp.layers.length - 1) {
      const normed = layerNorm(out, layer.lnWeight, layer.lnBias);
      x = normed.map(gelu);
    } else {
      x = out;
    }
  }

  return finalizeQuantileMlpOutput(x[0] ?? 0, x[1] ?? 0, x[2] ?? 0, features, mlp);
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

// Physical ceilings on serving inputs. They are far outside anything a forecast can contain
// and exist only so a finite-but-absurd upstream value (1e308) cannot overflow to Infinity.
const MAX_INPUT_PRECIP_MM = 10_000;
const MAX_INPUT_ABS_TEMP_C = 150;
const MAX_INPUT_WIND_KPH = 1_000;
const MAX_INPUT_ABS_ELEVATION_M = 20_000;

/** Cosine of the wind-to-aspect angle; bearings are reduced first so huge values stay finite. */
function windwardAlignment(windDirDeg: number, aspectDeg: number): number {
  return Math.cos((((windDirDeg % 360) - (aspectDeg % 360)) * Math.PI) / 180);
}

/**
 * Replaces features whose exported std marks them constant in training with the training
 * mean (z-score 0, exactly what the network saw for every training row) in-place.
 */
function pinUntrainedFeaturesInPlace(
  features: Float64Array,
  mlp: QuantileMlpWeights,
  compiled: CompiledQuantileMlp | null,
): void {
  if (compiled && compiled.inputDim === features.length) {
    const { pinMask, inputMean } = compiled;
    for (let i = 0; i < features.length; i++) {
      if (pinMask[i]) {
        features[i] = inputMean[i]!;
      }
    }
    return;
  }
  for (let i = 0; i < features.length; i++) {
    if ((mlp.inputStd[i] ?? 1) <= EDGE_MLP_DEGENERATE_STD) {
      features[i] = mlp.inputMean[i] ?? features[i]!;
    }
  }
}

const SCRATCH_MLP_INPUT = new Float64Array(EDGE_MLP_INPUT_DIM);

const nonFiniteMlpReported = new WeakSet<object>();

/**
 * Evaluates calibrated SWE quantiles, snow-to-liquid ratio, and monotonic snow quantiles
 * in pure TypeScript for sub-5ms Cloudflare Worker execution.
 */
export function evaluateCirqueEdgeModel(
  input: CirqueEdgeModelInput,
  weights: CirqueEdgeModelWeights = DEFAULT_CIRQUE_EDGE_MODEL,
): CirqueEdgeModelOutput {
  const rawPrecipMm = clamp(finiteOr(input.precipMm, 0), 0, MAX_INPUT_PRECIP_MM);
  const tempC = clamp(finiteOr(input.tempC, 0), -MAX_INPUT_ABS_TEMP_C, MAX_INPUT_ABS_TEMP_C);
  const rhPct = clamp(finiteOr(input.rhPct, 80), 10, 100);
  const windKph = clamp(finiteOr(input.windKph, 15), 0, MAX_INPUT_WIND_KPH);
  const elevationM = clamp(
    finiteOr(input.elevationM, 2500),
    -MAX_INPUT_ABS_ELEVATION_M,
    MAX_INPUT_ABS_ELEVATION_M,
  );
  const horizonHours = Math.max(1, finiteOr(input.horizonHours, 24));
  const spreadMm = clamp(finiteOr(input.precipSpreadMm, 0), 0, MAX_INPUT_PRECIP_MM);

  let windwardFactor = 1.0;
  if (
    input.windDirDeg !== undefined &&
    input.aspectDeg !== undefined &&
    Number.isFinite(input.windDirDeg) &&
    Number.isFinite(input.aspectDeg)
  ) {
    const alignment = windwardAlignment(input.windDirDeg, input.aspectDeg);
    windwardFactor = 1 + weights.windwardOrographicGain * Math.max(0, alignment);
  }

  const sweP50Mm = roundTo(Math.max(0, rawPrecipMm * weights.sweBiasSlope * windwardFactor), 3);

  let sweP10Mm = 0;
  let sweP90Mm = 0;
  if (sweP50Mm > 0) {
    const horizonInflation = 1 + 0.1 * Math.min(5, Math.max(0, (horizonHours - 24) / 24));
    const minRelSigma = sweP50Mm * 0.18;
    const modelSigma = spreadMm * weights.sweSpreadScale * horizonInflation;
    const sigmaMm = Math.max(minRelSigma, modelSigma);

    sweP10Mm = roundTo(Math.max(0, Math.min(sweP50Mm, sweP50Mm - QUANTILE_Z90 * sigmaMm)), 3);
    sweP90Mm = roundTo(Math.max(sweP50Mm, sweP50Mm + QUANTILE_Z90 * sigmaMm), 3);
  }

  const snowFraction =
    input.snowFraction !== undefined && Number.isFinite(input.snowFraction)
      ? clamp(input.snowFraction, 0, 1)
      : computeSnowFraction(computeWetBulbTempC(tempC, rhPct));

  if (sweP50Mm <= 0 || snowFraction <= 0.05) {
    return {
      sweP10Mm,
      sweP50Mm,
      sweP90Mm,
      slrP50: 0,
      snowP10Cm: 0,
      snowP50Cm: 0,
      snowP90Cm: 0,
    };
  }

  const moistureFactor = clamp((rhPct - 55) / 35, 0.2, 1.0);
  const dgzProximity =
    input.dgzProximity !== undefined && Number.isFinite(input.dgzProximity)
      ? clamp(input.dgzProximity, 0, 1)
      : Math.exp(-(((tempC + 14.0) / 4.5) ** 2)) * moistureFactor;

  const lakeFactor =
    typeof input.lakeEffectIndex === "boolean"
      ? input.lakeEffectIndex
        ? 1
        : 0
      : clamp(finiteOr(input.lakeEffectIndex, 0), 0, 1);

  const windCompaction = Math.max(0, windKph - 18.0) * (1 + Math.max(0, -tempC) / 20);
  const coldAdj = -0.1 * Math.min(0, Math.max(-18, tempC));
  const elevAdj = 0.45 * (elevationM / 1000 - 2.0);

  const rawSlr =
    weights.slrBase +
    weights.slrDgzBoost * dgzProximity +
    weights.slrLakeEffectBoost * lakeFactor +
    coldAdj +
    elevAdj -
    weights.slrWindPenalty * windCompaction;

  const slrP50 = roundTo(clamp(rawSlr * (0.45 + 0.55 * snowFraction), 4.0, 24.0), 2);

  if (weights.mlp) {
    const p10Swe = Math.max(0, rawPrecipMm - 0.8 * spreadMm);
    const p90Swe = rawPrecipMm + 0.9 * spreadMm;
    const aspectRad = (((finiteOr(input.aspectDeg, 330)) % 360) * Math.PI) / 180;
    const align =
      input.windDirDeg !== undefined &&
      input.aspectDeg !== undefined &&
      Number.isFinite(input.windDirDeg) &&
      Number.isFinite(input.aspectDeg)
        ? windwardAlignment(input.windDirDeg, input.aspectDeg)
        : 0.25;
    const temp700 =
      input.temp700mbC !== undefined && Number.isFinite(input.temp700mbC)
        ? clamp(input.temp700mbC, -MAX_INPUT_ABS_TEMP_C, MAX_INPUT_ABS_TEMP_C)
        : tempC - 6.2 * Math.max(0, 3.01 - elevationM / 1000);
    const elevAnom = clamp(elevationM - 2500, -250, 600);
    const slopeDeg =
      input.slopeDeg !== undefined && Number.isFinite(input.slopeDeg)
        ? clamp(input.slopeDeg, 0, 90)
        : 24;
    SCRATCH_MLP_INPUT[0] = p10Swe;
    SCRATCH_MLP_INPUT[1] = rawPrecipMm;
    SCRATCH_MLP_INPUT[2] = p90Swe;
    SCRATCH_MLP_INPUT[3] = spreadMm;
    SCRATCH_MLP_INPUT[4] = tempC;
    SCRATCH_MLP_INPUT[5] = temp700;
    SCRATCH_MLP_INPUT[6] = dgzProximity;
    SCRATCH_MLP_INPUT[7] = windKph;
    SCRATCH_MLP_INPUT[8] = align;
    SCRATCH_MLP_INPUT[9] = elevAnom;
    SCRATCH_MLP_INPUT[10] = slopeDeg;
    SCRATCH_MLP_INPUT[11] = Math.sin(aspectRad);
    SCRATCH_MLP_INPUT[12] = Math.cos(aspectRad);
    SCRATCH_MLP_INPUT[13] = lakeFactor;
    const compiledMlp = compileQuantileMlp(weights.mlp);
    pinUntrainedFeaturesInPlace(SCRATCH_MLP_INPUT, weights.mlp, compiledMlp);
    const mlpOut =
      compiledMlp && compiledMlp.inputDim === SCRATCH_MLP_INPUT.length
        ? evaluateCompiledQuantileMlp(SCRATCH_MLP_INPUT, weights.mlp, compiledMlp)
        : evaluateQuantileMlp(SCRATCH_MLP_INPUT, weights.mlp);
    // Weights that bypassed schema validation, or that overflow in the forward pass, yield
    // NaN here. `Math.max(0, NaN)` is NaN, so fall through to the scalar SWE x SLR path
    // rather than emit a non-finite snowfall quantile.
    if (
      Number.isFinite(mlpOut.p10Cm) &&
      Number.isFinite(mlpOut.p50Cm) &&
      Number.isFinite(mlpOut.p90Cm)
    ) {
      const snowP50Cm = roundTo(Math.max(0, mlpOut.p50Cm * snowFraction), 2);
      const rawP10Cm =
        rawPrecipMm < 3.0 || mlpOut.p10Cm < 1.5
          ? 0
          : roundTo(Math.max(0, Math.min(snowP50Cm, mlpOut.p10Cm * snowFraction)), 2);
      const snowP10Cm = rawP10Cm;
      const snowP90Cm = roundTo(Math.max(snowP50Cm, mlpOut.p90Cm * snowFraction), 2);
      return { sweP10Mm, sweP50Mm, sweP90Mm, slrP50, snowP10Cm, snowP50Cm, snowP90Cm };
    }
    if (!nonFiniteMlpReported.has(weights.mlp)) {
      nonFiniteMlpReported.add(weights.mlp);
      warnEdgeModel("mlp produced non-finite quantiles, using scalar SWE x SLR path", {
        version: weights.version,
      });
    }
  }

  // 1 mm SWE = 0.1 cm liquid depth * SLR * snowFraction
  const snowP50Cm = roundTo(Math.max(0, (sweP50Mm * slrP50 * snowFraction) / 10), 2);
  const snowP10Raw = (sweP10Mm * slrP50 * (1 - SLR_REL_UNCERTAINTY) * snowFraction) / 10;
  const snowP90Raw = (sweP90Mm * slrP50 * (1 + SLR_REL_UNCERTAINTY) * snowFraction) / 10;

  const snowP10Cm = roundTo(Math.max(0, Math.min(snowP50Cm, snowP10Raw)), 2);
  const snowP90Cm = roundTo(Math.max(snowP50Cm, snowP90Raw), 2);

  return {
    sweP10Mm,
    sweP50Mm,
    sweP90Mm,
    slrP50,
    snowP10Cm,
    snowP50Cm,
    snowP90Cm,
  };
}
