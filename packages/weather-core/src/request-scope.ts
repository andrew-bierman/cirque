/**
 * Workers cannot share a promise that does I/O between requests: once the request that created it
 * ends (finished or cancelled), workerd rejects every other request that awaits it, and its
 * `finally` cleanup may never run, so the dead promise stays in the map for the life of the isolate.
 * In-flight promise registries therefore live per request.
 */
let currentScope: () => object | undefined = () => undefined;
const UNSCOPED = {};

/** The host app says which request is running. Without one, all callers share a single scope. */
export function setRequestScopeProvider(provider: () => object | undefined): void {
  currentScope = provider;
}

/** Returns a getter for one `T` per request scope. */
export function perRequest<T>(create: () => T): () => T {
  const instances = new WeakMap<object, T>();
  return () => {
    const scope = currentScope() ?? UNSCOPED;
    let instance = instances.get(scope);
    if (instance === undefined) {
      instance = create();
      instances.set(scope, instance);
    }
    return instance;
  };
}
