import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * An event handler whose identity never changes, calling the latest `handler`. Use it for
 * handlers a memoised list row only calls on a click or a key, never while rendering:
 * a new inline function then no longer re-renders every row (#3270). The latest handler
 * is taken after commit, so a render React throws away never leaks into it.
 */
export function useStableHandler<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
