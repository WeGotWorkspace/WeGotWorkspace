/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import {
  memoryOfflineDatabases,
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetOfflineDatabaseCache,
  resetMemoryOfflineDatabasesForTests,
} from "@/lib/offline/core/offline-db";
import {
  enqueueOutboxMutation,
  getOutboxMutation,
  listOutboxMutations,
  listOutboxMutationsForDomain,
  markOutboxError,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import { listParkedWrites, parkWrites } from "@/lib/offline/core/parked-writes";
import { setStorageMode } from "@/lib/offline/core/storage-policy";
import {
  getUnsavedInMemory,
  resetUnsavedInMemoryForTests,
} from "@/lib/offline/core/unsaved-in-memory";
import {
  openCollabPersistence,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { tasksItemsTable } from "@/lib/offline/tasks/tasks-schema";

const username = "memory-user";
const key = offlineAccountKeyFromUsername(username);

async function indexedDbNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
}

describe("mode off keeps synced data out of IndexedDB", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetOfflineDatabaseCache();
    resetMemoryOfflineDatabasesForTests();
    resetUnsavedInMemoryForTests();
    resetMemoryCollabRoomsForTests();
    for (const name of await indexedDbNames()) await Dexie.delete(name);
  });

  afterEach(() => {
    resetMemoryOfflineDatabasesForTests();
  });

  it("full and lean keep the durable database", async () => {
    for (const mode of ["full", "lean"] as const) {
      setStorageMode("tasks", mode);
      expect(offlineDbForAccount(key, "tasks").inMemory).toBe(false);
    }
  });

  it("gives an app in off the in-memory twin, and every other app its durable database", () => {
    setStorageMode("tasks", "off");
    expect(offlineDbForAccount(key, "tasks").inMemory).toBe(true);
    expect(offlineDbForAccount(key, "notes").inMemory).toBe(false);
    // No domain: the cross-domain callers (wipe) always get the durable one.
    expect(offlineDbForAccount(key).inMemory).toBe(false);
  });

  it("writes mirror rows, outbox rows and meta to memory and never to IndexedDB", async () => {
    setStorageMode("tasks", "off");
    const db = offlineDbForAccount(key, "tasks");
    await tasksItemsTable(db).put({
      id: "t1",
      taskListId: "l1",
      data: "{}",
      pendingSync: true,
      updatedAt: 1,
    });
    await enqueueOutboxMutation(username, {
      id: "o1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    await writeMeta(username, "token", "abc", "tasks");

    expect(await tasksItemsTable(db).get("t1")).toBeDefined();
    expect(await readMeta(username, "token", "tasks")).toBe("abc");
    expect((await listOutboxMutationsForDomain(username, "tasks")).map((r) => r.id)).toEqual([
      "o1",
    ]);
    expect(await indexedDbNames()).toEqual([]);
    expect(localStorage.length).toBe(1); // the policy key only
  });

  it("keeps the interface for the outbox: list, get, mark, remove", async () => {
    setStorageMode("tasks", "off");
    await enqueueOutboxMutation(username, {
      id: "m1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    await enqueueOutboxMutation(username, {
      id: "d1",
      domain: "notes",
      op: "create",
      payload: "{}",
    });
    expect((await listOutboxMutations(username)).map((r) => r.id).sort()).toEqual(["d1", "m1"]);
    await markOutboxError(username, "m1", "boom", 500);
    expect((await getOutboxMutation(username, "m1"))?.retries).toBe(1);
    // The row of the durable app really is in the durable database.
    expect(await offlineDbForAccount(key).outbox.get("d1")).toBeDefined();
    expect(await offlineDbForAccount(key).outbox.get("m1")).toBeUndefined();
    await removeOutboxMutation(username, "m1");
    expect(await getOutboxMutation(username, "m1")).toBeUndefined();
  });

  it("parks writes in memory too", async () => {
    setStorageMode("tasks", "off");
    await parkWrites(username, "tasks", [
      { id: "p1", kind: "update", payload: {}, createdAt: 1 } as never,
    ]).catch(() => undefined);
    expect(await indexedDbNames()).toEqual([]);
    expect(Array.isArray(await listParkedWrites(username, "tasks"))).toBe(true);
  });

  it("survives a domain re-registration: memory is not part of the durable cache", async () => {
    setStorageMode("tasks", "off");
    await enqueueOutboxMutation(username, {
      id: "r1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    resetOfflineDatabaseCache();
    expect((await listOutboxMutationsForDomain(username, "tasks")).map((r) => r.id)).toEqual([
      "r1",
    ]);
  });

  it("raises 'not saved until online' for queued rows and clears it when they are sent", async () => {
    setStorageMode("tasks", "off");
    expect(getUnsavedInMemory("tasks").hasUnsaved).toBe(false);
    await enqueueOutboxMutation(username, {
      id: "u1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    await waitFor(() => getUnsavedInMemory("tasks").hasUnsaved);
    expect(getUnsavedInMemory("tasks")).toEqual({ count: 1, hasUnsaved: true });
    expect(getUnsavedInMemory("notes").hasUnsaved).toBe(false);
    await removeOutboxMutation(username, "u1");
    await waitFor(() => !getUnsavedInMemory("tasks").hasUnsaved);
    expect(getUnsavedInMemory("tasks").hasUnsaved).toBe(false);
  });

  it("a collab room in off lives in memory, is shared by name, and flags an unsaved body", async () => {
    setStorageMode("docs", "off");
    const doc = new Y.Doc();
    const room = openCollabPersistence("docs", "room-1", doc);
    await room.whenSynced;
    doc.getText("t").insert(0, "offline edit");
    await room.set(PENDING_SERVER_SAVE_KEY, 1);
    expect(getUnsavedInMemory("docs")).toEqual({ count: 1, hasUnsaved: true });

    // A second store on the same name (what a background reader does) sees the same state.
    const reader = new Y.Doc();
    const second = openCollabPersistence("docs", "room-1", reader);
    await second.whenSynced;
    expect(reader.getText("t").toString()).toBe("offline edit");
    expect(await second.get(PENDING_SERVER_SAVE_KEY)).toBe(1);
    expect(await indexedDbNames()).toEqual([]);

    await second.del(PENDING_SERVER_SAVE_KEY);
    expect(getUnsavedInMemory("docs").hasUnsaved).toBe(false);
  });

  it("a collab room in full still uses y-indexeddb", async () => {
    setStorageMode("docs", "full");
    const doc = new Y.Doc();
    const room = openCollabPersistence("docs", "room-durable", doc);
    await room.whenSynced;
    doc.getText("t").insert(0, "kept");
    await room.destroy();
    expect(await indexedDbNames()).toContain("room-durable");
  });

  it("keeps memory databases apart per account", () => {
    setStorageMode("tasks", "off");
    offlineDbForAccount("a", "tasks");
    offlineDbForAccount("b", "tasks");
    expect(
      memoryOfflineDatabases()
        .map((db) => db.accountKey)
        .sort(),
    ).toEqual(["a", "b"]);
  });
});
