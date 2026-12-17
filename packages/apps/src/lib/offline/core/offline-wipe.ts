import {
  forgetAccountOrigin,
  isExternalAccount,
  keepsNoOfflineCopy,
} from "@/lib/api/wgw/external-account";
import {
  appendLogoutStepFailure,
  appendSessionCleared,
  clearSessionDebugRing,
} from "@/lib/api/wgw/session-debug";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  LEGACY_DEVICE_SETTINGS_KEY,
  STORAGE_APPS,
  readStoragePolicyState,
  removeDeviceChoice,
} from "@/lib/offline/core/storage-policy";
import { wipeSharedDeviceLocalStorage } from "@/lib/offline/core/shared-device-local-storage";
import { getUnsavedInMemory } from "@/lib/offline/core/unsaved-in-memory";
import { isCrossTabLockTimeout, withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import { forgetPushScopes } from "@/lib/notifications/push-scope";
import { PUSH_SUBSCRIBE_LOCK } from "@/lib/api/wgw/push-subscribe-lock";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { PROJECTS_CACHE_KEY } from "@/lib/projects/projects-store";
import { PROJECT_FILTER_STORAGE_KEY } from "@/lib/projects/project-filter";
import { ERROR_DIAGNOSTICS_DB_NAME } from "@/lib/diagnostics/error-diagnostics-store";

export const OFFLINE_DB_PREFIX = "wgw-offline-";
const OFFLINE_STORAGE_PREFIX = "wgw.offline.";
export const OFFLINE_USERNAME_SUFFIX = ".username";
/** Notes and the Docs path-key fallback. Nothing else on this origin uses it. */
const COLLAB_DB_SUFFIX = ":v2";
/** Docs identity database (`nodeId` + `:v3`). Notes does not use this suffix. */
export const DOCS_IDENTITY_DB_SUFFIX = ":v3";
export const DRIVE_ENTRIES_STORE = "drive_entries";
export const NOTES_STORE = "notes_notes";
export const DOCS_STORE = "docs_availability";
export const OUTBOX_STORE = "outbox";
export const UPLOAD_ITEMS_STORE = "drive_upload_items";
/**
 * y-indexeddb object store for custom values. The logout test writes
 * `PENDING_SERVER_SAVE_KEY` through `IndexeddbPersistence.set`, so a rename
 * of this store fails that test instead of returning a silent zero.
 */
const COLLAB_CUSTOM_STORE = "custom";
const INDEXED_DB_STEP_TIMEOUT_MS = 2_000;
/** How long a domain wipe waits for the syncs of one account before it gives up. */
export const WIPE_LOCK_WAIT_MS = 30_000;
/**
 * A subscribe run sees the logged-out marker and stops at its next await, so
 * the lock is usually free at once. A run stuck in a hung subscribe() keeps it
 * up to its own 15 s limit; logout does not wait that long.
 */
const PUSH_LOCK_WAIT_MS = 5_000;

type AuthorizedFetch = (path: string, init?: RequestInit) => Promise<Response>;
type AccountKeyFromUsername = (username: string) => string;

/** Run one logout step without letting its failure skip the remaining steps. */
export async function runLogoutStep(step: () => Promise<void>, label: string): Promise<void> {
  try {
    await step();
  } catch (error) {
    appendLogoutStepFailure(label, error);
  }
}

async function forgetPushScopesBounded(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, INDEXED_DB_STEP_TIMEOUT_MS);
  });
  try {
    await Promise.race([forgetPushScopes().catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Delete the server push row, then drop the browser subscription.
 * `navigator.serviceWorker.ready` never settles when no worker is registered,
 * which would block the rest of logout, so this uses `getRegistration()`.
 */
export async function releasePushOnLogout(authorizedFetch: AuthorizedFetch): Promise<void> {
  // Wait for a subscribe run that already started, so its POST cannot land
  // after the DELETE below. Logout sets the marker first, so later runs stop.
  try {
    await withCrossTabLock(PUSH_SUBSCRIBE_LOCK, () => releasePush(authorizedFetch), {
      maxWaitMs: PUSH_LOCK_WAIT_MS,
    });
  } catch (error) {
    if (!isCrossTabLockTimeout(error)) throw error;
    await releasePush(authorizedFetch);
  }
}

async function releasePush(authorizedFetch: AuthorizedFetch): Promise<void> {
  // The next sign-in on this device must not post the previous account's
  // app scopes, or `/` recorded while this app was on /logout (#1606).
  // A stalled IndexedDB open never rejects, so bound it: logout must go on.
  await forgetPushScopesBounded();
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  const endpoint = subscription.endpoint.trim();
  if (endpoint) {
    try {
      await deleteServerPushSubscription(authorizedFetch, endpoint);
    } catch (error) {
      await subscription.unsubscribe().catch(() => undefined);
      throw error;
    }
  }
  await subscription.unsubscribe();
}

/**
 * Sign-out step, before the session is revoked: other tabs drop their memory first, so none can
 * still sync or save the previous account's work. A tab that stays announced and does not answer
 * blocks the sign-out, which the caller can retry; a tab that closed meanwhile does not. Runs
 * outside runLogoutStep so a blocked sign-out is not skipped; `onBlocked` runs before the throw.
 */
export async function wipeOtherTabsBeforeSignOut(onBlocked: () => void): Promise<void> {
  const { wipeMemoryInOtherTabs } = await import("@/lib/offline/core/memory-wipe-broadcast");
  if (await wipeMemoryInOtherTabs()) return;
  const { otherMemoryTabIds } = await import("@/lib/offline/core/memory-tab-presence");
  if ((await otherMemoryTabIds()).length > 0) {
    onBlocked();
    throw new Error("Another tab still holds unsent changes and did not clear them.");
  }
}

/**
 * Close and delete every offline account database, every note and document
 * collab room, the recent errors kept for Copy diagnostics, and the remembered
 * usernames. The account database includes the outbox and every collab room,
 * including document and note bodies that were never saved. The logout screen
 * counts that work and asks before it calls this.
 */
export async function wipeOfflineAccountData(
  options: { keepSession?: boolean } = {},
): Promise<void> {
  const Dexie = (await import("dexie")).default;
  const { resetOfflineDatabaseCache } = await import("@/lib/offline/core/offline-db");
  // Sign-out wipes the upload queue too; stop uploading before its database goes away.
  const { stopAllDriveUploaders } = await import("@/lib/offline/drive/upload/drive-upload-runner");
  await stopAllDriveUploaders();
  const { resetSharedDriveUploadQueueWatches } =
    await import("@/lib/offline/drive/upload/drive-upload-queue-watch");
  resetSharedDriveUploadQueueWatches();
  const names = await databasesToWipe();
  resetOfflineDatabaseCache();
  const failure = await deleteDatabases(Dexie, names);
  // What an app in mode `off` holds in this tab goes too, and is counted as unsent above.
  const { wipeAllMemory } = await import("@/lib/offline/core/memory-offline-data");
  await wipeAllMemory();
  // Other tabs hold their own memory; the previous account's rows must not stay in any of them.
  const { wipeMemoryInOtherTabs } = await import("@/lib/offline/core/memory-wipe-broadcast");
  await wipeMemoryInOtherTabs();
  removeOfflineLocalStorageKeys();
  // The Project filter choice and the in-memory Projects belong to the account that signed out.
  if (typeof window !== "undefined") window.localStorage.removeItem(PROJECT_FILTER_STORAGE_KEY);
  (await import("@/lib/projects/projects-store")).resetProjectsStore();
  // A shared device keeps nothing of the account but an allowlist of device keys (view prefs,
  // selections, scroll and filter memory carry ids, paths and names). An own device keeps them.
  if (typeof window !== "undefined" && readStoragePolicyState().profile === "shared") {
    wipeSharedDeviceLocalStorage(window.localStorage, options);
  }
  if (failure) throw failure;
}

/**
 * The sign-out the user starts. Signing out means they no longer want their identity and data
 * exposed in this browser: the account data goes, then every account-linked localStorage key
 * (not just on a shared device), the session-debug ring (it names account databases) and the
 * device choice itself. The next sign-in, by anyone, is asked "Whose device is this?". A session
 * that ends by itself does not come through here and keeps the choice.
 */
export async function runSignOutWipe(): Promise<void> {
  await runLogoutStep(wipeOfflineAccountData, "wipe");
  clearSessionDebugRing();
  wipeSharedDeviceLocalStorage();
  removeDeviceChoice();
}

/** Delete each database; a failure does not skip the rest. Returns the last failure, if any. */
async function deleteDatabases(
  Dexie: typeof import("dexie").default,
  names: string[],
): Promise<unknown> {
  let failure: unknown = null;
  for (const name of names) {
    try {
      await Dexie.delete(name);
    } catch (error) {
      failure = error;
    }
  }
  return failure;
}

/**
 * Unsynced work the next logout wipe discards, on every account database on
 * this device. The wipe deletes all of them, so the number is device-wide:
 * outbox rows plus collab rooms that still hold an unsaved body, and what an app in mode
 * `off` holds only in this tab's memory.
 */
export async function countDiscardedUnsyncedChanges(): Promise<number> {
  const targets = await collectWipeTargets();
  let total = 0;
  for (const name of targets.accountNames) {
    total += await countObjectStore(name, OUTBOX_STORE);
  }
  total += await countPendingCollabRooms(collabNamesToCount(targets));
  for (const app of STORAGE_APPS) total += getUnsavedInMemory(app).count;
  // The sign-out screen is a page of its own: what other tabs hold in memory is theirs to report.
  const { countUnsavedInOtherTabs } = await import("@/lib/offline/core/memory-wipe-broadcast");
  total += await countUnsavedInOtherTabs();
  return total;
}

/**
 * Files in the Drive upload queue (#1522) on every account database on this
 * device: the logout wipe drops them before they reach the server.
 */
export async function countDiscardedQueuedUploads(): Promise<number> {
  const accountNames = await accountNamesFromListing(await listIndexedDatabaseNames());
  let total = 0;
  for (const name of accountNames) {
    total += await countObjectStore(name, UPLOAD_ITEMS_STORE);
  }
  // With Drive in mode `off` the queue lives in this tab's memory, not in the browser listing.
  // Those rows are not part of `getUnsavedInMemory`, so they are counted only here.
  const { memoryOfflineDatabases } = await import("@/lib/offline/core/offline-db");
  for (const db of memoryOfflineDatabases()) {
    if (db.app === "drive") total += await db.table(UPLOAD_ITEMS_STORE).count();
  }
  return total;
}

/**
 * `addCollabNames` adds `room`, `/room`, and `room:v2` for every cached note.
 * Opening a missing name creates a database, so when `indexedDB.databases()`
 * returned a listing the count only opens names that are actually there.
 * Without a listing, the derived names are still opened.
 */
function collabNamesToCount(targets: WipeTargets): string[] {
  if (!targets.listedNames) return targets.collabNames;
  const present = new Set(targets.listedNames);
  return targets.collabNames.filter((name) => present.has(name));
}

async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

/**
 * Inlined from `unsubscribePush` in `notifications.ts`. That module imports
 * `wgwFetch` from `http.ts`, and logout imports this file, so calling it
 * here would cycle.
 */
async function deleteServerPushSubscription(
  authorizedFetch: AuthorizedFetch,
  endpoint: string,
): Promise<void> {
  const res = await authorizedFetch("/notifications/push/subscriptions", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  if (!res.ok) {
    throw new Error(`DELETE push subscription failed (${res.status})`);
  }
}

type WipeTargets = {
  accountNames: string[];
  collabNames: string[];
  /** Null when `indexedDB.databases()` is missing or rejects. */
  listedNames: string[] | null;
};

async function databasesToWipe(): Promise<string[]> {
  const targets = await collectWipeTargets();
  return [...targets.accountNames, ...targets.collabNames, ERROR_DIAGNOSTICS_DB_NAME];
}

async function collectWipeTargets(): Promise<WipeTargets> {
  const listed = await listIndexedDatabaseNames();
  const accountNames = await accountNamesFromListing(listed);
  const collabNames = new Set<string>();
  for (const roomKey of await roomKeysFromAccountDatabases(accountNames)) {
    addCollabNames(collabNames, roomKey);
  }
  for (const nodeId of await nodeIdsFromAccountDatabases(accountNames)) {
    collabNames.add(`${nodeId}${DOCS_IDENTITY_DB_SUFFIX}`);
  }
  if (listed) {
    for (const name of listed) {
      if (isDocsIdentityDatabaseName(name)) collabNames.add(name);
      const roomKey = roomKeyFromListedCollabDatabase(name);
      if (roomKey) addCollabNames(collabNames, roomKey);
    }
  }
  return { accountNames, collabNames: [...collabNames], listedNames: listed };
}

/**
 * Account databases this logout will delete.
 * When `indexedDB.databases()` is missing or rejects, only databases whose
 * usernames are still in localStorage are reached. Collab rooms then come from
 * the notes and docs tables in those databases, so a `:v2` room that is not
 * referenced there survives. The logout test that removes `databases()` covers
 * that narrower path.
 */
export async function accountNamesFromListing(listed: string[] | null): Promise<string[]> {
  if (listed) return listed.filter((name) => name.startsWith(OFFLINE_DB_PREFIX));
  const { offlineAccountKeyFromUsername } = await import("@/lib/offline/core/offline-db");
  return databaseNamesFromRememberedUsernames(offlineAccountKeyFromUsername);
}

function databaseNamesFromRememberedUsernames(
  accountKeyFromUsername: AccountKeyFromUsername,
): string[] {
  if (typeof window === "undefined") return [];
  const names = new Set<string>();
  for (const key of offlineStorageKeys()) {
    if (!key.endsWith(OFFLINE_USERNAME_SUFFIX)) continue;
    const username = window.localStorage.getItem(key);
    if (username == null) continue;
    names.add(`${OFFLINE_DB_PREFIX}${accountKeyFromUsername(username)}`);
  }
  return [...names];
}

async function roomKeysFromAccountDatabases(accountNames: string[]): Promise<string[]> {
  const keys: string[] = [];
  for (const name of accountNames) {
    try {
      keys.push(...(await readObjectStoreKeys(name, NOTES_STORE)));
      keys.push(...(await readObjectStoreKeys(name, DOCS_STORE)));
    } catch (error) {
      appendLogoutStepFailure("collab-rooms", error);
    }
  }
  return keys;
}

/** Current `:v2` name plus the pre-v2 names from `docsCollabLegacyIndexedDbKeys`. */
export function addCollabNames(names: Set<string>, roomKey: string): void {
  const room = roomKey.trim().replace(/^\/+/, "");
  if (!room || room.startsWith(OFFLINE_DB_PREFIX)) return;
  names.add(`${room}${COLLAB_DB_SUFFIX}`);
  names.add(room);
  names.add(`/${room}`);
}

function isDocsIdentityDatabaseName(name: string): boolean {
  return name.endsWith(DOCS_IDENTITY_DB_SUFFIX) && !name.startsWith(OFFLINE_DB_PREFIX);
}

function roomKeyFromListedCollabDatabase(name: string): string | null {
  if (!name.endsWith(COLLAB_DB_SUFFIX) || name.startsWith(OFFLINE_DB_PREFIX)) return null;
  const room = name.slice(0, -COLLAB_DB_SUFFIX.length);
  return room ? room : null;
}

async function nodeIdsFromAccountDatabases(accountNames: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of accountNames) {
    try {
      ids.push(...(await readNodeIds(name, DOCS_STORE)));
      ids.push(...(await readNodeIds(name, DRIVE_ENTRIES_STORE)));
    } catch (error) {
      appendLogoutStepFailure("collab-rooms", error);
    }
  }
  return ids;
}

export function readNodeIds(databaseName: string, storeName: string): Promise<string[]> {
  const missing: string[] = [];
  return openStore(databaseName, storeName, missing, (store, done, fail) => {
    const request = store.getAll();
    request.onerror = () => fail(request.error ?? new Error(`read ${storeName} failed`));
    request.onsuccess = () => {
      const rows = Array.isArray(request.result) ? request.result : [];
      done(
        rows.flatMap((row) => {
          if (!row || typeof row !== "object" || !("nodeId" in row)) return [];
          const nodeId = row.nodeId;
          return typeof nodeId === "string" && nodeId.trim() ? [nodeId.trim()] : [];
        }),
      );
    };
  });
}

/** One room counts once, even when both the `:v2` database and a legacy name have the flag. */
export async function countPendingCollabRooms(databaseNames: string[]): Promise<number> {
  const rooms = new Set<string>();
  for (const name of databaseNames) {
    if (!(await collabDatabaseHasPendingSave(name))) continue;
    rooms.add(collabRoomKeyFromDatabaseName(name));
  }
  return rooms.size;
}

function collabRoomKeyFromDatabaseName(name: string): string {
  const withoutVersion = name.endsWith(COLLAB_DB_SUFFIX)
    ? name.slice(0, -COLLAB_DB_SUFFIX.length)
    : name.endsWith(DOCS_IDENTITY_DB_SUFFIX)
      ? name.slice(0, -DOCS_IDENTITY_DB_SUFFIX.length)
      : name;
  return withoutVersion.replace(/^\/+/, "");
}

/**
 * Logout reads the y-indexeddb `custom` store directly so a stuck Y.Doc sync
 * cannot hang the wipe. Docs prune and Notes use `collabIndexedDbHasPendingServerSave`.
 */
export async function collabDatabaseHasPendingSave(databaseName: string): Promise<boolean> {
  const value = await readObjectStoreValue(
    databaseName,
    COLLAB_CUSTOM_STORE,
    PENDING_SERVER_SAVE_KEY,
  );
  return Boolean(value);
}

function readObjectStoreValue(
  databaseName: string,
  storeName: string,
  key: string,
): Promise<unknown> {
  return openStore(databaseName, storeName, undefined, (store, done, fail) => {
    const request = store.get(key);
    request.onerror = () => fail(request.error ?? new Error(`read ${storeName} failed`));
    request.onsuccess = () => done(request.result);
  });
}

export async function listIndexedDatabaseNames(): Promise<string[] | null> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
  try {
    const rows = await indexedDB.databases();
    return rows.flatMap((row) => (row.name ? [row.name] : []));
  } catch {
    return null;
  }
}

export function readObjectStoreKeys(databaseName: string, storeName: string): Promise<string[]> {
  const missing: string[] = [];
  return openStore(databaseName, storeName, missing, (store, done, fail) => {
    const request = store.getAllKeys();
    request.onerror = () => fail(request.error ?? new Error(`read ${storeName} failed`));
    request.onsuccess = () => {
      done(request.result.flatMap((key) => (typeof key === "string" ? [key] : [])));
    };
  });
}

export function countObjectStore(databaseName: string, storeName: string): Promise<number> {
  return openStore(databaseName, storeName, 0, (store, done, fail) => {
    const request = store.count();
    request.onerror = () => fail(request.error ?? new Error(`count ${storeName} failed`));
    request.onsuccess = () => done(request.result);
  });
}

export function openStore<T>(
  databaseName: string,
  storeName: string,
  missing: T,
  read: (store: IDBObjectStore, done: (value: T) => void, fail: (error: unknown) => void) => void,
): Promise<T> {
  return openExistingDatabase(databaseName).then((db) => {
    if (!db || !db.objectStoreNames.contains(storeName)) {
      db?.close();
      return missing;
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        fail(new Error(`read ${storeName} timed out`));
      }, INDEXED_DB_STEP_TIMEOUT_MS);
      const finish = (value: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        db.close();
        resolve(value);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        db.close();
        reject(error);
      };
      const tx = db.transaction(storeName, "readonly");
      tx.onabort = () => fail(tx.error ?? new Error(`read ${storeName} aborted`));
      tx.onerror = () => fail(tx.error ?? new Error(`read ${storeName} failed`));
      read(tx.objectStore(storeName), finish, fail);
    });
  });
}

/**
 * `indexedDB.open` creates a missing database. Abort that upgrade so a count
 * or room-key read cannot leave an empty database behind when logout is cancelled.
 */
function openExistingDatabase(databaseName: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      fail(new Error(`open ${databaseName} timed out`));
    }, INDEXED_DB_STEP_TIMEOUT_MS);
    const finish = (value: IDBDatabase | null) => {
      if (settled) {
        value?.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const request = indexedDB.open(databaseName);
    let created = false;
    request.onupgradeneeded = () => {
      created = true;
      request.transaction?.abort();
    };
    request.onblocked = () => {
      fail(new Error(`open ${databaseName} blocked`));
    };
    request.onerror = () => {
      if (created || request.error?.name === "AbortError") {
        finish(null);
        return;
      }
      fail(request.error ?? new Error(`open ${databaseName} failed`));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (!created) {
        finish(db);
        return;
      }
      db.close();
      const drop = indexedDB.deleteDatabase(databaseName);
      drop.onsuccess = () => finish(null);
      drop.onerror = () => finish(null);
    };
  });
}

function removeOfflineLocalStorageKeys(): void {
  if (typeof window === "undefined") return;
  for (const key of offlineStorageKeys()) {
    window.localStorage.removeItem(key);
  }
}

export function offlineStorageKeys(): string[] {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    // The previous release still reads this key; without it that release turns body sync on.
    if (key === LEGACY_DEVICE_SETTINGS_KEY) continue;
    if (key?.startsWith(OFFLINE_STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}

/**
 * The session was cleared: records it. On a shared device a forced clear wipes everything; an
 * external account's copies go as below.
 * An external account's session ends when its last grant goes (Epic #2840), so its copies go
 * with it; other accounts' copies on this browser stay. Sign-out (`user_initiated`) runs the
 * confirmed device-wide wipe on its own path.
 */
export function onSessionCleared(
  reason: string,
  hadRefreshExpiry: boolean,
  username: string | null,
): void {
  // The sign-out the user starts leaves no ring entry: the ring is removed with the account data.
  if (reason !== "user_initiated")
    appendSessionCleared(reason, readBrowserOnline(), hadRefreshExpiry);
  // A shared device keeps nothing: every forced sign-out (expired session, server rejection)
  // wipes the device, unsent work included, because it cannot ask. An own device keeps its data.
  if (reason !== "user_initiated" && readStoragePolicyState().profile === "shared") {
    void runLogoutStep(() => wipeOfflineAccountData({ keepSession: true }), "shared-device-wipe");
  } else if (
    // A collaborator's copy outlives a local expiry (`refresh_expired`, `retry_cap_exceeded`):
    // the grant may be live and the outbox still unsynced. Only a server rejection wipes it.
    reason !== "user_initiated" &&
    username &&
    isExternalAccount() &&
    (keepsNoOfflineCopy() || reason === "401_online")
  ) {
    void runLogoutStep(() => wipeOfflineAccountDataFor(username), "external-account-wipe");
  }
  // Keep the collaborator flag unless the user signed out: the next `/me` still sees "1" → false.
  forgetAccountOrigin(reason !== "user_initiated");
}

/**
 * Deletes only what one account kept on this device: its offline database, the collab rooms
 * that database names, and the remembered `wgw.offline.*` keys that hold its username. For an
 * external account that lost access (Epic #2840); sign-out keeps `wipeOfflineAccountData`.
 */
export async function wipeOfflineAccountDataFor(username: string): Promise<void> {
  const owner = username.trim();
  if (!owner) return;
  const Dexie = (await import("dexie")).default;
  const { offlineAccountKeyFromUsername, resetOfflineDatabaseCache } =
    await import("@/lib/offline/core/offline-db");
  const accountName = `${OFFLINE_DB_PREFIX}${offlineAccountKeyFromUsername(owner)}`;
  const collabNames = new Set<string>();
  for (const roomKey of await roomKeysFromAccountDatabases([accountName])) {
    addCollabNames(collabNames, roomKey);
  }
  for (const nodeId of await nodeIdsFromAccountDatabases([accountName])) {
    collabNames.add(`${nodeId}${DOCS_IDENTITY_DB_SUFFIX}`);
  }
  resetOfflineDatabaseCache();
  const failure = await deleteDatabases(Dexie, [accountName, ...collabNames]);
  if (typeof window !== "undefined") {
    for (const key of offlineStorageKeys()) {
      if (window.localStorage.getItem(key) === owner) window.localStorage.removeItem(key);
    }
    removeProjectsCacheOf(owner);
  }
  if (failure) throw failure;
}

function removeProjectsCacheOf(owner: string): void {
  try {
    const raw = window.localStorage.getItem(PROJECTS_CACHE_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw) as { username?: unknown };
    if (cached.username === owner) window.localStorage.removeItem(PROJECTS_CACHE_KEY);
  } catch {
    // Unreadable cache: nothing of it can be attributed to the owner.
  }
}
