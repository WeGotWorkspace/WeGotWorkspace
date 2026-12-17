/**
 * What `localStorage` may still hold after signing out of a shared device (Epic #2642).
 *
 * An allowlist, not a list of keys to remove: a key someone adds later is wiped on a shared
 * device unless it is added here on purpose, and the live spec `storage-shared-profile`
 * fails if anything outside this list survives. Everything else can carry ids, paths, names
 * or choices of the person who signed out (calendar and teammate selections, document paths,
 * sort and filter choices, the Project filter, remembered usernames, caches).
 */
const KEPT_KEYS: ReadonlySet<string> = new Set([
  // The device itself: which profile it has and how the old release reads its settings.
  "wgw.device.storagePolicy",
  "wgw.offline.deviceContentSettings",
  // Appearance of the sign-in page and shell; no account data.
  "wgw.theme",
  // Sign-out bookkeeping: a flag, and a ring of reasons and timestamps without ids or names.
  "wgw.api.logged_out",
  "wgw.api.session_debug",
  // A random per-browser id and a device measurement; neither names an account.
  "wgw.rtc.browserId",
  "wgw.rtc.frames.encodeCost.v1",
]);

/** Developer switches (`wgw.dev.*`) hold no account data. */
const KEPT_PREFIXES: readonly string[] = ["wgw.dev."];

export function isKeptOnSharedDevice(key: string): boolean {
  return KEPT_KEYS.has(key) || KEPT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** Removes every `localStorage` key that is not on the allowlist. */
export function wipeSharedDeviceLocalStorage(storage: Storage = window.localStorage): void {
  const doomed: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && !isKeptOnSharedDevice(key)) doomed.push(key);
  }
  for (const key of doomed) storage.removeItem(key);
}
