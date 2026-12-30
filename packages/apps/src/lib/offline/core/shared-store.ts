import { useRef, useSyncExternalStore } from "react";
import { shareUnchanged } from "@/lib/offline/core/stable-rows";

/**
 * A small value store outside React, for synced data that many pages land in (#3270).
 *
 * Holding a growing list in a component's state re-renders that whole component, and
 * everything below it, for every sync page. Keep the list here instead and let each
 * reader select only what it shows with {@link useStoreSelector}: a page that does not
 * change a reader's selection does not render it.
 */
export type SharedStore<T> = {
  get(): T;
  /** Merges `next` in with {@link shareUnchanged}: unchanged parts keep their identity. */
  set(next: T): void;
  subscribe(listener: () => void): () => void;
};

export function createSharedStore<T>(initial: T): SharedStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const shared = shareUnchanged(value, next);
      if (shared === value) return;
      value = shared;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * `select(store.get())`, re-rendering only when the selection changes. A new selection
 * that `isEqual` the last one comes back as the last one, so readers below stay put.
 * Pass a stable `select` (module level or `useCallback`): a new one selects again.
 */
export function useStoreSelector<T, S>(
  store: SharedStore<T>,
  select: (value: T) => S,
  isEqual: (prev: S, next: S) => boolean = Object.is,
): S {
  const last = useRef<{
    store: SharedStore<T>;
    value: T;
    select: (value: T) => S;
    selected: S;
  } | null>(null);
  const getSelection = (): S => {
    const value = store.get();
    const memo = last.current;
    if (memo && memo.store === store && memo.value === value && memo.select === select) {
      return memo.selected;
    }
    const next = select(value);
    const selected =
      memo && memo.store === store && isEqual(memo.selected, next) ? memo.selected : next;
    last.current = { store, value, select, selected };
    return selected;
  };
  return useSyncExternalStore(store.subscribe, getSelection, getSelection);
}
