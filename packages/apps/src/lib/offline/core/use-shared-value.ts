import { useState } from "react";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/**
 * `next`, with every part equal to the value this hook returned last time kept as
 * that same object ({@link shareUnchanged}). A list re-derived after a sync page then
 * keeps the rows that did not change, so memoised rows below it skip their render (#3270).
 * Pass a memoised `next`: one that is new on every render is walked every render, and
 * with non-plain parts (a Date, a class instance) it never settles.
 */
export function useSharedValue<T>(next: T): T {
  // The input lives in state beside the held value, so a render React throws away cannot
  // advance the skip below while its `setState` is dropped.
  const [held, setHeld] = useState({ input: next, value: next });
  // The same input as the committed state: nothing to walk.
  if (next === held.input) return held.value;
  const shared = shareUnchanged(held.value, next);
  // Remember it for the next render (React's "state from the previous render" pattern).
  // Only when the value changed: an equal result must not schedule a render-phase update,
  // or an input that is new on every render would loop.
  if (shared !== held.value) setHeld({ input: next, value: shared });
  return shared;
}
