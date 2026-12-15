import type { IndexableTypePart } from "dexie";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  discardMemoryCollabRooms,
  readMemoryCollabRooms,
  type MemoryCollabRoomSnapshot,
} from "@/lib/collab/collab-room-backend";
import {
  durableOfflineDbForAccount,
  memoryOfflineDatabases,
  offlineTableNamesForDomain,
  registeredOfflineDomains,
  type WgwOfflineDatabase,
} from "@/lib/offline/core/offline-db";
import { appForOfflineDomain, type StorageApp } from "@/lib/offline/core/storage-policy";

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

const keyId = (key: unknown) => JSON.stringify(key);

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
  const stale = [...previous].filter(([id]) => !current.has(id)).map(([, key]) => key);
  if (picked.length === 0 && stale.length === 0) return;
  const pickedKeys = picked.map((entry) => entry.key);
  const before = await target.bulkGet(pickedKeys);
  const inline =
    target.schema.primKey.keyPath !== null && target.schema.primKey.keyPath !== undefined;
  const values = picked.map((entry) => entry.row);
  steps.push({
    undo: async () => {
      writtenKeys.set(trackKey, previous);
      const fresh = pickedKeys.filter((_, i) => before[i] === undefined);
      if (fresh.length > 0) await target.bulkDelete(fresh);
      const back = pickedKeys.flatMap((key, i) =>
        before[i] === undefined ? [] : [{ key, row: before[i] }],
      );
      if (back.length === 0) return;
      const rowsBack = back.map((entry) => entry.row);
      if (inline) await target.bulkPut(rowsBack);
      else await target.bulkPut(rowsBack, back.map((entry) => entry.key) as IndexableTypePart[]);
    },
  });
  if (stale.length > 0) await target.bulkDelete(stale);
  if (picked.length > 0) {
    if (inline) await target.bulkPut(values);
    else await target.bulkPut(values, pickedKeys as IndexableTypePart[]);
  }
  writtenKeys.set(trackKey, current);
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
    const existing = await durableRoomNames();
    for (const room of readMemoryCollabRooms(app)) {
      await copyRoom(room, existing, steps, createdRooms);
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return undo;
}

/**
 * Drop what an app holds in memory, after its copy is safe in the durable backend. Open editors
 * keep their room: it moves to the durable store with them.
 */
export async function discardAppMemory(app: StorageApp): Promise<void> {
  for (const db of memoryDatabasesOfApp(app)) {
    await Promise.all(db.tables.map((table) => table.clear()));
    for (const key of [...writtenKeys.keys()]) {
      if (key.startsWith(`${app}\u0000${db.accountKey}\u0000`)) writtenKeys.delete(key);
    }
  }
  await discardMemoryCollabRooms(app);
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
