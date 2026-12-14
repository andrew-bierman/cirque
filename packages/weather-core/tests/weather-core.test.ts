import { describe, expect, test } from "bun:test";
import {
  CIRQUE_CONUS_MODEL_R2_KEY,
  CIRQUE_GLOBAL_MODEL_R2_KEY,
  DEFAULT_CIRQUE_EDGE_MODEL,
  computeSnowFraction,
  computeWetBulbTempC,
  evaluateCirqueEdgeModel,
  evaluateQuantileMlp,
  selectEdgeModelKey,
} from "../src";

describe("@cirque/weather-core", () => {
  test("computes alpine wet-bulb temperature and snow fraction", () => {
    const tw = computeWetBulbTempC(-6, 85);
    expect(tw).toBeLessThan(-6);
    expect(computeSnowFraction(tw)).toBeGreaterThan(0.95);
    expect(computeSnowFraction(5)).toBe(0);
  });

  test("selects Cirque-2.0 CONUS and Cirque-2.1 Global keys", () => {
    expect(selectEdgeModelKey("US")).toBe(CIRQUE_CONUS_MODEL_R2_KEY);
    expect(selectEdgeModelKey("JP")).toBe(CIRQUE_GLOBAL_MODEL_R2_KEY);
  });

  test("evaluates CirqueEdgeModel and Mondrian conformal offsets monotonically", () => {
    const out = evaluateCirqueEdgeModel({ precipMm: 18, tempC: -8, rhPct: 88, windKph: 16 }, DEFAULT_CIRQUE_EDGE_MODEL);
    expect(out.snowP10Cm).toBeLessThanOrEqual(out.snowP50Cm);
    expect(out.snowP50Cm).toBeLessThanOrEqual(out.snowP90Cm);

    const mlpOut = evaluateQuantileMlp(
      [8, 10, 35, 2, -6, -12, 0.8, 15, 0.3, 200, 24, 0, 1, 0],
      {
        inputMean: Array.from({ length: 14 }, () => 0),
        inputStd: Array.from({ length: 14 }, () => 1),
        conformalOffsetCm: 0.2,
        mondrianConformal: {
          featureIndex: 2,
          binEdges: [10, 25],
          lowerOffsetsCm: [0.1, 0.5, 1.0],
          upperOffsetsCm: [0.5, 2.0, 5.0],
        },
        layers: [
          { weight: [Array.from({ length: 14 }, () => 0.05), Array.from({ length: 14 }, () => 0.05)], bias: [0, 0] },
          { weight: [[1, 0], [0.5, 0.5], [0.2, 0.8]], bias: [1, 1.5, 2] },
        ],
      },
    );
    expect(mlpOut.p10Cm).toBeLessThanOrEqual(mlpOut.p50Cm);
    expect(mlpOut.p50Cm).toBeLessThanOrEqual(mlpOut.p90Cm);
  });
});
