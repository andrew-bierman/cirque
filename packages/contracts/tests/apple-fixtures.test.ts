import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  AccuracyScorecardSchema,
  AlertsResponseSchema,
  CompareResortItemSchema,
  DashboardResponseSchema,
  type ForecastResponse,
  ForecastResponseSchema,
  LiveVerificationSummarySchema,
  ObservationsResponseSchema,
  RESORTS_CATALOG,
  type Resort,
  ResortSchema,
  SearchLocationResultSchema,
  TrackRecordResponseSchema,
  TravelCorridorResultSchema,
  getResortBySlug,
} from "../src";

const APPLE_CORE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/apple/Sources/CirqueCore",
);
const RESOURCES = resolve(APPLE_CORE, "Resources");

/** Every JSON file bundled into CirqueCore, with the contract it stands in for offline. */
const FIXTURE_SCHEMAS: Record<string, z.ZodTypeAny> = {
  "accuracy-scorecard.json": AccuracyScorecardSchema,
  "dashboard.json": DashboardResponseSchema,
  "forecast-alta-enriched.json": ForecastResponseSchema,
  "forecast-alta.json": ForecastResponseSchema,
  "live-verification-summary.json": LiveVerificationSummarySchema,
  "resorts.json": z.array(ResortSchema),
  "track-record-alta.json": TrackRecordResponseSchema,
  "travel-corridor-donner.json": TravelCorridorResultSchema,
  "travel-corridor-lcc.json": TravelCorridorResultSchema,
};

function loadFixture(file: string): unknown {
  return JSON.parse(readFileSync(resolve(RESOURCES, file), "utf8"));
}

describe("bundled Apple fixtures", () => {
  it("maps every bundled JSON file to a contract schema", () => {
    const bundled = readdirSync(RESOURCES).filter((name) =>
      name.endsWith(".json"),
    );
    expect(bundled.sort()).toEqual(Object.keys(FIXTURE_SCHEMAS).sort());
  });

  for (const [file, schema] of Object.entries(FIXTURE_SCHEMAS)) {
    it(`${file} matches its contract and has no keys outside it`, () => {
      const fixture = loadFixture(file);
      // Zod strips unknown keys, so an equal result also proves there are none.
      expect(schema.parse(fixture)).toEqual(fixture);
    });
  }

  it("bundled resorts are identical to their catalog entries", () => {
    const resorts = loadFixture("resorts.json") as Resort[];
    expect(new Set(resorts.map((r) => r.slug)).size).toBe(resorts.length);
    for (const resort of resorts) {
      const entry = getResortBySlug(resort.slug);
      if (!entry)
        throw new Error(`${resort.slug} is bundled but not in RESORTS_CATALOG`);
      expect(resort).toEqual(ResortSchema.parse(entry));
    }
  });

  it("bundles every featured resort, so the default compare list works offline", () => {
    const bundled = new Set(
      (loadFixture("resorts.json") as Resort[]).map((r) => r.slug),
    );
    const missing = RESORTS_CATALOG.filter(
      (r) => r.featured && !bundled.has(r.slug),
    );
    expect(missing.map((r) => r.slug)).toEqual([]);
  });

  for (const file of ["forecast-alta.json", "forecast-alta-enriched.json"]) {
    it(`${file} agrees with the catalog and has usable bands`, () => {
      const forecast = loadFixture(file) as ForecastResponse;
      const resort = getResortBySlug(forecast.resortSlug);
      if (!resort)
        throw new Error(`${forecast.resortSlug} is not in RESORTS_CATALOG`);
      expect(forecast.resortName).toBe(resort.name);
      expect(forecast.region).toBe(resort.region);
      expect(forecast.timezone).toBe(resort.timezone);
      for (const key of ["base", "mid", "summit"] as const) {
        const band = forecast.bands[key];
        expect(band.band).toBe(key);
        expect(band.elevationM).toBe(resort.bands[key].elevationM);
        expect(band.elevationFt).toBe(resort.bands[key].elevationFt);
        expect(band.hourly.length).toBeGreaterThan(0);
        expect(band.daily.length).toBeGreaterThan(0);
      }
    });
  }

  it("dashboard.json leaders agree with the catalog and the top resort leads", () => {
    const dashboard = DashboardResponseSchema.parse(
      loadFixture("dashboard.json"),
    );
    expect(dashboard.leaders.length).toBeGreaterThan(0);
    for (const leader of dashboard.leaders) {
      const resort = getResortBySlug(leader.slug);
      if (!resort) throw new Error(`${leader.slug} is not in RESORTS_CATALOG`);
      expect(leader.name).toBe(resort.name);
      expect(leader.region).toBe(resort.region);
      expect(leader.country).toBe(resort.country);
      expect(leader.midElevationM).toBe(resort.bands.mid.elevationM);
    }
    expect(dashboard.leaders[0]?.slug).toBe(dashboard.topResortSlug ?? "");
    expect(dashboard.leaders[0]?.snow7d.p50Cm).toBe(dashboard.maxSnow7dCm);
  });
});

// Swift's synthesized Decodable rejects the whole response when a non-optional key is missing or null, when an
// enum raw value is unknown, or when an Int arrives fractional. There is no Swift toolchain on Linux CI, so this
// reads the declarations out of the source and compares them with the schemas.

type SwiftStruct = Map<string, string>;
type SwiftEnum = { cases: Set<string>; tolerant: boolean };

function parseSwift(source: string) {
  const structs = new Map<string, SwiftStruct>();
  const enums = new Map<string, SwiftEnum>();
  for (const [, kind, name = "", body = ""] of source.matchAll(
    /^public (struct|enum) (\w+)[^{\n]*\{\n([\s\S]*?)^\}/gm,
  )) {
    if (kind === "struct") {
      // Stored properties only: computed ones are `public var`.
      const fields = [...body.matchAll(/^ {4}public let (\w+): (.+)$/gm)];
      structs.set(
        name,
        new Map(
          fields.map(([, field = "", type = ""]) => [field, type.trim()]),
        ),
      );
    } else {
      const cases = [...body.matchAll(/^ {4}case (\w+)(?: = "([^"]*)")?$/gm)];
      enums.set(name, {
        cases: new Set(cases.map(([, label = "", raw]) => raw ?? label)),
        tolerant: body.includes("init(from decoder: Decoder)"),
      });
    }
  }
  return { structs, enums };
}

type SwiftModels = ReturnType<typeof parseSwift>;

/** Lists every way a payload allowed by `schema` could fail to decode as `swiftType`. */
function decodeMismatches(
  schema: z.ZodTypeAny,
  swiftType: string,
  models: SwiftModels,
  path = swiftType,
): string[] {
  const swiftOptional = swiftType.endsWith("?");
  const type = swiftOptional ? swiftType.slice(0, -1) : swiftType;

  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    const inner = decodeMismatches(schema.unwrap(), type, models, path);
    return swiftOptional
      ? inner
      : [`${path}: may be absent or null, Swift needs ${type}`, ...inner];
  }
  // API responses are parsed output, where a defaulted key is always present.
  if (schema instanceof z.ZodDefault) {
    return decodeMismatches(schema.removeDefault(), type, models, path);
  }
  if (schema instanceof z.ZodArray) {
    const element = /^\[(\w+\??)\]$/.exec(type)?.[1];
    return element
      ? decodeMismatches(schema.element, element, models, `${path}[]`)
      : [`${path}: array, Swift has ${type}`];
  }
  // A refinement narrows which values are accepted but does not change their type,
  // so the wire type is still the one the inner schema describes.
  if (schema instanceof z.ZodEffects) {
    if (schema._def.effect?.type !== "refinement") {
      return [`${path}: transformed, Swift has ${type}`];
    }
    return decodeMismatches(schema.innerType(), type, models, path);
  }
  if (schema instanceof z.ZodObject) {
    const fields = models.structs.get(type);
    if (!fields) return [`${path}: object, no Swift struct ${type}`];
    const shape = schema.shape as z.ZodRawShape;
    return [...fields].flatMap(([field, fieldType]) => {
      const fieldSchema = shape[field];
      if (fieldSchema)
        return decodeMismatches(
          fieldSchema,
          fieldType,
          models,
          `${path}.${field}`,
        );
      return fieldType.endsWith("?")
        ? []
        : [`${path}.${field}: required, not in the contract`];
    });
  }
  if (schema instanceof z.ZodEnum || schema instanceof z.ZodLiteral) {
    if (type === "String") return [];
    const swiftEnum = models.enums.get(type);
    if (!swiftEnum) return [`${path}: enum, no Swift enum ${type}`];
    if (swiftEnum.tolerant) return [];
    const values = (
      schema instanceof z.ZodEnum ? schema.options : [schema.value]
    ) as string[];
    return values
      .filter((value) => !swiftEnum.cases.has(value))
      .map((value) => `${path}: "${value}" is not a case of ${type}`);
  }
  if (schema instanceof z.ZodNumber) {
    if (type === "Double" || (type === "Int" && schema.isInt)) return [];
    return [
      `${path}: ${schema.isInt ? "integer" : "number"}, Swift has ${type}`,
    ];
  }
  if (schema instanceof z.ZodString && type === "String") return [];
  if (schema instanceof z.ZodBoolean && type === "Bool") return [];
  return [`${path}: ${schema.constructor.name}, Swift has ${type}`];
}

describe("Swift Codable models accept everything the contract allows", () => {
  const models = parseSwift(
    ["Models.swift", "TravelCorridor.swift"]
      .map((file) => readFileSync(resolve(APPLE_CORE, file), "utf8"))
      .join("\n"),
  );

  const responses: [string, z.ZodTypeAny][] = [
    ["Resort", ResortSchema],
    ["ForecastResponse", ForecastResponseSchema],
    ["CompareResortItem", CompareResortItemSchema],
    ["DashboardResponse", DashboardResponseSchema],
    ["ObservationsResponse", ObservationsResponseSchema],
    ["AlertsResponse", AlertsResponseSchema],
    ["SearchLocationResult", SearchLocationResultSchema],
    ["AccuracyScorecard", AccuracyScorecardSchema],
    ["LiveVerificationSummary", LiveVerificationSummarySchema],
    ["TrackRecordResponse", TrackRecordResponseSchema],
    ["TravelCorridorResponse", TravelCorridorResultSchema],
  ];
  for (const [swiftType, schema] of responses) {
    it(`${swiftType} has no decode mismatches`, () => {
      expect(models.structs.get(swiftType)?.size ?? 0).toBeGreaterThan(0);
      expect(decodeMismatches(schema, swiftType, models)).toEqual([]);
    });
  }

  it("reports each kind of mismatch", () => {
    const sample = parseSwift(`public struct Sample: Codable {
    public let kind: Kind
    public let loose: Loose
    public let note: String
    public let count: Int
    public let extra: Bool
    public let extraOptional: Bool?
}
public enum Kind: String, Codable {
    case low
    case dryPowder = "dry_powder"
}
public enum Loose: String, Codable {
    case unknown
    public init(from decoder: Decoder) throws {}
}
`);
    const schema = z.object({
      kind: z.enum(["low", "dry_powder", "graupel"]),
      loose: z.enum(["unknown", "new"]),
      note: z.string().nullable(),
      count: z.number(),
    });
    expect(decodeMismatches(schema, "Sample", sample)).toEqual([
      'Sample.kind: "graupel" is not a case of Kind',
      "Sample.note: may be absent or null, Swift needs String",
      "Sample.count: number, Swift has Int",
      "Sample.extra: required, not in the contract",
    ]);
  });
});
