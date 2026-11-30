import { useEffect, useMemo } from "react";

const pendingDestroy = new WeakMap<object, ReturnType<typeof setTimeout>>();

/**
 * `useMemo` for an object that holds resources (a Web Worker, Yjs observers): it is
 * destroyed when the component unmounts or `deps` change. The destroy waits a tick, so
 * React StrictMode's mount → unmount → mount in development keeps the same instance
 * alive instead of leaving the component with a terminated worker.
 */
export function useOwned<T extends { destroy(): void }>(
  create: () => T,
  deps: readonly unknown[],
): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const owned = useMemo(create, deps);
  useEffect(() => {
    const pending = pendingDestroy.get(owned);
    if (pending !== undefined) {
      clearTimeout(pending);
      pendingDestroy.delete(owned);
    }
    return () => {
      pendingDestroy.set(
        owned,
        setTimeout(() => {
          pendingDestroy.delete(owned);
          owned.destroy();
        }, 0),
      );
    };
  }, [owned]);
  return owned;
}
