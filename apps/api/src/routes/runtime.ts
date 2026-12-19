import { AsyncLocalStorage } from "node:async_hooks";
import type { Env } from "../types";

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface RequestRuntimeContext {
  env: Env;
  executionCtx?: ExecutionContextLike;
}

const requestContextStorage = new AsyncLocalStorage<RequestRuntimeContext>();

/**
 * Runs an async request handler with Cloudflare Worker env and executionCtx bound.
 */
export function runWithRequestRuntime<T>(
  ctx: RequestRuntimeContext,
  fn: () => Promise<T>,
): Promise<T> {
  return requestContextStorage.run(ctx, fn);
}

/**
 * Returns the active request's Cloudflare Worker env and executionCtx.
 */
export function getRequestRuntime(): RequestRuntimeContext {
  return requestContextStorage.getStore() ?? { env: {} };
}

/**
 * Returns the active request's runtime context object if running inside a request, or undefined.
 */
export function getRequestScopeKey(): RequestRuntimeContext | undefined {
  return requestContextStorage.getStore();
}

/**
 * Returns a waitUntil callback when running inside a Worker ExecutionContext.
 */
export function getWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  const { executionCtx } = getRequestRuntime();
  if (executionCtx && typeof executionCtx.waitUntil === "function") {
    return (promise: Promise<unknown>) => executionCtx.waitUntil(promise);
  }
  return undefined;
}
