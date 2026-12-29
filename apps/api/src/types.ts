import type { FetcherLike, OpenMeteoModelSpec } from "@cirque/weather-core";

export interface Env {
  UDOT_BULLETIN_CANARY?: string;
  CALTRANS_CHAIN_CANARY?: string;
  DB?: D1Database;
  FORECAST_BUCKET?: R2Bucket;
  ENVIRONMENT?: string;
  ENGINE_VERSION?: string;
  ML_MODEL_VERSION?: string;
}

export interface RuntimeDeps {
  fetchFn?: FetcherLike;
  /** The clock the track record counts recent days from. */
  now?: () => number;
}

export interface AppBindings {
  Bindings: Env;
}

export type { OpenMeteoModelSpec };
