// Relative imports: the live e2e spec loads this file outside the app's `@/` alias.
import { readLoggedOutMarker } from "../../api/wgw/logged-out-marker";
import { readStoragePolicyState } from "./storage-policy";

const ACCESS_TOKEN_KEY = "wgw.api.access_token";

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
  "wgw.device.answerPending",
  "wgw.offline.deviceContentSettings",
  // Appearance of the sign-in page and shell; no account data.
  "wgw.theme",
  // Sign-out bookkeeping: a flag. The `wgw.api.session_debug` ring is not kept: failures logged
  // before the wipe carry database names (`wgw-offline-<username>`), so `runSignOutWipe` removes it.
  "wgw.api.logged_out",
  // A random per-browser id and a device measurement; neither names an account.
  "wgw.rtc.browserId",
  "wgw.rtc.frames.encodeCost.v1",
  // Pacing timestamps of background sync in a tab that is still open; no ids, paths or names.
  "wgw.backgroundSync.heldUntil",
  "wgw.backgroundSync.nextSlotAt",
]);

/** Developer switches (`wgw.dev.*`) hold no account data. */
const KEPT_PREFIXES: readonly string[] = ["wgw.dev."];

export function isKeptOnSharedDevice(key: string): boolean {
  return KEPT_KEYS.has(key) || KEPT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * True once someone signed out of a shared device. A tab that stays open after the sign-out
 * must not write account data back to `localStorage`: the wipe runs once. Writes during a
 * signed-in shared session stay.
 */
export function sharedDeviceSignedOut(): boolean {
  // No profile counts as shared: a sign-out the user starts removes the device choice, and a
  // tab left open must not write account data back into a device that no longer has one.
  return readLoggedOutMarker() && readStoragePolicyState().profile !== "own";
}

/**
 * Removes every `localStorage` key that is not on the allowlist.
 * The wipe also removes `wgw.lock.*` fallback lock records; at sign-out that is a stated choice.
 */
export function wipeSharedDeviceLocalStorage(
  storage: Storage = window.localStorage,
  options: { keepSession?: boolean } = {},
): void {
  const doomed: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key === null || isKeptOnSharedDevice(key)) continue;
    // A forced clear runs on its own time: a person who signed in again meanwhile keeps the session.
    if (options.keepSession && key.startsWith("wgw.api.")) continue;
    doomed.push(key);
  }
  for (const key of doomed) storage.removeItem(key);
}

/**
 * A tab that stays open after someone signed out of a shared device wipes again whenever it is
 * about to write: once the sign-out has cleared the session (`storage` event of the access token
 * being removed), and on hide or close. The named writers also refuse to write; this catches the rest (fonts, sort order,
 * page setup and any writer added later) without a list of its own.
 */
export function installSharedDeviceSweep(target: Window = window): void {
  const sweep = () => {
    if (!sharedDeviceSignedOut()) return;
    // Only after the session is cleared: `wgwLogout` sets the logged-out marker first, then
    // releases push and revokes the server session with the access token still in storage.
    if (target.localStorage.getItem(ACCESS_TOKEN_KEY) !== null) return;
    wipeSharedDeviceLocalStorage(target.localStorage);
    // Writers that run in the same event (scroll memory on hide) go after this handler.
    setTimeout(() => {
      if (sharedDeviceSignedOut()) wipeSharedDeviceLocalStorage(target.localStorage);
    }, 0);
  };
  target.addEventListener("storage", (event) => {
    // The token going away is the end of the sign-out; other tabs hear it as a storage event.
    if (event.key === ACCESS_TOKEN_KEY && event.newValue === null) sweep();
  });
  target.addEventListener("pagehide", sweep);
  target.document.addEventListener("visibilitychange", sweep);
}

// Every tab that loads a writer of account-linked keys also loads this module.
if (typeof window !== "undefined") installSharedDeviceSweep(window);
