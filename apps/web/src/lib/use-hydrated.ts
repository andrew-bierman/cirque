import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

/** Returns true on the client after hydration and false during SSR without a mount-effect setState. */
export function useIsHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}
