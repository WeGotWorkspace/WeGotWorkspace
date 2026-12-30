import { useRef, useState } from "react";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/**
 * `next`, with every part equal to the value this hook returned last time kept as
 * that same object ({@link shareUnchanged}). A list re-derived after a sync page then
 * keeps the rows that did not change, so memoised rows below it skip their render (#3270).
 * Pass a memoised `next`: one that is new on every render is walked every render, and
 * with non-plain parts (a Date, a class instance) it never settles.
 */
export function useSharedValue<T>(next: T): T {
  const [held, setHeld] = useState(next);
  const lastInput = useRef(next);
  // The same input as last render: nothing to walk.
  if (next === lastInput.current) return held;
  lastInput.current = next;
  const shared = shareUnchanged(held, next);
  // Remember it for the next render (React's "state from the previous render" pattern).
  if (shared !== held) setHeld(() => shared);
  return shared;
}
