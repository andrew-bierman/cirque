import type { SeasonMode } from "@cirque/contracts";
import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

function normalizeHostname(hostname?: string | null): string {
  if (!hostname) {
    return "";
  }
  return hostname.trim().toLowerCase().replace(/:\d+$/, "");
}

/**
 * Determines whether Dual-Season Mountain Support is enabled for the current
 * domain or environment. Strictly disabled on `cirque.ski` / `*.cirque.ski`,
 * and enabled on `getcirque.*` or when `VITE_ENABLE_DUAL_SEASON === "true"`.
 */
export function isDualSeasonEnabled(
  hostname?: string | null,
  envFlag?: string | boolean | null,
): boolean {
  const host = normalizeHostname(
    hostname !== undefined
      ? hostname
      : typeof window !== "undefined"
        ? window.location.hostname
        : "",
  );

  if (host === "cirque.ski" || host.endsWith(".cirque.ski")) {
    return false;
  }

  if (
    host === "getcirque.com" ||
    host.endsWith(".getcirque.com") ||
    host.startsWith("getcirque.")
  ) {
    return true;
  }

  const flag =
    envFlag !== undefined
      ? envFlag
      : typeof import.meta !== "undefined" && import.meta.env
        ? import.meta.env.VITE_ENABLE_DUAL_SEASON
        : undefined;

  return flag === true || flag === "true";
}

export function useDualSeasonEnabled(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => isDualSeasonEnabled(),
    () => false,
  );
}

export function resolveEffectiveSeason(
  preferredSeason: SeasonMode,
  dualSeasonEnabled = isDualSeasonEnabled(),
): SeasonMode {
  return dualSeasonEnabled ? preferredSeason : "winter";
}
