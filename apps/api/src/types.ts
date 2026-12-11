import type { FetcherLike } from "./pipeline/fetch-types";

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
}

export interface AppBindings {
  Bindings: Env;
}

export interface OpenMeteoModelSpec {
  openMeteoId: string;
  modelId: string;
  displayName: string;
  provider: string;
  resolutionKm: number;
  baseWeight: number;
}
