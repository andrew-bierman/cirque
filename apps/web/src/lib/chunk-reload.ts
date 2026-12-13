const CHUNK_LOAD_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk .* failed/i;
const CHUNK_RELOAD_KEY = "cirque:chunk-reload";
const CHUNK_RELOAD_WINDOW_MS = 15_000;

export function isChunkLoadError(err: unknown): boolean {
  if (!err) {
    return false;
  }
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" &&
            "message" in err &&
            typeof (err as { message: unknown }).message === "string"
          ? (err as { message: string }).message
          : "";
  return CHUNK_LOAD_ERROR_PATTERN.test(message);
}

export function tryChunkReload(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const lastReload = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    if (lastReload && Date.now() - Number(lastReload) < CHUNK_RELOAD_WINDOW_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Ignore sessionStorage restrictions and proceed to reload once.
  }
  window.location.reload();
  return true;
}
