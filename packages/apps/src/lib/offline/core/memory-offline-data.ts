import type { IndexableTypePart, Table } from "dexie";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  clearMemoryCollabRooms,
  discardMemoryCollabRooms,
  readMemoryCollabRooms,
  type MemoryCollabRoomSnapshot,
} from "@/lib/collab/collab-room-backend";
import {
  durableOfflineDbForAccount,
  localOnlyTablesForDomain,
  memoryOfflineDatabases,
  offlineTableNamesForDomain,
  registeredOfflineDomains,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import {
  appForOfflineDomain,
  storagePolicy,
  type StorageApp,
} from "@/lib/offline/core/storage-policy";

/**
 * What an app in mode `off` holds in this tab's memory, and how it moves into the durable
 * backend when the mode goes up (#2642). A copy never deletes the memory side: the caller
 * discards it only after every copy succeeded, and a failed copy rolls itself back.
 */

/** Undoes a copy. Runs only when a later step failed. */
export type CopyUndo = () => Promise<void>;

export function offlineDomainsOfApp(app: StorageApp): string[] {
  return registeredOfflineDomains().filter((domain) => appForOfflineDomain(domain) === app);
}

type Step = { undo: CopyUndo };

/**
 * Keys an earlier copy of an app wrote into the durable database, per table. The next copy
 * removes those that memory no longer holds (a settled outbox row, a deleted mirror row), so the
 * durable side ends up equal to memory instead of resurrecting what memory dropped.
 */
const writtenKeys = new Map<string, Map<string, IndexableTypePart>>();

/** What an earlier copy wrote for each row, so a later edit of it can be told apart. */
const writtenRows = new Map<string, Map<string, string>>();

const keyId = (key: unknown) => JSON.stringify(key);

/** An outbox row is compared by what a flush sends: `markOutboxError` may touch the rest. */
const rowSignature = (name: string, row: unknown) => {
  if (name !== "outbox") return JSON.stringify(row);
  const { op, payload, ifInState } = row as { op: unknown; payload: unknown; ifInState: unknown };
  return JSON.stringify([op, payload, ifInState]);
};

async function putRows(target: Table, rows: unknown[], keys: unknown[]): Promise<void> {
  const inline =
    target.schema.primKey.keyPath !== null && target.schema.primKey.keyPath !== undefined;
  if (inline) await target.bulkPut(rows);
  else await target.bulkPut(rows, keys as IndexableTypePart[]);
}

async function copyTable(
  app: StorageApp,
  from: WgwOfflineDatabase,
  to: WgwOfflineDatabase,
  name: string,
  include: (row: unknown) => boolean,
  steps: Step[],
): Promise<void> {
  const source = from.table(name);
  const target = to.table(name);
  // Keys and rows in one transaction, so a write between two reads cannot mis-pair them.
  const { keys, rows } = await from.transaction("r", source, async () => ({
    keys: await source.toCollection().primaryKeys(),
    rows: await source.toArray(),
  }));
  const picked = rows.flatMap((row, index) => (include(row) ? [{ row, key: keys[index] }] : []));
  const trackKey = `${app}\u0000${to.accountKey}\u0000${name}`;
  const previous = writtenKeys.get(trackKey) ?? new Map<string, IndexableTypePart>();
  const current = new Map<string, IndexableTypePart>(
    picked.map((entry) => [keyId(entry.key), entry.key as IndexableTypePart]),
  );
  const previousSignatures = writtenRows.get(trackKey);
  const stale = [...previous].filter(([id]) => !current.has(id)).map(([, key]) => key);
  if (picked.length === 0 && stale.length === 0) return;
  const pickedKeys = picked.map((entry) => entry.key);
  const before = await target.bulkGet(pickedKeys);
  const values = picked.map((entry) => entry.row);
  steps.push({
    undo: async () => {
      writtenKeys.set(trackKey, previous);
      if (previousSignatures) writtenRows.set(trackKey, previousSignatures);
      else writtenRows.delete(trackKey);
      const fresh = pickedKeys.filter((_, i) => before[i] === undefined);
      if (fresh.length > 0) await target.bulkDelete(fresh);
      const back = pickedKeys.flatMap((key, i) =>
        before[i] === undefined ? [] : [{ key, row: before[i] }],
      );
      if (back.length === 0) return;
      const rowsBack = back.map((entry) => entry.row);
      await putRows(
        target,
        rowsBack,
        back.map((entry) => entry.key),
      );
    },
  });
  if (stale.length > 0) await target.bulkDelete(stale);
  if (picked.length > 0) await putRows(target, values, pickedKeys);
  writtenKeys.set(trackKey, current);
  writtenRows.set(
    trackKey,
    new Map(picked.map((entry) => [keyId(entry.key), rowSignature(name, entry.row)])),
  );
}

/** The in-memory databases this tab holds for an app (one per account). */
function memoryDatabasesOfApp(app: StorageApp): WgwOfflineDatabase[] {
  return memoryOfflineDatabases().filter((db) => db.app === app);
}

async function copyDatabase(
  app: StorageApp,
  from: WgwOfflineDatabase,
  steps: Step[],
): Promise<void> {
  const to = durableOfflineDbForAccount(from.accountKey);
  const domains = new Set(offlineDomainsOfApp(app));
  const tables = new Set([...domains].flatMap((domain) => offlineTableNamesForDomain(domain)));
  for (const name of tables) await copyTable(app, from, to, name, () => true, steps);
  await copyTable(
    app,
    from,
    to,
    "outbox",
    (row) => domains.has((row as { domain: string }).domain),
    steps,
  );
  // The memory database of an app holds only that app's meta, under the keys the durable one uses.
  await copyTable(app, from, to, "meta", () => true, steps);
}

async function durableRoomNames(): Promise<ReadonlySet<string> | null> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
  try {
    const rows = await indexedDB.databases();
    return new Set(rows.flatMap((row) => (row.name ? [row.name] : [])));
  } catch {
    return null;
  }
}

/** Whether every update `memory` holds is in `durable` too (state vector comparison). */
function containsState(durable: Y.Doc, memory: Uint8Array): boolean {
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, memory);
    const have = Y.decodeStateVector(Y.encodeStateVector(durable));
    for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(probe))) {
      if ((have.get(client) ?? 0) < clock) return false;
    }
    return true;
  } finally {
    probe.destroy();
  }
}

/** y-indexeddb never settles `whenSynced` when the browser refuses the database. */
function synced(persistence: IndexeddbPersistence, name: string): Promise<unknown> {
  return Promise.race([
    persistence.whenSynced,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`collab room ${name} did not open`)), ROOM_OPEN_TIMEOUT_MS),
    ),
  ]);
}

const ROOM_OPEN_TIMEOUT_MS = 10_000;

async function openDurableRoom(name: string, doc: Y.Doc): Promise<IndexeddbPersistence> {
  const persistence = new IndexeddbPersistence(name, doc);
  await synced(persistence, name);
  return persistence;
}

async function copyRoom(
  room: MemoryCollabRoomSnapshot,
  existing: ReadonlySet<string> | null,
  steps: Step[],
  created: string[],
): Promise<void> {
  // Record a database as ours before it is opened: a failed open or read-back still leaves it.
  if (existing !== null && !existing.has(room.name)) created.push(room.name);
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(room.name, doc);
  try {
    await synced(persistence, room.name);
    const priorUpdate = Y.encodeStateAsUpdate(doc);
    const priorValues = new Map<string, unknown>();
    for (const [key] of room.values)
      priorValues.set(key as string, await persistence.get(key as string));
    const empty = Y.decodeStateVector(Y.encodeStateVector(doc)).size === 0;
    const untouched = empty && [...priorValues.values()].every((value) => value === undefined);
    if (existing === null && untouched) created.push(room.name);
    else if (!(existing !== null && !existing.has(room.name))) {
      // A room that was already there: put it back to these bytes if a later step fails.
      steps.push({
        undo: async () => {
          const back = new Y.Doc();
          const reset = new IndexeddbPersistence(room.name, back);
          try {
            await synced(reset, room.name);
            await reset.clearData();
          } finally {
            back.destroy();
          }
          const restore = new Y.Doc();
          try {
            const again = await openDurableRoom(room.name, restore);
            Y.applyUpdate(restore, priorUpdate);
            for (const [key, value] of priorValues) {
              if (value === undefined) await again.del(key);
              else await again.set(key, value as string);
            }
            await again.destroy();
          } finally {
            restore.destroy();
          }
        },
      });
    }
    if (room.update) Y.applyUpdate(doc, room.update);
    for (const [key, value] of room.values) await persistence.set(key as string, value as string);
  } finally {
    await persistence.destroy();
    doc.destroy();
  }
  // Read it back: a copy that cannot be read is not a copy, and the memory side stays.
  const check = new Y.Doc();
  const reader = new IndexeddbPersistence(room.name, check);
  try {
    await synced(reader, room.name);
    if (room.update && !containsState(check, room.update)) {
      throw new Error(`collab room ${room.name} did not reach the durable backend`);
    }
    for (const [key, value] of room.values) {
      if ((await reader.get(key as string)) !== value) {
        throw new Error(`collab room ${room.name} lost a stored value`);
      }
    }
  } finally {
    await reader.destroy();
    check.destroy();
  }
}

/**
 * Copy everything an app holds in this tab's memory (tables, outbox rows, meta, collab rooms)
 * into the durable backend. Resolves to an undo for the caller's later steps. If a copy fails,
 * what it already wrote is rolled back and the error is thrown: nothing is half-copied, and the
 * memory side is untouched either way.
 */
export async function copyAppMemoryToDurable(app: StorageApp): Promise<CopyUndo> {
  const steps: Step[] = [];
  const createdRooms: string[] = [];
  const undo: CopyUndo = async () => {
    for (const step of [...steps].reverse()) await step.undo().catch(() => undefined);
    for (const name of createdRooms) {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      });
    }
  };
  try {
    for (const db of memoryDatabasesOfApp(app)) await copyDatabase(app, db, steps);
    // A shared device persists no collab room whatever mode the app is raised to: they stay.
    if (!collabRoomsStayInMemory(app)) {
      const existing = await durableRoomNames();
      for (const room of readMemoryCollabRooms(app)) {
        await copyRoom(room, existing, steps, createdRooms);
      }
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return undo;
}

/**
 * Settle what this tab's memory holds against the durable database before it is cleared, for the
 * writes after the tab's last copy (the mode stays `off` until the raise is saved):
 * - A row of `outbox` or of a local-only table (queued upload, offline checkpoint) that the last
 *   copy did not write, or that changed since, is moved into the durable database: no sync can
 *   fetch it again. Their keys are per-item ids, so this overwrites no other tab's work.
 * - A row the last copy wrote and memory no longer holds was removed on purpose (an undone create).
 *   An outbox row is deleted; a mirror or meta row only while the durable bytes are still the ones
 *   this tab wrote, so another tab's newer version stays.
 * Other mirror rows and meta may be dropped: the durable sync token is the older one, so the next
 * delta sync fetches them again.
 */
async function saveLateRows(app: StorageApp, db: WgwOfflineDatabase): Promise<void> {
  const domains = new Set(offlineDomainsOfApp(app));
  const localOnly = new Set([...domains].flatMap((domain) => localOnlyTablesForDomain(domain)));
  const to = durableOfflineDbForAccount(db.accountKey);
  for (const source of db.tables) {
    const name = source.name;
    const trackKey = `${app}\u0000${to.accountKey}\u0000${name}`;
    const keptKeys = writtenKeys.get(trackKey);
    const signatures = writtenRows.get(trackKey);
    const saveLate = name === "outbox" || localOnly.has(name);
    if (!saveLate && !keptKeys) continue;
    const target = to.table(name);
    const { keys, rows } = await db.transaction("r", source, async () => ({
      keys: await source.toCollection().primaryKeys(),
      rows: await source.toArray(),
    }));
    const held = rows.flatMap((row, index) =>
      name !== "outbox" || domains.has((row as { domain: string }).domain)
        ? [{ row, key: keys[index] }]
        : [],
    );
    const heldIds = new Set(held.map((entry) => keyId(entry.key)));
    if (keptKeys) {
      const gone = [...keptKeys].filter(([id]) => !heldIds.has(id));
      const remove: IndexableTypePart[] = [];
      for (const [id, key] of gone) {
        if (name === "outbox") remove.push(key);
        else {
          const now = await target.get(key);
          if (now !== undefined && rowSignature(name, now) === signatures?.get(id))
            remove.push(key);
        }
      }
      if (remove.length > 0) await target.bulkDelete(remove);
    }
    if (saveLate) {
      const late = held.filter(
        (entry) => signatures?.get(keyId(entry.key)) !== rowSignature(name, entry.row),
      );
      if (late.length > 0) {
        await putRows(
          target,
          late.map((entry) => entry.row),
          late.map((entry) => entry.key),
        );
      }
    }
  }
}

/**
 * Drop what an app holds in memory, after its copy is safe in the durable backend. Open editors
 * keep their room: it moves to the durable store with them.
 */
export async function discardAppMemory(app: StorageApp): Promise<void> {
  for (const db of memoryDatabasesOfApp(app)) {
    await saveLateRows(app, db);
    await Promise.all(db.tables.map((table) => table.clear()));
    for (const map of [writtenKeys, writtenRows]) {
      for (const key of [...map.keys()]) {
        if (key.startsWith(`${app}\u0000${db.accountKey}\u0000`)) map.delete(key);
      }
    }
  }
  if (!collabRoomsStayInMemory(app)) await discardMemoryCollabRooms(app);
}

/** Rooms of a shared device live in memory in every mode (`collabRoomsInMemory`). */
function collabRoomsStayInMemory(app: StorageApp): boolean {
  return storagePolicy(app).profile === "shared";
}

/**
 * Throw away everything this tab holds in memory, for every app, without copying it to the
 * durable backend. Sign-out uses this: `discardAppMemory` is for a mode raise and would write
 * the rows to disk first.
 */
export async function wipeAllMemory(): Promise<void> {
  for (const db of memoryOfflineDatabases()) {
    await Promise.all(db.tables.map((table) => table.clear()));
  }
  writtenKeys.clear();
  writtenRows.clear();
  clearMemoryCollabRooms();
}

/** True when the tab holds anything for this app in memory. */
export async function appHasMemoryData(app: StorageApp): Promise<boolean> {
  if (readMemoryCollabRooms(app).length > 0) return true;
  for (const db of memoryDatabasesOfApp(app)) {
    for (const table of db.tables) {
      if ((await table.count()) > 0) return true;
    }
  }
  return false;
}
