import { inboundLockName, outboxLockName } from "@/lib/offline/core/connectivity-sync-runner";
import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import { announceDomainWiped } from "@/lib/offline/core/offline-wipe-announce";
import { newWipeResyncToken, wipeResyncKey } from "@/lib/offline/core/offline-wipe-resync";
import {
  OFFLINE_DB_PREFIX,
  OFFLINE_USERNAME_SUFFIX,
  DOCS_IDENTITY_DB_SUFFIX,
  DRIVE_ENTRIES_STORE,
  NOTES_STORE,
  DOCS_STORE,
  OUTBOX_STORE,
  UPLOAD_ITEMS_STORE,
  WIPE_LOCK_WAIT_MS,
  accountNamesFromListing,
  addCollabNames,
  readNodeIds,
  countPendingCollabRooms,
  listIndexedDatabaseNames,
  readObjectStoreKeys,
  countObjectStore,
  openStore,
  offlineStorageKeys,
} from "@/lib/offline/core/offline-wipe";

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
  "mail",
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
  mail: () => import("@/lib/offline/mail/mail-schema"),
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
    (domain === "drive" && (key === "drive_entry_tags_backfilled" || key.startsWith("files:")))
  );
}

/**
 * Where a wipe keeps the rooms it is about to delete. `domainOwnsMetaKey` does not own it, so
 * the clear leaves it: a delete that was blocked, or cut off by a reload, is finished by the
 * next wipe even though the tables no longer name those rooms.
 */
function pendingRoomsKey(domain: string): string {
  return `wipe-rooms:${domain}`;
}

function parseRoomNames(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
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
  const present = targets.listedNames ? new Set(targets.listedNames) : null;
  const rooms = new Set<string>();
  for (const account of targets.accounts) {
    for (const room of account.collabNames) rooms.add(room);
    // A blocked delete left its rooms here; the next wipe deletes them too.
    for (const room of await readPendingRooms(account.accountName, domain)) {
      if (!present || present.has(room)) rooms.add(room);
    }
  }
  const pendingCollabBodies = await countPendingCollabRooms([...rooms]);
  return {
    outboxRows,
    pendingCollabBodies,
    queuedUploads,
    total: outboxRows + pendingCollabBodies + queuedUploads,
  };
}

function readPendingRooms(databaseName: string, domain: string): Promise<string[]> {
  return openStore<string[]>(databaseName, "meta", [], (store, done, fail) => {
    const request = store.get(pendingRoomsKey(domain));
    request.onerror = () => fail(request.error ?? new Error("read wipe-rooms failed"));
    request.onsuccess = () => done(parseRoomNames(request.result?.value));
  });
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
 * the account's tables are cleared, and their names are kept in `meta` until every delete
 * succeeded, so a blocked delete is finished by the next wipe. Counts come from `countDomainWipe`; the logout wipe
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
  try {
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
          const rooms = [
            ...new Set([
              ...(await accountRoomNames(domain, accountName)),
              ...parseRoomNames((await db.meta.get(pendingRoomsKey(domain)))?.value),
            ]),
          ];
          const roomsToDelete = listed ? rooms.filter((room) => listed.includes(room)) : rooms;
          const present = tables.filter((name) => db.tables.some((table) => table.name === name));
          await db.transaction("rw", [...present, "outbox", "meta"], async () => {
            if (roomsToDelete.length > 0) {
              await db.meta.put({
                key: pendingRoomsKey(domain),
                value: JSON.stringify(roomsToDelete),
              });
            }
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
            // The live pull's cursor still matches the server: it must list everything again.
            await db.meta.put({ key: wipeResyncKey(domain), value: newWipeResyncToken() });
          });
          for (const room of roomsToDelete) await deleteCollabDatabase(room);
          await db.meta.delete(pendingRoomsKey(domain));
        });
      } catch (error) {
        failure = error;
      }
    }
  } finally {
    // Live pulls hold a cursor the cleared tables no longer match: they list everything again.
    announceDomainWiped(domain);
  }
  if (failure) throw failure;
}
