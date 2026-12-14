import { type RefObject, useEffect, useState } from "react";

let rechartsPromise: Promise<typeof import("recharts")> | null = null;

/** Lazily loads and caches the Recharts module so chart routes code-split cleanly. */
export function loadRecharts(): Promise<typeof import("recharts")> {
  if (!rechartsPromise) {
    rechartsPromise = import("recharts");
  }
  return rechartsPromise;
}

/**
 * Defers heavy below-the-fold chart hydration until the container approaches the viewport
 * (with a fallback to immediate mount when IntersectionObserver is unavailable).
 */
export function useDeferredRecharts(ref: RefObject<HTMLElement | null>): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (ready) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setReady(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setReady(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [ready, ref]);

  return ready;
}
