import { AsyncLocalStorage } from "node:async_hooks";
import { setRequestScopeProvider } from "@cirque/weather-core";
import type { Env } from "../types";

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface RequestRuntimeContext {
  env: Env;
  executionCtx?: ExecutionContextLike;
}

const requestContextStorage = new AsyncLocalStorage<RequestRuntimeContext>();
setRequestScopeProvider(() => requestContextStorage.getStore());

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
 * Returns the active request's Cloudflare Worker context when running inside `runWithRequestRuntime`.
 */
export function getActiveRequestContext(): RequestRuntimeContext | undefined {
  return requestContextStorage.getStore();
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

/**
 * Caches settled values across requests for `ttlMs` while scoping in-flight promise
 * coalescing to the active Worker request context so distinct requests never share I/O promises.
 * A monotonic sequence guard plus `isEmpty` check ensures older or timed-out empty loads
 * never overwrite an unexpired non-empty cached value.
 */
export function createScopedTtlCache<T>(
  ttlMs: number,
  options?: { isEmpty?: (value: T) => boolean },
) {
  const isEmpty = options?.isEmpty ?? ((value: T) => value === null);
  let seqCounter = 0;
  let settled: { expires: number; value: T; seq: number } | undefined;
  let unscopedInFlight: Promise<T> | undefined;
  const scopedInFlight = new WeakMap<RequestRuntimeContext, Promise<T>>();

  return async (now: number, load: () => Promise<T>): Promise<T> => {
    if (settled && settled.expires > now) {
      return settled.value;
    }
    const scope = getActiveRequestContext();
    const existing = scope ? scopedInFlight.get(scope) : unscopedInFlight;
    if (existing) {
      return existing;
    }
    const seq = ++seqCounter;
    const expires = now + ttlMs;
    const promise = load()
      .then((value) => {
        const current = settled;
        const incomingEmpty = isEmpty(value);
        const shouldStore =
          !current ||
          now >= current.expires ||
          (!incomingEmpty &&
            (isEmpty(current.value) ||
              expires > current.expires ||
              (expires === current.expires && seq > current.seq)));
        if (shouldStore) {
          settled = { expires, value, seq };
        }
        return value;
      })
      .finally(() => {
        if (scope) {
          if (scopedInFlight.get(scope) === promise) {
            scopedInFlight.delete(scope);
          }
        } else if (unscopedInFlight === promise) {
          unscopedInFlight = undefined;
        }
      });
    if (scope) {
      scopedInFlight.set(scope, promise);
    } else {
      unscopedInFlight = promise;
    }
    return promise;
  };
}
