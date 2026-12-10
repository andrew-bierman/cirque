-- Cirque D1 Schema: pre-event forecast ledger and post-event verification scores

CREATE TABLE IF NOT EXISTS forecast_ledger (
  id TEXT PRIMARY KEY,
  resort_slug TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  target_window_start TEXT NOT NULL,
  target_window_end TEXT NOT NULL,
  horizon_hours INTEGER NOT NULL,
  band_key TEXT NOT NULL DEFAULT 'mid',
  cirque_p10_cm REAL NOT NULL,
  cirque_p50_cm REAL NOT NULL,
  cirque_p90_cm REAL NOT NULL,
  model_totals_json TEXT NOT NULL,
  edge_model_version TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_forecast_ledger_resort_window
  ON forecast_ledger (resort_slug, target_window_end DESC);

CREATE TABLE IF NOT EXISTS verification_scores (
  id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  resort_slug TEXT NOT NULL,
  observed_snow_cm REAL NOT NULL,
  observed_swe_mm REAL,
  cirque_error_cm REAL NOT NULL,
  crps_cm REAL NOT NULL,
  within_p10_p90 INTEGER NOT NULL,
  raw_model_errors_json TEXT NOT NULL,
  scored_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_verification_scores_ledger
  ON verification_scores (ledger_id);

CREATE INDEX IF NOT EXISTS idx_verification_scores_resort_scored
  ON verification_scores (resort_slug, scored_at DESC);
