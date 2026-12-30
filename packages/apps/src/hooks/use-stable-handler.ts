import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A function with one identity for the component's life that calls the latest
 * `handler`. For event handlers handed to memoised rows: a new closure each render
 * would repaint every row. Call it from events, not while rendering.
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
