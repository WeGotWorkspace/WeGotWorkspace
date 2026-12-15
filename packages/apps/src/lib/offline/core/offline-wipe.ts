import { forgetAccountOrigin, isExternalAccount } from "@/lib/api/wgw/external-account";
import { appendLogoutStepFailure, appendSessionCleared } from "@/lib/api/wgw/session-debug";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { LEGACY_DEVICE_SETTINGS_KEY, appForOfflineDomain } from "@/lib/offline/core/storage-policy";
import { inboundLockName, outboxLockName } from "@/lib/offline/core/connectivity-sync-runner";
import { isCrossTabLockTimeout, withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import { forgetPushScopes } from "@/lib/notifications/push-scope";
import { PUSH_SUBSCRIBE_LOCK } from "@/lib/api/wgw/push-subscribe-lock";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { PROJECT_FILTER_STORAGE_KEY } from "@/lib/projects/project-filter";
import { ERROR_DIAGNOSTICS_DB_NAME } from "@/lib/diagnostics/error-diagnostics-store";

const OFFLINE_DB_PREFIX = "wgw-offline-";
const OFFLINE_STORAGE_PREFIX = "wgw.offline.";
const OFFLINE_USERNAME_SUFFIX = ".username";
/** Notes and the Docs path-key fallback. Nothing else on this origin uses it. */
const COLLAB_DB_SUFFIX = ":v2";
/** Docs identity database (`nodeId` + `:v3`). Notes does not use this suffix. */
const DOCS_IDENTITY_DB_SUFFIX = ":v3";
const DRIVE_ENTRIES_STORE = "drive_entries";
const NOTES_STORE = "notes_notes";
const DOCS_STORE = "docs_availability";
const OUTBOX_STORE = "outbox";
const UPLOAD_ITEMS_STORE = "drive_upload_items";
/**
 * y-indexeddb object store for custom values. The logout test writes
 * `PENDING_SERVER_SAVE_KEY` through `IndexeddbPersistence.set`, so a rename
 * of this store fails that test instead of returning a silent zero.
 */
const COLLAB_CUSTOM_STORE = "custom";
const INDEXED_DB_STEP_TIMEOUT_MS = 2_000;
/** How long a domain wipe waits for the syncs of one account before it gives up. */
const WIPE_LOCK_WAIT_MS = 30_000;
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
 * Close and delete every offline account database, every note and document
 * collab room, the recent errors kept for Copy diagnostics, and the remembered
 * usernames. The account database includes the outbox and every collab room,
 * including document and note bodies that were never saved. The logout screen
 * counts that work and asks before it calls this.
 */
export async function wipeOfflineAccountData(): Promise<void> {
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
  removeOfflineLocalStorageKeys();
  // The Project filter choice and the in-memory Projects belong to the account that signed out.
  if (typeof window !== "undefined") window.localStorage.removeItem(PROJECT_FILTER_STORAGE_KEY);
  (await import("@/lib/projects/projects-store")).resetProjectsStore();
  if (failure) throw failure;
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
 * outbox rows plus collab rooms that still hold an unsaved body.
 */
export async function countDiscardedUnsyncedChanges(): Promise<number> {
  const targets = await collectWipeTargets();
  let total = 0;
  for (const name of targets.accountNames) {
    total += await countObjectStore(name, OUTBOX_STORE);
  }
  total += await countPendingCollabRooms(collabNamesToCount(targets));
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
async function accountNamesFromListing(listed: string[] | null): Promise<string[]> {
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
function addCollabNames(names: Set<string>, roomKey: string): void {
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

function readNodeIds(databaseName: string, storeName: string): Promise<string[]> {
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
async function countPendingCollabRooms(databaseNames: string[]): Promise<number> {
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

async function listIndexedDatabaseNames(): Promise<string[] | null> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
  try {
    const rows = await indexedDB.databases();
    return rows.flatMap((row) => (row.name ? [row.name] : []));
  } catch {
    return null;
  }
}

function readObjectStoreKeys(databaseName: string, storeName: string): Promise<string[]> {
  const missing: string[] = [];
  return openStore(databaseName, storeName, missing, (store, done, fail) => {
    const request = store.getAllKeys();
    request.onerror = () => fail(request.error ?? new Error(`read ${storeName} failed`));
    request.onsuccess = () => {
      done(request.result.flatMap((key) => (typeof key === "string" ? [key] : [])));
    };
  });
}

function countObjectStore(databaseName: string, storeName: string): Promise<number> {
  return openStore(databaseName, storeName, 0, (store, done, fail) => {
    const request = store.count();
    request.onerror = () => fail(request.error ?? new Error(`count ${storeName} failed`));
    request.onsuccess = () => done(request.result);
  });
}

function openStore<T>(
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

function offlineStorageKeys(): string[] {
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
 * The session was cleared: records it, and drops what an external account kept on this device.
 * An external account's session ends when its last grant goes (Epic #2840), so its copies go
 * with it; other accounts' copies on this browser stay. Sign-out (`user_initiated`) runs the
 * confirmed device-wide wipe on its own path.
 */
export function onSessionCleared(
  reason: string,
  hadRefreshExpiry: boolean,
  username: string | null,
): void {
  appendSessionCleared(reason, readBrowserOnline(), hadRefreshExpiry);
  if (reason !== "user_initiated" && username && isExternalAccount()) {
    void runLogoutStep(() => wipeOfflineAccountDataFor(username), "external-account-wipe");
  }
  forgetAccountOrigin();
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
  }
  if (failure) throw failure;
}

/** Offline domains a person can wipe on their own, keyed by `appForOfflineDomain`. */
export const WIPEABLE_OFFLINE_DOMAINS = [
  "drive",
  "docs",
  "notes",
  "tasks",
  "contacts",
  "calendars",
  "meet-chat",
  "versions",
] as const;
export type WipeableOfflineDomain = (typeof WIPEABLE_OFFLINE_DOMAINS)[number];

/**
 * What wiping one domain deletes, counted from the same rows the wipe removes.
 * `queuedUploads` is the Drive upload queue; the wipe keeps it unless the caller
 * passes `discardQueuedUploads` after showing that number.
 */
export type DomainWipeCounts = {
  outboxRows: number;
  pendingCollabBodies: number;
  queuedUploads: number;
  /** `outboxRows + pendingCollabBodies + queuedUploads`: the most this wipe can discard. */
  total: number;
};

export type DomainWipeOptions = {
  /** Also delete queued Drive uploads. Only meaningful for `drive`. Default false. */
  discardQueuedUploads?: boolean;
};

const DOMAIN_SCHEMA_IMPORTS: Record<WipeableOfflineDomain, () => Promise<unknown>> = {
  drive: () => import("@/lib/offline/drive/drive-schema"),
  docs: () => import("@/lib/offline/docs/docs-schema"),
  notes: () => import("@/lib/offline/notes/notes-schema"),
  tasks: () => import("@/lib/offline/tasks/tasks-schema"),
  contacts: () => import("@/lib/offline/contacts/contacts-schema"),
  calendars: () => import("@/lib/offline/calendars/calendars-schema"),
  "meet-chat": () => import("@/lib/offline/meet-chat/meet-chat-schema"),
  versions: () => import("@/lib/offline/versions/versions-schema"),
};

function assertWipeableDomain(domain: string): asserts domain is WipeableOfflineDomain {
  if (!(WIPEABLE_OFFLINE_DOMAINS as readonly string[]).includes(domain)) {
    throw new Error(`Unknown offline domain: ${domain}`);
  }
}

/**
 * The `meta` rows a domain owns: its `<domain>:` and `<domain>.` keys, its parked writes
 * (claimed ones too: `restoreAbandonedClaims` would copy them back), and the one Drive flag
 * that has no prefix. Sync tokens live here, so they go with the tables: a token that
 * outlived its rows would make the next sync skip them.
 */
function domainOwnsMetaKey(domain: string, key: string): boolean {
  return (
    key.startsWith(`${domain}:`) ||
    key.startsWith(`${domain}.`) ||
    key === `parked-writes:${domain}` ||
    key === `parked-writes-claims:${domain}` ||
    (domain === "drive" && key === "drive_entry_tags_backfilled")
  );
}

type DomainAccountTarget = { accountName: string; collabNames: string[] };

type DomainTargets = {
  accounts: DomainAccountTarget[];
  listedNames: string[] | null;
};

/**
 * Every domain schema must be registered before an account database is opened: a database
 * another domain already upgraded is newer than the wiped domain's schema alone, and
 * `indexedDB.open` at the lower version fails with `VersionError`.
 */
async function registerAllDomainSchemas(): Promise<void> {
  for (const load of Object.values(DOMAIN_SCHEMA_IMPORTS)) await load();
}

type EntryIdentity = { id: string; nodeId: string | null };

function readEntryIdentities(databaseName: string, storeName: string): Promise<EntryIdentity[]> {
  const missing: EntryIdentity[] = [];
  return openStore(databaseName, storeName, missing, (store, done, fail) => {
    const request = store.getAll();
    request.onerror = () => fail(request.error ?? new Error(`read ${storeName} failed`));
    request.onsuccess = () => {
      const rows = Array.isArray(request.result) ? request.result : [];
      done(
        rows.flatMap((row) => {
          if (!row || typeof row !== "object" || typeof row.id !== "string") return [];
          const nodeId = typeof row.nodeId === "string" ? row.nodeId.trim() : "";
          return [{ id: row.id, nodeId: nodeId || null }];
        }),
      );
    };
  });
}

/**
 * Collab rooms that belong to one domain in one account, from the rows its tables hold now.
 * Notes own their note rooms. Docs own the rooms of their pinned documents, found by path
 * or by FileNode id (`docs_availability.nodeId` can be missing while the Drive row has it).
 * Drive owns the rooms of its other files. A failed read throws: a wipe that missed a room
 * would leave an unsaved body behind.
 */
async function accountRoomNames(
  domain: WipeableOfflineDomain,
  accountName: string,
): Promise<string[]> {
  const rooms = new Set<string>();
  if (domain === "notes") {
    for (const key of await readObjectStoreKeys(accountName, NOTES_STORE)) {
      addCollabNames(rooms, key);
    }
  } else if (domain === "docs" || domain === "drive") {
    const docsPaths = new Set(await readObjectStoreKeys(accountName, DOCS_STORE));
    const docsIds = new Set(await readNodeIds(accountName, DOCS_STORE));
    const entries = await readEntryIdentities(accountName, DRIVE_ENTRIES_STORE);
    if (domain === "docs") {
      for (const key of docsPaths) addCollabNames(rooms, key);
      for (const id of docsIds) rooms.add(`${id}${DOCS_IDENTITY_DB_SUFFIX}`);
      for (const entry of entries) {
        if (docsPaths.has(entry.id) && entry.nodeId) {
          rooms.add(`${entry.nodeId}${DOCS_IDENTITY_DB_SUFFIX}`);
        }
      }
    } else {
      for (const entry of entries) {
        if (docsPaths.has(entry.id) || (entry.nodeId && docsIds.has(entry.nodeId))) continue;
        addCollabNames(rooms, entry.id);
        if (entry.nodeId) rooms.add(`${entry.nodeId}${DOCS_IDENTITY_DB_SUFFIX}`);
      }
    }
  }
  return [...rooms];
}

async function collectDomainTargets(domain: WipeableOfflineDomain): Promise<DomainTargets> {
  await registerAllDomainSchemas();
  const listed = await listIndexedDatabaseNames();
  const present = listed ? new Set(listed) : null;
  const accounts: DomainAccountTarget[] = [];
  for (const accountName of await accountNamesFromListing(listed)) {
    const rooms = await accountRoomNames(domain, accountName);
    // Names no database has would only cost a delete each.
    accounts.push({
      accountName,
      collabNames: present ? rooms.filter((room) => present.has(room)) : rooms,
    });
  }
  return { accounts, listedNames: listed };
}

/**
 * Exactly what `wipeOfflineDomain(domain, { discardQueuedUploads: true })` deletes: that
 * domain's outbox rows, its collab rooms that still hold an unsaved body and, for Drive,
 * queued uploads. Other domains' rows never count.
 */
export async function countDomainWipe(domain: string): Promise<DomainWipeCounts> {
  assertWipeableDomain(domain);
  const targets = await collectDomainTargets(domain);
  let outboxRows = 0;
  let queuedUploads = 0;
  for (const { accountName } of targets.accounts) {
    outboxRows += await countOutboxRows(accountName, domain);
    if (domain === "drive")
      queuedUploads += await countObjectStore(accountName, UPLOAD_ITEMS_STORE);
  }
  const pendingCollabBodies = await countPendingCollabRooms([
    ...new Set(targets.accounts.flatMap((account) => account.collabNames)),
  ]);
  return {
    outboxRows,
    pendingCollabBodies,
    queuedUploads,
    total: outboxRows + pendingCollabBodies + queuedUploads,
  };
}

function countOutboxRows(databaseName: string, domain: string): Promise<number> {
  return openStore(databaseName, OUTBOX_STORE, 0, (store, done, fail) => {
    const request = store.index("domain").count(IDBKeyRange.only(domain));
    request.onerror = () => fail(request.error ?? new Error("count outbox failed"));
    request.onsuccess = () => done(request.result);
  });
}

/** Usernames this device remembers for one account database, plus the key itself. */
async function usernamesForAccount(accountKey: string): Promise<string[]> {
  const { offlineAccountKeyFromUsername } = await import("@/lib/offline/core/offline-db");
  const usernames = new Set<string>([accountKey]);
  if (typeof window !== "undefined") {
    for (const key of offlineStorageKeys()) {
      if (!key.endsWith(OFFLINE_USERNAME_SUFFIX)) continue;
      const username = window.localStorage.getItem(key);
      if (username && offlineAccountKeyFromUsername(username) === accountKey) {
        usernames.add(username);
      }
    }
  }
  return [...usernames];
}

/**
 * Runs `task` with every lock a sync of this domain and account holds while it reads a token
 * and writes the rows and the new token. Order: outbox, then Drive's file-node push, the pull,
 * and the tree sync. Contacts flush pulls under the outbox lock, the Drive push pulls under its
 * own, and a Drive pull walks the tree; the wipe takes them in that same order.
 */
async function withDomainSyncLocks<T>(
  domain: WipeableOfflineDomain,
  accountKey: string,
  task: () => Promise<T>,
): Promise<T> {
  const usernames = await usernamesForAccount(accountKey);
  const names = [
    ...usernames.map((username) => outboxLockName(domain, username)),
    ...(domain === "drive"
      ? usernames.map((username) => `wgw.drive.file-node-push.${username}`)
      : []),
    ...usernames.map((username) => inboundLockName(domain, username)),
    ...(domain === "drive" ? usernames.map((username) => `wgw.drive.tree-sync.${username}`) : []),
  ];
  const run = names.reduceRight<() => Promise<T>>(
    (inner, name) => () => withCrossTabLock(name, inner, { maxWaitMs: WIPE_LOCK_WAIT_MS }),
    task,
  );
  return run();
}

/**
 * Delete a collab room. `Dexie.delete` stays pending while an open note or document holds the
 * room, and that editor would write its body back; a blocked delete fails the wipe instead.
 */
function deleteCollabDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.deleteDatabase(name);
    } catch (error) {
      reject(error);
      return;
    }
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`delete ${name} failed`));
    request.onblocked = () => reject(new Error(`delete ${name} blocked by an open connection`));
  });
}

/**
 * Delete one domain's cached tables, outbox rows, sync state and collab rooms on every
 * account database of this device. Other domains stay. The Drive upload queue stays unless
 * `discardQueuedUploads` is set, which a caller does only after showing `queuedUploads`.
 * Each account is wiped while holding that domain's sync locks, so a pull that already
 * started cannot write rows and a token into the emptied cache. Collab rooms go only after
 * the account's tables are cleared. Counts come from `countDomainWipe`; the logout wipe
 * (`wipeOfflineAccountData`) is separate.
 */
export async function wipeOfflineDomain(
  domain: string,
  options: DomainWipeOptions = {},
): Promise<void> {
  assertWipeableDomain(domain);
  const discardUploads = domain === "drive" && options.discardQueuedUploads === true;
  const Dexie = (await import("dexie")).default;
  const { offlineDbForAccount, offlineDomainTableNames, resetOfflineDatabaseCache } =
    await import("@/lib/offline/core/offline-db");
  if (discardUploads) {
    const { stopAllDriveUploaders } =
      await import("@/lib/offline/drive/upload/drive-upload-runner");
    await stopAllDriveUploaders();
    const { resetSharedDriveUploadQueueWatches } =
      await import("@/lib/offline/drive/upload/drive-upload-queue-watch");
    resetSharedDriveUploadQueueWatches();
  }
  const targets = await collectDomainTargets(domain);
  const uploadTables: string[] = Object.keys(
    (await import("@/lib/offline/drive/upload/drive-upload-schema")).DRIVE_UPLOAD_STORES,
  );
  const tables = offlineDomainTableNames(domain).filter(
    (name) => discardUploads || !uploadTables.includes(name),
  );
  let failure: unknown = null;
  for (const { accountName } of targets.accounts) {
    const accountKey = accountName.slice(OFFLINE_DB_PREFIX.length);
    try {
      await withDomainSyncLocks(domain, accountKey, async () => {
        if (!(await Dexie.exists(accountName))) return;
        // A connection the app holds must not write the wiped rows back. Closing it only now:
        // before the locks, it still serves a sync that is running.
        resetOfflineDatabaseCache();
        const db = offlineDbForAccount(accountKey);
        await db.open();
        // Rooms are read under the locks: a sync may have added rows since the count.
        const listed = await listIndexedDatabaseNames();
        const rooms = await accountRoomNames(domain, accountName);
        const roomsToDelete = listed ? rooms.filter((room) => listed.includes(room)) : rooms;
        const present = tables.filter((name) => db.tables.some((table) => table.name === name));
        await db.transaction("rw", [...present, "outbox", "meta"], async () => {
          for (const name of present) {
            // Queued uploads that stay still need their placeholder rows in the Drive tree.
            if (name === "drive_entries" && !discardUploads) {
              await db
                .table(name)
                .filter((row) => !row?.uploadId)
                .delete();
            } else {
              await db.table(name).clear();
            }
          }
          await db.outbox.where("domain").equals(domain).delete();
          await db.meta.filter((row) => domainOwnsMetaKey(domain, row.key)).delete();
        });
        for (const room of roomsToDelete) await deleteCollabDatabase(room);
      });
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
}
