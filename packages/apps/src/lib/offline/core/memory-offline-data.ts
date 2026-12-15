import type { IndexableTypePart } from "dexie";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  discardMemoryCollabRooms,
  readMemoryCollabRooms,
  type MemoryCollabRoomSnapshot,
} from "@/lib/collab/collab-room-backend";
import { splitMemoryMetaKey } from "@/lib/offline/core/meta-store";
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

async function copyTable(
  from: WgwOfflineDatabase,
  to: WgwOfflineDatabase,
  name: string,
  include: (row: unknown) => boolean,
  steps: Step[],
): Promise<void> {
  const source = from.table(name);
  const target = to.table(name);
  const keys = await source.toCollection().primaryKeys();
  const rows = await source.toArray();
  const picked = rows.flatMap((row, index) => (include(row) ? [{ row, key: keys[index] }] : []));
  if (picked.length === 0) return;
  const pickedKeys = picked.map((entry) => entry.key);
  const before = await target.bulkGet(pickedKeys);
  const inline =
    target.schema.primKey.keyPath !== null && target.schema.primKey.keyPath !== undefined;
  const values = picked.map((entry) => entry.row);
  steps.push({
    undo: async () => {
      const fresh = pickedKeys.filter((_, i) => before[i] === undefined);
      if (fresh.length > 0) await target.bulkDelete(fresh);
      const previous = pickedKeys.flatMap((key, i) =>
        before[i] === undefined ? [] : [{ key, row: before[i] }],
      );
      if (previous.length === 0) return;
      const rowsBack = previous.map((entry) => entry.row);
      if (inline) await target.bulkPut(rowsBack);
      else
        await target.bulkPut(rowsBack, previous.map((entry) => entry.key) as IndexableTypePart[]);
    },
  });
  if (inline) await target.bulkPut(values);
  else await target.bulkPut(values, pickedKeys as IndexableTypePart[]);
}

async function copyDatabase(
  app: StorageApp,
  from: WgwOfflineDatabase,
  steps: Step[],
): Promise<void> {
  const to = durableOfflineDbForAccount(from.accountKey);
  const domains = new Set(offlineDomainsOfApp(app));
  const tables = new Set([...domains].flatMap((domain) => offlineTableNamesForDomain(domain)));
  for (const name of tables) await copyTable(from, to, name, () => true, steps);
  await copyTable(
    from,
    to,
    "outbox",
    (row) => domains.has((row as { domain: string }).domain),
    steps,
  );
  // Meta rows of the memory database carry their domain in the key; durable keys do not.
  const metaRows = await from.meta.toArray();
  const mine = metaRows.flatMap((row) => {
    const split = splitMemoryMetaKey(row.key);
    return split && domains.has(split.domain) ? [{ key: split.key, value: row.value }] : [];
  });
  if (mine.length > 0) {
    const keys = mine.map((row) => row.key);
    const before = await to.meta.bulkGet(keys);
    steps.push({
      undo: async () => {
        const fresh = keys.filter((_, i) => before[i] === undefined);
        if (fresh.length > 0) await to.meta.bulkDelete(fresh);
        const previous = before.filter((row) => row !== undefined);
        if (previous.length > 0) await to.meta.bulkPut(previous);
      },
    });
    await to.meta.bulkPut(mine);
  }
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

async function copyRoom(room: MemoryCollabRoomSnapshot, existing: ReadonlySet<string> | null) {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(room.name, doc);
  try {
    await synced(persistence, room.name);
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
  return existing !== null && !existing.has(room.name);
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
    for (const db of memoryOfflineDatabases()) await copyDatabase(app, db, steps);
    const existing = await durableRoomNames();
    for (const room of readMemoryCollabRooms(app)) {
      if (await copyRoom(room, existing)) createdRooms.push(room.name);
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return undo;
}

/** Drop what an app holds in memory, after its copy is safe in the durable backend. */
export async function discardAppMemory(app: StorageApp): Promise<void> {
  const domains = new Set(offlineDomainsOfApp(app));
  const tables = new Set([...domains].flatMap((domain) => offlineTableNamesForDomain(domain)));
  for (const db of memoryOfflineDatabases()) {
    for (const name of tables) await db.table(name).clear();
    await db.outbox.filter((row) => domains.has(row.domain)).delete();
    await db.meta
      .filter((row) => {
        const split = splitMemoryMetaKey(row.key);
        return split !== null && domains.has(split.domain);
      })
      .delete();
  }
  discardMemoryCollabRooms(app);
}

/** True when the tab holds anything for this app in memory. */
export async function appHasMemoryData(app: StorageApp): Promise<boolean> {
  if (readMemoryCollabRooms(app).length > 0) return true;
  const domains = new Set(offlineDomainsOfApp(app));
  for (const db of memoryOfflineDatabases()) {
    if ((await db.outbox.filter((row) => domains.has(row.domain)).count()) > 0) return true;
    for (const name of new Set([...domains].flatMap((d) => offlineTableNamesForDomain(d)))) {
      if ((await db.table(name).count()) > 0) return true;
    }
  }
  return false;
}
