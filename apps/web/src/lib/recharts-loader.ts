let rechartsPromise: Promise<typeof import("recharts")> | null = null;

/** Lazily loads and caches the Recharts module so chart routes code-split cleanly. */
export function loadRecharts(): Promise<typeof import("recharts")> {
  if (!rechartsPromise) {
    rechartsPromise = import("recharts");
  }
  return rechartsPromise;
}
