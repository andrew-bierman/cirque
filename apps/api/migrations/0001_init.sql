-- Cirque D1 Schema: forecast runs, verification snapshots, and alert rules

CREATE TABLE IF NOT EXISTS forecast_runs (
  id TEXT PRIMARY KEY,
  resort_slug TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  ml_model_version TEXT NOT NULL,
  cache_status TEXT NOT NULL,
  models_used TEXT NOT NULL,
  snow_24h_p50_cm REAL NOT NULL,
  snow_48h_p50_cm REAL NOT NULL,
  snow_7d_p50_cm REAL NOT NULL,
  powder_score REAL NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_forecast_runs_resort_generated
  ON forecast_runs (resort_slug, generated_at DESC);

CREATE TABLE IF NOT EXISTS verification_snapshots (
  id TEXT PRIMARY KEY,
  benchmark_name TEXT NOT NULL,
  region TEXT NOT NULL,
  reference_station TEXT NOT NULL,
  evaluation_period TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  scorecard_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_verification_snapshots_region_updated
  ON verification_snapshots (region, updated_at DESC);

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  resort_slug TEXT NOT NULL,
  band_key TEXT NOT NULL DEFAULT 'mid',
  min_snow_24h_cm REAL NOT NULL DEFAULT 15.0,
  min_powder_score REAL NOT NULL DEFAULT 7.5,
  max_wind_kph REAL,
  webhook_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_triggered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_alert_rules_resort_enabled
  ON alert_rules (resort_slug, enabled);
