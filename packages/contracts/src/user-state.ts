import { z } from "zod";
import { SeasonModeSchema } from "./forecast";
import { MAX_POWDER_ALERT_RULES, MAX_POWDER_ALERT_SNOW_CM, type PowderAlertRule, PowderAlertRuleSchema } from "./powder-alerts";

export const USER_STATE_SCHEMA_VERSION = 1 as const;

export const UnitSystemSchema = z.enum(["imperial", "metric"]);
export type UnitSystemContract = z.infer<typeof UnitSystemSchema>;

export const ThemeModeSchema = z.enum(["light", "dark"]);
export type ThemeModeContract = z.infer<typeof ThemeModeSchema>;

export const SavedCuratedMountainSchema = z.object({
  kind: z.literal("curated"),
  slug: z.string().min(1),
  name: z.string().min(1),
  region: z.string().min(1),
  country: z.string().min(1),
  savedAt: z.string().optional(),
});
export type SavedCuratedMountain = z.infer<typeof SavedCuratedMountainSchema>;

export const SavedPointMountainSchema = z.object({
  kind: z.literal("point"),
  id: z.string().min(1),
  name: z.string().min(1),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  elevationM: z.number(),
  region: z.string().optional(),
  country: z.string().optional(),
  timezone: z.string().optional(),
  savedAt: z.string().optional(),
});
export type SavedPointMountain = z.infer<typeof SavedPointMountainSchema>;

export const SavedMountainSchema = z.discriminatedUnion("kind", [
  SavedCuratedMountainSchema,
  SavedPointMountainSchema,
]);
export type SavedMountain = z.infer<typeof SavedMountainSchema>;

export const UserPreferencesSchema = z.object({
  unit: UnitSystemSchema,
  theme: ThemeModeSchema,
  selectedResortSlug: z.string().min(1),
  season: SeasonModeSchema.optional(),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const UserStateV1Schema = z.object({
  schemaVersion: z.literal(USER_STATE_SCHEMA_VERSION),
  updatedAt: z.string().min(1),
  preferences: UserPreferencesSchema,
  savedMountains: z.array(SavedMountainSchema),
  powderAlertRules: z.array(PowderAlertRuleSchema).optional(),
});
export type UserStateV1 = z.infer<typeof UserStateV1Schema>;
export type UserState = UserStateV1;

export interface LegacyLocalSnapshot {
  savedMountains?: unknown;
  unit?: unknown;
  theme?: unknown;
  selectedResortSlug?: unknown;
  season?: unknown;
  defaultResortSlug?: string;
}

/** Returns a collision-free identifier across curated resorts and custom points. */
export function getSavedMountainKey(mountain: SavedMountain): string {
  return mountain.kind === "curated"
    ? `curated:${mountain.slug}`
    : `point:${mountain.id}`;
}

/** Deduplicates saved mountains while preserving their first-seen order. */
export function dedupeSavedMountains(items: SavedMountain[]): SavedMountain[] {
  const count = items.length;
  if (count === 0) return [];
  if (count === 1) return [items[0]!];
  if (count === 2) {
    const first = items[0]!;
    const second = items[1]!;
    return getSavedMountainKey(first) === getSavedMountainKey(second)
      ? [first]
      : [first, second];
  }
  const seen = new Set<string>();
  const result: SavedMountain[] = [];
  for (let i = 0; i < count; i += 1) {
    const item = items[i]!;
    const key = getSavedMountainKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

/** Creates a clean v1 user state with zero hardcoded favorite mountains. */
export function createDefaultUserState(
  defaultResortSlug = "alta",
  updatedAt = new Date().toISOString(),
): UserStateV1 {
  return {
    schemaVersion: USER_STATE_SCHEMA_VERSION,
    updatedAt,
    preferences: {
      unit: "imperial",
      theme: "light",
      selectedResortSlug: defaultResortSlug.trim() || "alta",
    },
    savedMountains: [],
  };
}

function parseSavedMountainsArray(raw: unknown): SavedMountain[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: SavedMountain[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = SavedMountainSchema.safeParse(raw[i]);
    if (parsed.success) {
      const key = getSavedMountainKey(parsed.data);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(parsed.data);
      }
    }
  }
  return result;
}

/**
 * Stored rules above the snowfall maximum are clamped instead of dropped.
 * Negative, non-finite or non-numeric values are left alone so validation drops them.
 */
function clampStoredSnowThreshold(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null) {
    return entry;
  }
  const snow = (entry as Record<string, unknown>).minSnow24hCm;
  if (typeof snow === "number" && Number.isFinite(snow) && snow > MAX_POWDER_ALERT_SNOW_CM) {
    return { ...entry, minSnow24hCm: MAX_POWDER_ALERT_SNOW_CM };
  }
  return entry;
}

function parsePowderAlertRules(raw: unknown): PowderAlertRule[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const rules: PowderAlertRule[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = PowderAlertRuleSchema.safeParse(clampStoredSnowThreshold(raw[i]));
    if (parsed.success) {
      rules.push(parsed.data);
      if (rules.length >= MAX_POWDER_ALERT_RULES) {
        break;
      }
    }
  }
  return rules;
}

function migrateV0ToV1(
  raw: Record<string, unknown> | null,
  legacy?: LegacyLocalSnapshot,
): UserStateV1 {
  const base = createDefaultUserState(legacy?.defaultResortSlug);
  const prefsSource =
    raw && typeof raw.preferences === "object" && raw.preferences !== null
      ? (raw.preferences as Record<string, unknown>)
      : raw;

  const rawUnit = prefsSource?.unit ?? legacy?.unit;
  const unit = UnitSystemSchema.safeParse(rawUnit);

  const rawTheme = prefsSource?.theme ?? legacy?.theme;
  const theme = ThemeModeSchema.safeParse(rawTheme);

  const rawResort = prefsSource?.selectedResortSlug ?? legacy?.selectedResortSlug;
  const selectedResortSlug =
    typeof rawResort === "string" && rawResort.trim().length > 0
      ? rawResort.trim()
      : base.preferences.selectedResortSlug;

  const rawSeason = prefsSource?.season ?? legacy?.season;
  const season = SeasonModeSchema.safeParse(rawSeason);

  const powderAlertRules = parsePowderAlertRules(raw?.powderAlertRules);

  const rawSaved = raw?.savedMountains ?? legacy?.savedMountains;
  const updatedAt =
    raw && typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
      ? raw.updatedAt
      : base.updatedAt;

  return {
    schemaVersion: USER_STATE_SCHEMA_VERSION,
    updatedAt,
    preferences: {
      unit: unit.success ? unit.data : base.preferences.unit,
      theme: theme.success ? theme.data : base.preferences.theme,
      selectedResortSlug,
      ...(season.success ? { season: season.data } : {}),
    },
    savedMountains: parseSavedMountainsArray(rawSaved),
    ...(powderAlertRules.length > 0 ? { powderAlertRules } : {}),
  };
}

type MigrationStep = (
  state: Record<string, unknown>,
  legacy?: LegacyLocalSnapshot,
) => Record<string, unknown>;

/**
 * Ordered schema migrations keyed by source version.
 * Add `(1 -> 2)` here when bumping `USER_STATE_SCHEMA_VERSION`.
 */
const MIGRATIONS: Record<number, MigrationStep> = {
  0: (state, legacy) => migrateV0ToV1(state, legacy) as unknown as Record<string, unknown>,
};

/**
 * Validates and migrates any persisted or legacy local user state to the current
 * `UserStateV1` contract without throwing on corrupted or future-version payloads.
 */
export function migrateUserState(
  raw: unknown,
  legacy?: LegacyLocalSnapshot,
): UserStateV1 {
  const direct = UserStateV1Schema.safeParse(raw);
  if (direct.success) {
    const data = direct.data;
    const savedMountains = dedupeSavedMountains(data.savedMountains);
    const rules = data.powderAlertRules;
    const cappedRules =
      rules && rules.length > MAX_POWDER_ALERT_RULES
        ? rules.slice(0, MAX_POWDER_ALERT_RULES)
        : rules;
    return {
      schemaVersion: data.schemaVersion,
      updatedAt: data.updatedAt,
      preferences: data.preferences,
      savedMountains,
      ...(cappedRules ? { powderAlertRules: cappedRules } : {}),
    };
  }

  if (typeof raw !== "object" || raw === null) {
    return migrateV0ToV1(null, legacy);
  }

  let current = { ...(raw as Record<string, unknown>) };
  let version =
    typeof current.schemaVersion === "number" &&
    Number.isInteger(current.schemaVersion) &&
    current.schemaVersion >= 0
      ? current.schemaVersion
      : 0;

  if (version > USER_STATE_SCHEMA_VERSION) {
    // Unknown future schema: preserve any compatible fields instead of crashing.
    return migrateV0ToV1(current, legacy);
  }

  while (version < USER_STATE_SCHEMA_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) {
      return migrateV0ToV1(current, legacy);
    }
    current = step(current, legacy);
    version += 1;
  }

  const migrated = UserStateV1Schema.safeParse(current);
  return migrated.success ? migrated.data : migrateV0ToV1(current, legacy);
}

/** Serializes a versioned `UserStateV1` payload for storage or export. */
export function serializeUserState(state: UserStateV1): string {
  return JSON.stringify(state);
}

/** Parses and migrates an imported JSON user-state payload, returning null if invalid JSON. */
export function parseImportedUserState(
  json: string,
  legacy?: LegacyLocalSnapshot,
): UserStateV1 | null {
  try {
    const parsed = JSON.parse(json) as unknown;
    return migrateUserState(parsed, legacy);
  } catch {
    return null;
  }
}
