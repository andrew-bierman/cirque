import { useSyncExternalStore } from "react";

const TICK_MS = 60_000;

function subscribe(onTick: () => void): () => void {
  const timer = window.setInterval(onTick, TICK_MS / 2);
  document.addEventListener("visibilitychange", onTick);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onTick);
  };
}

// Rounded up, so that nothing looks newer than it is
const getMinute = () => Math.ceil(Date.now() / TICK_MS) * TICK_MS;

/** The time to the minute, kept up to date while the page is open. Null until the page hydrates. */
export function useNow(): number | null {
  return useSyncExternalStore(subscribe, getMinute, () => null);
}
