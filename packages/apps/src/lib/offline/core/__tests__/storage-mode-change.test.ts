/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  openCollabPersistence,
  readMemoryCollabRooms,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import { copyAppMemoryToDurable, discardAppMemory } from "@/lib/offline/core/memory-offline-data";
import {
  durableOfflineDbForAccount,
  memoryOfflineDbForAccount,
  offlineAccountKeyFromUsername,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { enqueueOutboxMutation } from "@/lib/offline/core/outbox-store";
import {
  changeStorageMode,
  startStorageModeResponder,
  storageModeTopic,
  type StorageModeChangeDeps,
  type StorageModeTab,
} from "@/lib/offline/core/storage-mode-change";
import { setStorageMode, storagePolicy } from "@/lib/offline/core/storage-policy";
import { resetUnsavedInMemoryForTests } from "@/lib/offline/core/unsaved-in-memory";
import { tasksItemsTable } from "@/lib/offline/tasks/tasks-schema";

const username = "mode-user";
const key = offlineAccountKeyFromUsername(username);

async function indexedDbNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
}

/** An app in `off` with an edit of every kind held only in memory. */
async function fillTasksMemory(): Promise<void> {
  setStorageMode("tasks", "off");
  const db = memoryOfflineDbForAccount(key);
  await tasksItemsTable(db).put({
    id: "t1",
    taskListId: "l1",
    data: '{"title":"typed offline"}',
    pendingSync: true,
    updatedAt: 1,
  });
  await enqueueOutboxMutation(username, { id: "o1", domain: "tasks", op: "create", payload: "{}" });
  await writeMeta(username, "token", "abc", "tasks");
}

function tabDeps(overrides: Partial<StorageModeChangeDeps> = {}): StorageModeChangeDeps {
  const self: StorageModeTab = {
    id: "self",
    copyToDurable: copyAppMemoryToDurable,
    discardMemory: discardAppMemory,
  };
  return {
    self,
    topic: storageModeTopic(`test-${Math.random()}`),
    otherTabIds: async () => [],
    ackTimeoutMs: 100,
    applyMode: (app, mode) => void setStorageMode(app, mode),
    readMode: (app) => storagePolicy(app).mode,
    ...overrides,
  };
}

describe("raising a mode out of off", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetOfflineDatabaseCache();
    resetMemoryOfflineDatabasesForTests();
    resetUnsavedInMemoryForTests();
    resetMemoryCollabRoomsForTests();
    vi.restoreAllMocks();
    for (const name of await indexedDbNames()) await Dexie.delete(name);
  });

  it("copies outbox rows, mirror rows and meta into the durable backend, then discards memory", async () => {
    await fillTasksMemory();
    const result = await changeStorageMode("tasks", "lean", tabDeps());
    expect(result).toEqual({ ok: true });
    expect(storagePolicy("tasks").mode).toBe("lean");

    const durable = durableOfflineDbForAccount(key);
    expect((await tasksItemsTable(durable).get("t1"))?.data).toContain("typed offline");
    expect((await durable.outbox.get("o1"))?.op).toBe("create");
    expect(await readMeta(username, "token", "tasks")).toBe("abc");
    const memory = memoryOfflineDbForAccount(key);
    expect(await tasksItemsTable(memory).count()).toBe(0);
    expect(await memory.outbox.count()).toBe(0);
  });

  it("copies before it saves the mode, and discards only after", async () => {
    await fillTasksMemory();
    const order: string[] = [];
    const deps = tabDeps({
      self: {
        id: "self",
        copyToDurable: async (app) => {
          const undo = await copyAppMemoryToDurable(app);
          order.push(`copied (mode ${storagePolicy("tasks").mode})`);
          return undo;
        },
        discardMemory: async (app) => {
          order.push(`discard (mode ${storagePolicy("tasks").mode})`);
          await discardAppMemory(app);
        },
      },
    });
    await changeStorageMode("tasks", "full", deps);
    expect(order[0]).toBe("copied (mode off)");
    expect(order.at(-1)).toBe("discard (mode full)");
  });

  it("moves a collab room and its unsaved flag into y-indexeddb", async () => {
    setStorageMode("docs", "off");
    const doc = new Y.Doc();
    const room = openCollabPersistence("docs", "doc-room", doc);
    await room.whenSynced;
    doc.getText("t").insert(0, "typed offline");
    await room.set(PENDING_SERVER_SAVE_KEY, 1);
    expect(await indexedDbNames()).not.toContain("doc-room");

    expect(await changeStorageMode("docs", "lean", tabDeps())).toEqual({ ok: true });
    expect(readMemoryCollabRooms("docs")).toEqual([]);

    const reopened = new Y.Doc();
    const durable = openCollabPersistence("docs", "doc-room", reopened);
    await durable.whenSynced;
    expect(reopened.getText("t").toString()).toBe("typed offline");
    expect(await durable.get(PENDING_SERVER_SAVE_KEY)).toBe(1);
    await durable.destroy();
  });

  it("keeps the mode and the memory when a copy fails, and leaves nothing half-copied", async () => {
    await fillTasksMemory();
    const durable = durableOfflineDbForAccount(key);
    // The mirror rows copy, then the outbox copy fails.
    const tableClass = Object.getPrototypeOf(durable.table("outbox")) as {
      bulkPut: (...args: unknown[]) => Promise<unknown>;
    };
    const realBulkPut = tableClass.bulkPut;
    vi.spyOn(tableClass, "bulkPut").mockImplementation(function (this: { name: string }, ...args) {
      if (this.name === "outbox") return Promise.reject(new Error("quota"));
      return realBulkPut.apply(this, args);
    });

    const result = await changeStorageMode("tasks", "lean", tabDeps());
    expect(result).toMatchObject({ ok: false, reason: "copy-failed" });
    expect(storagePolicy("tasks").mode).toBe("off");

    const memory = memoryOfflineDbForAccount(key);
    expect(await tasksItemsTable(memory).count()).toBe(1);
    expect(await memory.outbox.count()).toBe(1);
    expect(await tasksItemsTable(durable).count()).toBe(0);
  });

  it("keeps a failed collab copy unchanged too", async () => {
    setStorageMode("docs", "off");
    const doc = new Y.Doc();
    const room = openCollabPersistence("docs", "doc-fail", doc);
    await room.whenSynced;
    doc.getText("t").insert(0, "typed offline");
    await room.set(PENDING_SERVER_SAVE_KEY, 1);
    // A durable store that does not keep what it was given: the read-back finds no flag.
    const get = vi.spyOn(IndexeddbPersistence.prototype, "get").mockResolvedValue(undefined);
    const result = await changeStorageMode("docs", "full", tabDeps());
    get.mockRestore();
    expect(result).toMatchObject({ ok: false, reason: "copy-failed" });
    expect(storagePolicy("docs").mode).toBe("off");
    expect(readMemoryCollabRooms("docs").map((r) => r.name)).toEqual(["doc-fail"]);
    expect(readMemoryCollabRooms("docs")[0]?.values).toEqual([[PENDING_SERVER_SAVE_KEY, 1]]);
  });

  it("changes nothing in memory when the mode only goes down or sideways", async () => {
    setStorageMode("tasks", "full");
    expect(await changeStorageMode("tasks", "lean", tabDeps())).toEqual({ ok: true });
    expect(storagePolicy("tasks").mode).toBe("lean");
    expect(await changeStorageMode("tasks", "off", tabDeps())).toEqual({ ok: true });
    expect(storagePolicy("tasks").mode).toBe("off");
  });
});

describe("raising a mode while a second tab holds memory", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetOfflineDatabaseCache();
    resetMemoryOfflineDatabasesForTests();
    resetUnsavedInMemoryForTests();
    vi.restoreAllMocks();
    for (const name of await indexedDbNames()) await Dexie.delete(name);
  });

  function secondTab(channel: string, behaviour: { failCopy?: boolean } = {}) {
    const log: string[] = [];
    const undo = vi.fn(async () => {
      log.push("undo");
    });
    const tab: StorageModeTab = {
      id: "other",
      copyToDurable: async () => {
        log.push("copy");
        if (behaviour.failCopy) throw new Error("no space");
        return undo;
      },
      discardMemory: async () => {
        log.push("discard");
      },
    };
    const stop = startStorageModeResponder(tab, storageModeTopic(channel));
    return { log, undo, stop };
  }

  it("waits for the other tab's copy, then saves the mode, then the other tab discards", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-${Math.random()}`;
    const other = secondTab(channel);
    const modeWhenOtherCopied: string[] = [];
    const topic = storageModeTopic(channel);
    const result = await changeStorageMode(
      "tasks",
      "lean",
      tabDeps({
        topic,
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 2_000,
        applyMode: (app, mode) => {
          modeWhenOtherCopied.push(other.log.join(","));
          setStorageMode(app, mode);
        },
      }),
    );
    expect(result).toEqual({ ok: true });
    // The other tab had copied before the mode was saved.
    expect(modeWhenOtherCopied).toEqual(["copy"]);
    await vi.waitFor(() => expect(other.log).toEqual(["copy", "copy", "discard"]));
    other.stop();
  });

  it("keeps the mode and undoes every copy when the other tab cannot copy", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-fail-${Math.random()}`;
    const other = secondTab(channel, { failCopy: true });
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        topic: storageModeTopic(channel),
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 2_000,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "copy-failed" });
    expect(storagePolicy("tasks").mode).toBe("off");
    expect(await tasksItemsTable(memoryOfflineDbForAccount(key)).count()).toBe(1);
    expect(await tasksItemsTable(durableOfflineDbForAccount(key)).count()).toBe(0);
    expect(other.log).not.toContain("discard");
    other.stop();
  });

  it("keeps the mode when a tab that holds memory never answers", async () => {
    await fillTasksMemory();
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        topic: storageModeTopic(`two-tabs-silent-${Math.random()}`),
        otherTabIds: async () => ["frozen-tab"],
        ackTimeoutMs: 30,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "tab-unreachable" });
    expect(storagePolicy("tasks").mode).toBe("off");
    expect(await tasksItemsTable(memoryOfflineDbForAccount(key)).count()).toBe(1);
  });
});
