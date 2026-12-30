import { useState } from "react";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/**
 * `next`, with every part equal to the value this hook returned last time kept as
 * that same object ({@link shareUnchanged}). A list re-derived after a sync page then
 * keeps the rows that did not change, so memoised rows below it skip their render (#3270).
 */
export function useSharedValue<T>(next: T): T {
  const [held, setHeld] = useState(next);
  const shared = shareUnchanged(held, next);
  // Remember it for the next render (React's "state from the previous render" pattern).
  if (shared !== held) setHeld(() => shared);
  return shared;
}
