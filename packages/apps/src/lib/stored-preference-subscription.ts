/**
 * Subscribe to a preference kept in localStorage: `changeEvent` on `window` for writes in this
 * tab, the `storage` event for writes in other tabs. Server-safe (no window → no-op).
 */
export function subscribeStoredPreference(
  storageKey: string,
  changeEvent: string,
  listener: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey) listener();
  };
  window.addEventListener(changeEvent, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener("storage", onStorage);
  };
}
