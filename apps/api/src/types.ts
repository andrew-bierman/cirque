import type { FetcherLike } from "./pipeline/fetch-types";

export interface Env {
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
  usOnly?: boolean;
}
