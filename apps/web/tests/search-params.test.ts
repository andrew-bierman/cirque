import { describe, expect, test } from "bun:test";
import {
  type ForecastSearchParams,
  pointLocationFromForecastSearch,
  validateCirqueSearch,
  validateForecastSearch,
  validateResortContextSearch,
} from "../src/lib/search-params";

describe("validateForecastSearch coordinates", () => {
  test("accepts the inclusive lat/lon bounds and the 0,0 origin", () => {
    expect(validateForecastSearch({ lat: 90, lon: 180 })).toEqual({ lat: 90, lon: 180 });
    expect(validateForecastSearch({ lat: -90, lon: -180 })).toEqual({ lat: -90, lon: -180 });
    expect(validateForecastSearch({ lat: 0, lon: 0 })).toEqual({ lat: 0, lon: 0 });
  });

  test("rejects coordinates just outside the bounds", () => {
    expect(validateForecastSearch({ lat: 90.0001, lon: 0 })).toEqual({});
    expect(validateForecastSearch({ lat: -90.0001, lon: 0 })).toEqual({});
    expect(validateForecastSearch({ lat: 0, lon: 180.0001 })).toEqual({});
    expect(validateForecastSearch({ lat: 0, lon: -180.0001 })).toEqual({});
  });

  test("parses numeric strings and rejects blank, non-numeric, and non-finite values", () => {
    expect(validateForecastSearch({ lat: " 46.5 ", lon: "-7.25" })).toEqual({
      lat: 46.5,
      lon: -7.25,
    });
    expect(validateForecastSearch({ lat: "", lon: "7" })).toEqual({});
    expect(validateForecastSearch({ lat: "   ", lon: "7" })).toEqual({});
    expect(validateForecastSearch({ lat: "north", lon: "7" })).toEqual({});
    expect(validateForecastSearch({ lat: Number.NaN, lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: Number.POSITIVE_INFINITY, lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: null, lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: true, lon: 7 })).toEqual({});
  });

  test("rejects hex, binary, and octal prefixes like the API's decimal parser", () => {
    expect(validateForecastSearch({ lat: "0x10", lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: 7, lon: "0x10" })).toEqual({});
    expect(validateForecastSearch({ lat: "0b10", lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: 7, lon: "0b10" })).toEqual({});
    expect(validateForecastSearch({ lat: "0o17", lon: 7 })).toEqual({});
    expect(validateForecastSearch({ lat: 7, lon: "0o17" })).toEqual({});
  });

  test("requires both coordinates; point metadata is dropped without them", () => {
    expect(
      validateForecastSearch({
        lat: 46,
        elevationM: 3000,
        name: "Orphan",
        region: "Valais",
        country: "CH",
        timezone: "Europe/Zurich",
      }),
    ).toEqual({});
    expect(validateForecastSearch({ lon: 7, band: "base" })).toEqual({ band: "base" });
  });

  test("band is validated independently of the point coordinates", () => {
    expect(validateForecastSearch({ band: "mid" })).toEqual({ band: "mid" });
    expect(validateForecastSearch({ band: "ridge", lat: 1, lon: 2 })).toEqual({ lat: 1, lon: 2 });
  });
});

describe("validateForecastSearch elevation", () => {
  const point = { lat: 46, lon: 7 };

  test("rounds to whole metres", () => {
    expect(validateForecastSearch({ ...point, elevationM: "2950.4" }).elevationM).toBe(2950);
    expect(validateForecastSearch({ ...point, elevationM: 2950.5 }).elevationM).toBe(2951);
    expect(validateForecastSearch({ ...point, elevationM: 0 }).elevationM).toBe(0);
  });

  test("keeps the API's inclusive -500..9000 m bounds", () => {
    expect(validateForecastSearch({ ...point, elevationM: -500 }).elevationM).toBe(-500);
    expect(validateForecastSearch({ ...point, elevationM: 9000 }).elevationM).toBe(9000);
  });

  test("drops an out-of-range elevation instead of forwarding a value the API rejects", () => {
    expect(validateForecastSearch({ ...point, elevationM: 9001 })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: "99999" })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: -501 })).toEqual(point);
    // The API bounds-checks the raw value, so 9000.4 is a 400 even though it rounds to 9000.
    expect(validateForecastSearch({ ...point, elevationM: 9000.4 })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: -500.4 })).toEqual(point);
  });

  test("drops a blank or non-numeric elevation", () => {
    expect(validateForecastSearch({ ...point, elevationM: "" })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: "high" })).toEqual(point);
  });

  test("drops hex, binary, and octal elevation strings", () => {
    expect(validateForecastSearch({ ...point, elevationM: "0x10" })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: "0b10" })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: "0o17" })).toEqual(point);
    expect(validateForecastSearch({ ...point, elevationM: " 2950.4 " }).elevationM).toBe(2950);
  });
});

describe("validateForecastSearch timezone", () => {
  const point = { lat: 46, lon: 7 };

  test("keeps valid IANA zones (trimmed) and the API's 'auto' sentinel", () => {
    expect(validateForecastSearch({ ...point, timezone: "Europe/Zurich" }).timezone).toBe(
      "Europe/Zurich",
    );
    expect(validateForecastSearch({ ...point, timezone: "  America/Denver " }).timezone).toBe(
      "America/Denver",
    );
    expect(validateForecastSearch({ ...point, timezone: "UTC" }).timezone).toBe("UTC");
    expect(validateForecastSearch({ ...point, timezone: "auto" }).timezone).toBe("auto");
  });

  test("drops a timezone the API would reject with 400", () => {
    expect(validateForecastSearch({ ...point, timezone: "Mars/Olympus_Mons" })).toEqual(point);
    expect(validateForecastSearch({ ...point, timezone: "not a zone" })).toEqual(point);
    expect(validateForecastSearch({ ...point, timezone: "AUTO" })).toEqual(point);
    expect(validateForecastSearch({ ...point, timezone: "x".repeat(101) })).toEqual(point);
    expect(validateForecastSearch({ ...point, timezone: 42 })).toEqual(point);
  });

  test("an invalid timezone does not discard the rest of the point", () => {
    expect(
      validateForecastSearch({
        ...point,
        elevationM: 3100,
        name: " Dom ",
        region: "Valais",
        country: "CH",
        timezone: "Nope/Nope",
      }),
    ).toEqual({ ...point, elevationM: 3100, name: "Dom", region: "Valais", country: "CH" });
  });
});

describe("validateForecastSearch label lengths", () => {
  const point = { lat: 46.02, lon: -7.75 };

  test("keeps labels at the API's inclusive limits", () => {
    const labels = { name: "n".repeat(100), region: "r".repeat(128), country: "c".repeat(64) };
    expect(validateForecastSearch({ ...point, ...labels })).toEqual({ ...point, ...labels });
  });

  test("drops labels the API would reject, keeping the rest of the point", () => {
    expect(
      validateForecastSearch({
        ...point,
        name: "n".repeat(101),
        region: "r".repeat(129),
        country: "c".repeat(65),
      }),
    ).toEqual(point);
    expect(validateForecastSearch({ ...point, name: "x".repeat(101), region: "Valais" })).toEqual({
      ...point,
      region: "Valais",
    });
  });
});

describe("pointLocationFromForecastSearch", () => {
  test("returns null unless both coordinates are present", () => {
    expect(pointLocationFromForecastSearch({})).toBeNull();
    expect(pointLocationFromForecastSearch({ lat: 46 })).toBeNull();
    expect(pointLocationFromForecastSearch({ lon: 7, name: "Half" })).toBeNull();
  });

  test("fills defaults for a bare coordinate link", () => {
    expect(pointLocationFromForecastSearch({ lat: 46.0207, lon: -7.7491 })).toEqual({
      name: "46.02°, -7.75°",
      region: "Alpine",
      country: "",
      latitude: 46.0207,
      longitude: -7.7491,
      elevationM: 2500,
      timezone: "auto",
      isCurated: false,
    });
  });

  test("treats 0,0 and an explicit sea-level elevation as real values, not missing", () => {
    const loc = pointLocationFromForecastSearch({ lat: 0, lon: 0, elevationM: 0 });
    expect(loc?.latitude).toBe(0);
    expect(loc?.longitude).toBe(0);
    expect(loc?.elevationM).toBe(0);
    expect(loc?.name).toBe("0.00°, 0.00°");
  });

  test("a hand-edited link with bad elevation and timezone resolves to the defaults", () => {
    const raw = {
      lat: "46.0207",
      lon: "7.7491",
      elevationM: "123456",
      timezone: "Narnia/Lamppost",
    };
    // TanStack Router hands the route { ...rawUrlSearch, ...validated }, so rejected
    // values must be overridden by the validator, not merely left out of its result.
    const search = { ...raw, ...validateForecastSearch(raw) } as ForecastSearchParams;
    expect(pointLocationFromForecastSearch(search)).toMatchObject({
      latitude: 46.0207,
      longitude: 7.7491,
      elevationM: 2500,
      timezone: "auto",
    });
  });
});

describe("legacy ?resort=&tab=&band= params", () => {
  test("validateCirqueSearch accepts every known tab and band", () => {
    for (const tab of ["dashboard", "forecast", "compare", "map", "accuracy"] as const) {
      expect(validateCirqueSearch({ tab })).toEqual({ tab });
    }
    for (const band of ["base", "mid", "summit"] as const) {
      expect(validateCirqueSearch({ band })).toEqual({ band });
    }
  });

  test("validateCirqueSearch trims values, is case-sensitive, and ignores non-strings", () => {
    expect(validateCirqueSearch({ resort: "  alta  ", tab: " map ", band: " mid " })).toEqual({
      resort: "alta",
      tab: "map",
      band: "mid",
    });
    expect(validateCirqueSearch({ tab: "Map", band: "MID" })).toEqual({});
    expect(validateCirqueSearch({ resort: 42, tab: ["map"], band: null })).toEqual({});
    expect(validateCirqueSearch({})).toEqual({});
  });

  test("validateCirqueSearch keeps valid params when a sibling is invalid", () => {
    expect(validateCirqueSearch({ resort: "alta", tab: "settings", band: "summit" })).toEqual({
      resort: "alta",
      band: "summit",
    });
  });

  test("validateResortContextSearch trims and ignores unrelated or non-string params", () => {
    expect(validateResortContextSearch({ resort: " niseko ", tab: "map" })).toEqual({
      resort: "niseko",
    });
    expect(validateResortContextSearch({ resort: 7 })).toEqual({});
    expect(validateResortContextSearch({})).toEqual({});
  });

  test("memoizes repeated valid and invalid point timezones consistently", () => {
    const base = { lat: 40.588, lon: -111.638 };
    expect(validateForecastSearch({ ...base, timezone: "America/Denver" }).timezone).toBe(
      "America/Denver",
    );
    expect(validateForecastSearch({ ...base, timezone: "America/Denver" }).timezone).toBe(
      "America/Denver",
    );
    expect(validateForecastSearch({ ...base, timezone: "Invalid/Zone" }).timezone).toBeUndefined();
    expect(validateForecastSearch({ ...base, timezone: "Invalid/Zone" }).timezone).toBeUndefined();
    expect(validateForecastSearch({ ...base, timezone: "auto" }).timezone).toBe("auto");
  });
});
