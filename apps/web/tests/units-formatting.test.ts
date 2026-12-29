import { describe, expect, test } from "bun:test";
import { SnowQualitySchema } from "@cirque/contracts";
import {
  formatBiasCm,
  formatErrorCm,
  formatSignedPercent,
  formatSlr,
  formatSnow,
  formatSnowDisplayValue,
  formatSnowInterval,
  formatSwe,
  formatElevation,
  formatTemp,
  formatWind,
  getSnowQualityMeta,
  loadUnitSystem,
  saveUnitSystem,
} from "../src/lib/units";

function createStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

function createThrowingStorage(): Storage {
  const fail = () => {
    throw new Error("SecurityError: storage is disabled");
  };
  return {
    getItem: fail,
    setItem: fail,
    removeItem: fail,
    clear: fail,
    key: () => null,
    length: 0,
  } as Storage;
}

describe("snow amount precision thresholds", () => {
  test("trace amounts at or below 0.04 collapse to 0", () => {
    expect(formatSnowDisplayValue(0, "imperial")).toBe("0");
    expect(formatSnowDisplayValue(0.04, "imperial")).toBe("0");
    expect(formatSnowDisplayValue(0.04, "metric")).toBe("0");
    expect(formatSnowDisplayValue(0.06, "imperial")).toBe("0.1");
    expect(formatSnowDisplayValue(0.06, "metric")).toBe("0.1");
  });

  test("below 1 keeps one decimal in both systems", () => {
    expect(formatSnowDisplayValue(0.5, "imperial")).toBe("0.5");
    expect(formatSnowDisplayValue(0.5, "metric")).toBe("0.5");
  });

  test("imperial keeps a trimmed decimal from 1 up to 10, then rounds to whole inches", () => {
    expect(formatSnowDisplayValue(1, "imperial")).toBe("1");
    expect(formatSnowDisplayValue(2.54, "imperial")).toBe("2.5");
    expect(formatSnowDisplayValue(3, "imperial")).toBe("3");
    expect(formatSnowDisplayValue(9.94, "imperial")).toBe("9.9");
    expect(formatSnowDisplayValue(10, "imperial")).toBe("10");
    expect(formatSnowDisplayValue(10.4, "imperial")).toBe("10");
    expect(formatSnowDisplayValue(12.6, "imperial")).toBe("13");
  });

  test("metric rounds to whole centimetres from 1 upward", () => {
    expect(formatSnowDisplayValue(1, "metric")).toBe("1");
    expect(formatSnowDisplayValue(1.4, "metric")).toBe("1");
    expect(formatSnowDisplayValue(9.6, "metric")).toBe("10");
    expect(formatSnowDisplayValue(42.5, "metric")).toBe("43");
  });

  test("negative amounts are treated as no snow", () => {
    expect(formatSnowDisplayValue(-3, "imperial")).toBe("0");
    expect(formatSnow(-12, "metric")).toBe("0 cm");
  });
});

describe("formatSnow options and invalid input", () => {
  test("converts centimetres and appends the unit suffix", () => {
    expect(formatSnow(25.4, "imperial")).toBe('10"');
    expect(formatSnow(25.4, "metric")).toBe("25 cm");
    expect(formatSnow(0, "imperial")).toBe('0"');
  });

  test("decimals override bypasses the threshold rules", () => {
    expect(formatSnow(0.02, "metric", { decimals: 2 })).toBe("0.02 cm");
    expect(formatSnow(30, "metric", { decimals: 1 })).toBe("30.0 cm");
    expect(formatSnow(25.4, "imperial", { decimals: 2 })).toBe('10.00"');
    expect(formatSnow(25.4, "imperial", { decimals: 0 })).toBe('10"');
  });

  test("includeUnit: false returns the bare number", () => {
    expect(formatSnow(25.4, "imperial", { includeUnit: false })).toBe("10");
    expect(formatSnow(7.2, "metric", { includeUnit: false })).toBe("7");
    expect(formatSnow(7.25, "metric", { includeUnit: false, decimals: 1 })).toBe("7.3");
  });

  test("non-finite input renders the placeholder without a dangling unit", () => {
    expect(formatSnow(Number.NaN, "imperial")).toBe("—");
    expect(formatSnow(Number.NaN, "metric")).toBe("—");
    expect(formatSnow(Number.POSITIVE_INFINITY, "metric")).toBe("—");
    expect(formatSnow(Number.NaN, "metric", { decimals: 1 })).toBe("—");
    expect(formatSnow(Number.NaN, "imperial", { includeUnit: false })).toBe("—");
    expect(formatSnowDisplayValue(Number.NaN, "imperial")).toBe("—");
  });

  test("never renders negative zero", () => {
    expect(formatSnow(-0.01, "metric", { decimals: 1 })).toBe("0.0 cm");
    expect(formatSnow(-0.01, "imperial", { decimals: 1 })).toBe('0.0"');
    expect(formatSnow(-0, "metric", { decimals: 2 })).toBe("0.00 cm");
    // A real negative is preserved when the caller asks for explicit decimals.
    expect(formatSnow(-2.5, "metric", { decimals: 1 })).toBe("-2.5 cm");
  });

  test("formatSnowInterval collapses to the placeholder when either bound is missing", () => {
    expect(formatSnowInterval({ p10Cm: 5, p50Cm: 10, p90Cm: 20 }, "metric")).toBe("5–20 cm");
    expect(formatSnowInterval({ p10Cm: Number.NaN, p50Cm: 10, p90Cm: 20 }, "metric")).toBe("—");
    expect(formatSnowInterval({ p10Cm: 5, p50Cm: 10, p90Cm: Number.NaN }, "imperial")).toBe("—");
  });
});

describe("formatSwe", () => {
  test("formats inches to one decimal and millimetres as integers", () => {
    expect(formatSwe(25.4, "imperial")).toBe("1.0 in");
    expect(formatSwe(310, "imperial")).toBe("12.2 in");
    expect(formatSwe(310.6, "metric")).toBe("311 mm");
    expect(formatSwe(0, "imperial")).toBe("0.0 in");
    expect(formatSwe(0, "metric")).toBe("0 mm");
  });

  test("normalises tiny negatives instead of rendering -0.0", () => {
    expect(formatSwe(-0.5, "imperial")).toBe("0.0 in");
    expect(formatSwe(-0.4, "metric")).toBe("0 mm");
    expect(formatSwe(-25.4, "imperial")).toBe("-1.0 in");
  });

  test("non-finite input renders the placeholder", () => {
    expect(formatSwe(Number.NaN, "imperial")).toBe("—");
    expect(formatSwe(Number.NEGATIVE_INFINITY, "metric")).toBe("—");
  });
});

describe("formatSlr", () => {
  test("renders a rounded ratio for positive values", () => {
    expect(formatSlr(12.4)).toBe("12:1");
    expect(formatSlr(12.5)).toBe("13:1");
  });

  test("zero, negative, and non-finite ratios render the placeholder", () => {
    expect(formatSlr(0)).toBe("—");
    expect(formatSlr(-8)).toBe("—");
    expect(formatSlr(Number.NaN)).toBe("—");
    expect(formatSlr(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatTemp missing values", () => {
  test("a missing reading renders the placeholder, not a fabricated freezing point", () => {
    expect(formatTemp(null as unknown as number, "imperial")).toBe("—");
    expect(formatTemp(undefined as unknown as number, "metric")).toBe("—");
    expect(formatTemp(Number.NaN, "imperial")).toBe("—");
  });

  test("a genuine 0 °C still renders, without a negative zero", () => {
    expect(formatTemp(0, "imperial")).toBe("32°F");
    expect(formatTemp(0, "metric")).toBe("0°C");
    expect(formatTemp(-0.4, "metric")).toBe("0°C");
  });
});

describe("verification error and bias formatters", () => {
  test("formatErrorCm uses two decimals in inches and one in centimetres", () => {
    expect(formatErrorCm(5.08, "imperial")).toBe('2.00"');
    expect(formatErrorCm(4.26, "metric")).toBe("4.3 cm");
    expect(formatErrorCm(0, "imperial")).toBe('0.00"');
    expect(formatErrorCm(Number.NaN, "metric")).toBe("—");
  });

  test("formatBiasCm signs positive and negative biases in the display unit", () => {
    expect(formatBiasCm(2.54, "imperial")).toBe('+1.00"');
    expect(formatBiasCm(-2.54, "imperial")).toBe('-1.00"');
    expect(formatBiasCm(1.26, "metric")).toBe("+1.3 cm");
    expect(formatBiasCm(-1.26, "metric")).toBe("-1.3 cm");
  });

  test("a bias that rounds to zero is unsigned in both directions", () => {
    expect(formatBiasCm(0, "imperial")).toBe('0.00"');
    expect(formatBiasCm(0, "metric")).toBe("0.0 cm");
    expect(formatBiasCm(-0.01, "imperial")).toBe('0.00"');
    expect(formatBiasCm(0.01, "imperial")).toBe('0.00"');
    expect(formatBiasCm(-0.04, "metric")).toBe("0.0 cm");
    expect(formatBiasCm(0.04, "metric")).toBe("0.0 cm");
  });

  test("formatBiasCm renders the placeholder for non-finite input", () => {
    expect(formatBiasCm(Number.NaN, "imperial")).toBe("—");
  });

  test("formatSignedPercent never doubles the sign", () => {
    expect(formatSignedPercent(18.44)).toBe("+18.4%");
    expect(formatSignedPercent(-3.2)).toBe("-3.2%");
    expect(formatSignedPercent(0)).toBe("0.0%");
    expect(formatSignedPercent(-0.04)).toBe("0.0%");
    expect(formatSignedPercent(12.345, 0)).toBe("+12%");
    expect(formatSignedPercent(Number.NaN)).toBe("—");
  });
});

describe("snow quality metadata", () => {
  test("every SnowQuality key has complete, distinct display metadata", () => {
    const labels = new Set<string>();
    for (const quality of SnowQualitySchema.options) {
      const meta = getSnowQualityMeta(quality);
      expect(meta).toBeDefined();
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.shortLabel.length).toBeGreaterThan(0);
      expect(meta.shortLabel.length).toBeLessThanOrEqual(meta.label.length);
      labels.add(meta.label);
    }
    expect(labels.size).toBe(SnowQualitySchema.options.length);
  });

  test("maps each quality to its tone", () => {
    const tones = Object.fromEntries(
      SnowQualitySchema.options.map((q) => [q, getSnowQualityMeta(q).tone]),
    );
    expect(tones).toEqual({
      blower: "blower",
      dry_powder: "powder",
      packed_powder: "packed",
      wet_heavy: "heavy",
      wind_affected: "wind",
      mixed_rain_snow: "mixed",
      dry: "dry",
    });
  });
});

describe("unit system persistence edge cases", () => {
  test("a garbage stored value falls back to imperial", () => {
    expect(loadUnitSystem(createStorage({ "cirque.unit-system": "kelvin" }))).toBe("imperial");
    expect(loadUnitSystem(createStorage({ "cirque.unit-system": "" }))).toBe("imperial");
    expect(loadUnitSystem(createStorage({ "cirque.unit-system": "METRIC" }))).toBe("imperial");
    expect(loadUnitSystem(createStorage({ "cirque.unit-system": '"metric"' }))).toBe("imperial");
  });

  test("a throwing storage falls back to imperial and never throws on save", () => {
    const storage = createThrowingStorage();
    expect(loadUnitSystem(storage)).toBe("imperial");
    expect(() => saveUnitSystem("metric", storage)).not.toThrow();
  });

  test("without a window or injected storage, load defaults and save is a no-op", () => {
    expect(typeof window).toBe("undefined");
    expect(loadUnitSystem()).toBe("imperial");
    expect(() => saveUnitSystem("metric")).not.toThrow();
  });
});

describe("formatWind and formatElevation missing values", () => {
  test("a missing wind speed renders the placeholder, never NaN or a calm 0", () => {
    for (const unit of ["imperial", "metric"] as const) {
      expect(formatWind(Number.NaN, unit)).toBe("—");
      expect(formatWind(null as unknown as number, unit)).toBe("—");
      expect(formatWind(undefined as unknown as number, unit)).toBe("—");
      expect(formatWind(Number.POSITIVE_INFINITY, unit)).toBe("—");
    }
    expect(formatWind(0, "metric")).toBe("0 kph");
    expect(formatWind(100, "imperial")).toBe("62 mph");
  });

  test("a missing elevation renders the placeholder, never NaN ft or 0 m", () => {
    for (const unit of ["imperial", "metric"] as const) {
      expect(formatElevation(Number.NaN, unit)).toBe("—");
      expect(formatElevation(null as unknown as number, unit)).toBe("—");
    }
    expect(formatElevation(Number.NaN, "imperial", 8000)).toBe("8,000 ft");
    expect(formatElevation(2400, "metric")).toBe("2,400 m");
    expect(formatElevation(0, "metric")).toBe("0 m");
  });
});
