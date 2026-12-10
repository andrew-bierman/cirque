import { asc, desc, sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const forecastRuns = sqliteTable(
  "forecast_runs",
  {
    id: text("id").primaryKey(),
    resortSlug: text("resort_slug").notNull(),
    generatedAt: text("generated_at").notNull(),
    engineVersion: text("engine_version").notNull(),
    mlModelVersion: text("ml_model_version").notNull(),
    cacheStatus: text("cache_status").notNull(),
    modelsUsed: text("models_used").notNull(),
    snow24hP50Cm: real("snow_24h_p50_cm").notNull(),
    snow48hP50Cm: real("snow_48h_p50_cm").notNull(),
    snow7dP50Cm: real("snow_7d_p50_cm").notNull(),
    powderScore: real("powder_score").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_forecast_runs_resort_generated").on(table.resortSlug, desc(table.generatedAt)),
  ],
);

export const verificationSnapshots = sqliteTable(
  "verification_snapshots",
  {
    id: text("id").primaryKey(),
    benchmarkName: text("benchmark_name").notNull(),
    region: text("region").notNull(),
    referenceStation: text("reference_station").notNull(),
    evaluationPeriod: text("evaluation_period").notNull(),
    updatedAt: text("updated_at").notNull(),
    scorecardJson: text("scorecard_json").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_verification_snapshots_region_updated").on(table.region, desc(table.updatedAt)),
  ],
);

export const alertRules = sqliteTable(
  "alert_rules",
  {
    id: text("id").primaryKey(),
    resortSlug: text("resort_slug").notNull(),
    bandKey: text("band_key").notNull().default("mid"),
    minSnow24hCm: real("min_snow_24h_cm").notNull().default(15.0),
    minPowderScore: real("min_powder_score").notNull().default(7.5),
    maxWindKph: real("max_wind_kph"),
    webhookUrl: text("webhook_url"),
    enabled: integer("enabled").notNull().default(1),
    lastTriggeredAt: text("last_triggered_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [index("idx_alert_rules_resort_enabled").on(table.resortSlug, asc(table.enabled))],
);

export const forecastLedger = sqliteTable(
  "forecast_ledger",
  {
    id: text("id").primaryKey(),
    resortSlug: text("resort_slug").notNull(),
    issuedAt: text("issued_at").notNull(),
    targetWindowStart: text("target_window_start").notNull(),
    targetWindowEnd: text("target_window_end").notNull(),
    horizonHours: integer("horizon_hours").notNull(),
    bandKey: text("band_key").notNull().default("mid"),
    cirqueP10Cm: real("cirque_p10_cm").notNull(),
    cirqueP50Cm: real("cirque_p50_cm").notNull(),
    cirqueP90Cm: real("cirque_p90_cm").notNull(),
    modelTotalsJson: text("model_totals_json").notNull(),
    edgeModelVersion: text("edge_model_version").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_forecast_ledger_resort_window").on(table.resortSlug, desc(table.targetWindowEnd)),
  ],
);

export const verificationScores = sqliteTable(
  "verification_scores",
  {
    id: text("id").primaryKey(),
    ledgerId: text("ledger_id").notNull(),
    resortSlug: text("resort_slug").notNull(),
    observedSnowCm: real("observed_snow_cm").notNull(),
    observedSweMm: real("observed_swe_mm"),
    cirqueErrorCm: real("cirque_error_cm").notNull(),
    crpsCm: real("crps_cm").notNull(),
    withinP10P90: integer("within_p10_p90").notNull(),
    rawModelErrorsJson: text("raw_model_errors_json").notNull(),
    scoredAt: text("scored_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_verification_scores_ledger").on(table.ledgerId),
    index("idx_verification_scores_resort_scored").on(table.resortSlug, desc(table.scoredAt)),
  ],
);
