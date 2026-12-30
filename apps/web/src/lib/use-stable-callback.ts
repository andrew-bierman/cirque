import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Returns a referentially stable function that always invokes the latest `fn`.
 * Lets parents pass inline handlers to `memo`'d children without defeating the memo.
 */
export function useStableCallback<Args extends unknown[], R>(
  fn: (...args: Args) => R,
): (...args: Args) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: Args) => ref.current(...args), []);
}
