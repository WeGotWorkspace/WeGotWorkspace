/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  discardMemoryCollabRooms,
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
import {
  enqueueOutboxMutation,
  getOutboxMutation,
  listOutboxMutations,
  settleSentOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import { openCollabRoomPersistence } from "@/lib/collab/collab-room-persistence";
import { countDiscardedUnsyncedChanges } from "@/lib/offline/core/offline-wipe";
import {
  readTasksChangesState,
  writeTasksChangesState,
} from "@/lib/offline/tasks/tasks-offline-store";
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
import "@/lib/offline/drive/drive-schema";
import "@/lib/offline/versions/versions-schema";

const username = "mode-user";
const key = offlineAccountKeyFromUsername(username);

async function indexedDbNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
}

/** An app in `off` with an edit of every kind held only in memory. */
async function fillTasksMemory(): Promise<void> {
  setStorageMode("tasks", "off");
  const db = memoryOfflineDbForAccount(key, "tasks");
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
    const memory = memoryOfflineDbForAccount(key, "tasks");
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

    const memory = memoryOfflineDbForAccount(key, "tasks");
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

  function secondTab(
    channel: string,
    behaviour: { failCopy?: boolean; delayMs?: number[]; onCopy?: () => void } = {},
  ) {
    const log: string[] = [];
    const undo = vi.fn(async () => {
      log.push("undo");
    });
    let copies = 0;
    const tab: StorageModeTab = {
      id: "other",
      copyToDurable: async () => {
        log.push("copy");
        behaviour.onCopy?.();
        const delay = behaviour.delayMs?.[copies++] ?? 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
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
    expect(modeWhenOtherCopied).toEqual(["copy,copy"]);
    await vi.waitFor(() => expect(other.log).toEqual(["copy", "copy", "discard"]));
    other.stop();
  });

  it("copies only while the mode is still off", async () => {
    await fillTasksMemory();
    const modes: string[] = [];
    const channel = `two-tabs-off-${Math.random()}`;
    const other = secondTab(channel, { onCopy: () => modes.push(storagePolicy("tasks").mode) });
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        self: {
          id: "self",
          copyToDurable: async (app) => {
            modes.push(storagePolicy("tasks").mode);
            return copyAppMemoryToDurable(app);
          },
          discardMemory: discardAppMemory,
        },
        topic: storageModeTopic(channel),
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 2_000,
      }),
    );
    expect(result).toEqual({ ok: true });
    await vi.waitFor(() => expect(other.log).toContain("discard"));
    expect(modes).toEqual(["off", "off", "off", "off"]);
    other.stop();
  });

  it("undoes a prepare copy that finishes after the raise gave up", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-slow-prepare-${Math.random()}`;
    const other = secondTab(channel, { delayMs: [150] });
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        topic: storageModeTopic(channel),
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 30,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "tab-unreachable" });
    expect(storagePolicy("tasks").mode).toBe("off");
    await vi.waitFor(() => expect(other.undo).toHaveBeenCalledTimes(1));
    other.stop();
  });

  it("undoes a commit copy that finishes after the raise gave up", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-slow-commit-${Math.random()}`;
    const other = secondTab(channel, { delayMs: [0, 150] });
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        topic: storageModeTopic(channel),
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 60,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "tab-unreachable" });
    expect(storagePolicy("tasks").mode).toBe("off");
    // The prepare copy is undone by the abort, the late commit copy as it settles.
    await vi.waitFor(() => expect(other.undo).toHaveBeenCalledTimes(2));
    other.stop();
  });

  it("undoes a late commit copy before the prepare copy", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-undo-order-${Math.random()}`;
    const order: string[] = [];
    let copies = 0;
    const tab: StorageModeTab = {
      id: "other",
      copyToDurable: async () => {
        const name = copies++ === 0 ? "first" : "second";
        if (name === "second") await new Promise((resolve) => setTimeout(resolve, 150));
        return async () => {
          order.push(name);
        };
      },
      discardMemory: async () => undefined,
    };
    const stop = startStorageModeResponder(tab, storageModeTopic(channel));
    const result = await changeStorageMode(
      "tasks",
      "full",
      tabDeps({
        topic: storageModeTopic(channel),
        otherTabIds: async () => ["other"],
        ackTimeoutMs: 60,
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "tab-unreachable" });
    await vi.waitFor(() => expect(order).toEqual(["second", "first"]));
    stop();
  });

  it("moves an outbox row written after the last copy into the durable outbox", async () => {
    await fillTasksMemory();
    const result = await changeStorageMode(
      "tasks",
      "lean",
      tabDeps({
        self: {
          id: "self",
          copyToDurable: async (app) => {
            const undo = await copyAppMemoryToDurable(app);
            await enqueueOutboxMutation(username, {
              id: `late-${Math.random()}`,
              domain: "tasks",
              op: "create",
              payload: "{}",
            });
            return undo;
          },
          discardMemory: discardAppMemory,
        },
      }),
    );
    expect(result).toEqual({ ok: true });
    const durable = await durableOfflineDbForAccount(key).outbox.toArray();
    expect(durable.filter((row) => row.id.startsWith("late-")).length).toBe(2);
    expect(durable.some((row) => row.id === "o1")).toBe(true);
  });

  it("deletes from the durable database what memory dropped after the last copy", async () => {
    await fillTasksMemory();
    const result = await changeStorageMode(
      "tasks",
      "lean",
      tabDeps({
        self: {
          id: "self",
          copyToDurable: async (app) => {
            const undo = await copyAppMemoryToDurable(app);
            const memory = memoryOfflineDbForAccount(key, "tasks");
            await memory.outbox.delete("o1");
            await tasksItemsTable(memory).delete("t1");
            return undo;
          },
          discardMemory: discardAppMemory,
        },
      }),
    );
    expect(result).toEqual({ ok: true });
    const durable = durableOfflineDbForAccount(key);
    expect(await durable.outbox.get("o1")).toBeUndefined();
    expect(await tasksItemsTable(durable).get("t1")).toBeUndefined();
  });

  it("moves a queued upload written after the last copy into the durable database", async () => {
    setStorageMode("drive", "off");
    const result = await changeStorageMode(
      "drive",
      "full",
      tabDeps({
        self: {
          id: "self",
          copyToDurable: async (app) => {
            const undo = await copyAppMemoryToDurable(app);
            const memory = memoryOfflineDbForAccount(key, "drive");
            await memory
              .table("drive_upload_items")
              .put({ id: "u1", batchId: "b1", status: "queued", createdAt: 1 });
            await memory.table("drive_upload_blobs").put({ id: "u1", data: "bytes" });
            return undo;
          },
          discardMemory: discardAppMemory,
        },
      }),
    );
    expect(result).toEqual({ ok: true });
    const durable = durableOfflineDbForAccount(key);
    expect(await durable.table("drive_upload_items").get("u1")).toMatchObject({ batchId: "b1" });
    expect(await durable.table("drive_upload_blobs").get("u1")).toMatchObject({ data: "bytes" });
  });

  it("moves a Docs checkpoint written after the last copy into the durable database", async () => {
    setStorageMode("docs", "off");
    const result = await changeStorageMode(
      "docs",
      "full",
      tabDeps({
        self: {
          id: "self",
          copyToDurable: async (app) => {
            const undo = await copyAppMemoryToDurable(app);
            const memory = memoryOfflineDbForAccount(key, "docs");
            await memory
              .table("version_checkpoints")
              .put({ checkpointId: "c1", runId: "r1", nodeId: "n1", seq: 1 });
            return undo;
          },
          discardMemory: discardAppMemory,
        },
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(
      await durableOfflineDbForAccount(key).table("version_checkpoints").get("c1"),
    ).toMatchObject({ runId: "r1" });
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
    expect(await tasksItemsTable(memoryOfflineDbForAccount(key, "tasks")).count()).toBe(1);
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
    expect(await tasksItemsTable(memoryOfflineDbForAccount(key, "tasks")).count()).toBe(1);
  });

  it("copies a tab that starts holding memory after the first listing, while the mode is off", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-late-${Math.random()}`;
    let selfCopies = 0;
    let lateListed = false;
    const modeWhenLateCopied: string[] = [];
    const log: string[] = [];
    const lateTab: StorageModeTab = {
      id: "late",
      copyToDurable: async () => {
        modeWhenLateCopied.push(storagePolicy("tasks").mode);
        log.push("copy");
        return async () => undefined;
      },
      discardMemory: async () => {
        log.push("discard");
      },
    };
    let stop = () => {};
    const deps = tabDeps({
      topic: storageModeTopic(channel),
      ackTimeoutMs: 2_000,
      otherTabIds: async () => (lateListed ? ["late"] : []),
    });
    const result = await changeStorageMode("tasks", "lean", {
      ...deps,
      self: {
        ...deps.self,
        copyToDurable: async (app) => {
          const undo = await copyAppMemoryToDurable(app);
          if (++selfCopies === 2) {
            lateListed = true;
            stop = startStorageModeResponder(lateTab, storageModeTopic(channel));
          }
          return undo;
        },
      },
    });
    expect(result).toEqual({ ok: true });
    expect(modeWhenLateCopied).toEqual(["off", "off"]);
    expect(storagePolicy("tasks").mode).toBe("lean");
    await vi.waitFor(() => expect(log).toEqual(["copy", "copy", "discard"]));
    stop();
  });

  it("copies a tab that already acked exactly twice when another tab joins late", async () => {
    await fillTasksMemory();
    const channel = `two-tabs-early-late-${Math.random()}`;
    let selfCopies = 0;
    let lateListed = false;
    const modes: Record<"early" | "late", string[]> = { early: [], late: [] };
    const log: string[] = [];
    const tabFor = (id: "early" | "late", copyMs: number): StorageModeTab => ({
      id,
      copyToDurable: async () => {
        modes[id].push(storagePolicy("tasks").mode);
        await new Promise((resolve) => setTimeout(resolve, copyMs));
        log.push(`${id}:copy`);
        return async () => undefined;
      },
      discardMemory: async () => {
        log.push(`${id}:discard`);
      },
    });
    const stops = [startStorageModeResponder(tabFor("early", 40), storageModeTopic(channel))];
    const deps = tabDeps({
      topic: storageModeTopic(channel),
      ackTimeoutMs: 2_000,
      otherTabIds: async () => (lateListed ? ["early", "late"] : ["early"]),
    });
    const result = await changeStorageMode("tasks", "lean", {
      ...deps,
      self: {
        ...deps.self,
        copyToDurable: async (app) => {
          const undo = await copyAppMemoryToDurable(app);
          if (++selfCopies === 2) {
            lateListed = true;
            stops.push(startStorageModeResponder(tabFor("late", 0), storageModeTopic(channel)));
          }
          return undo;
        },
      },
    });
    expect(result).toEqual({ ok: true });
    await vi.waitFor(() => expect(log).toContain("early:discard"));
    await vi.waitFor(() => expect(log).toContain("late:discard"));
    expect(modes.early).toEqual(["off", "off"]);
    expect(modes.late).toEqual(["off", "off"]);
    expect(log.filter((entry) => entry === "early:copy")).toHaveLength(2);
    expect(log.indexOf("early:discard")).toBeGreaterThan(log.lastIndexOf("early:copy"));
    stops.forEach((stop) => stop());
  });

  it("keeps the mode off and does not discard a late tab that never answers", async () => {
    await fillTasksMemory();
    let selfCopies = 0;
    let lateListed = false;
    const discard = vi.fn(async () => undefined);
    const deps = tabDeps({
      ackTimeoutMs: 30,
      otherTabIds: async () => (lateListed ? ["late"] : []),
    });
    const result = await changeStorageMode("tasks", "lean", {
      ...deps,
      self: {
        ...deps.self,
        copyToDurable: async (app) => {
          const undo = await copyAppMemoryToDurable(app);
          if (++selfCopies === 2) lateListed = true;
          return undo;
        },
        discardMemory: discard,
      },
    });
    expect(result).toMatchObject({ ok: false, reason: "tab-unreachable" });
    expect(storagePolicy("tasks").mode).toBe("off");
    expect(discard).not.toHaveBeenCalled();
    expect(await tasksItemsTable(durableOfflineDbForAccount(key)).count()).toBe(0);
  });
});

describe("memory data of an app in off", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetOfflineDatabaseCache();
    resetMemoryOfflineDatabasesForTests();
    resetUnsavedInMemoryForTests();
    resetMemoryCollabRoomsForTests();
    vi.restoreAllMocks();
    for (const name of await indexedDbNames()) await Dexie.delete(name);
  });

  it("leaves no durable outbox row that memory settled between the two copies", async () => {
    await fillTasksMemory();
    await copyAppMemoryToDurable("tasks");
    const durable = durableOfflineDbForAccount(key);
    expect(await durable.outbox.get("o1")).toBeDefined();
    // The flush settles the row in memory while the mode is still off.
    await memoryOfflineDbForAccount(key, "tasks").outbox.delete("o1");
    await copyAppMemoryToDurable("tasks");
    expect(await durable.outbox.get("o1")).toBeUndefined();
  });

  it("settles a sent row in both databases while a raise is under way", async () => {
    await fillTasksMemory();
    await copyAppMemoryToDurable("tasks");
    const sent = (await memoryOfflineDbForAccount(key, "tasks").outbox.get("o1"))!;
    expect(await settleSentOutboxMutation(username, sent)).toEqual({ kind: "removed" });
    expect(await durableOfflineDbForAccount(key).outbox.get("o1")).toBeUndefined();
    expect(await listOutboxMutations(username)).toEqual([]);
  });

  it("lists and reads the row of the database the app writes to once the mode is raised", async () => {
    setStorageMode("tasks", "off");
    const row = { id: "o1", domain: "tasks", op: "update", createdAt: 1, retries: 0 };
    await memoryOfflineDbForAccount(key, "tasks").outbox.put({ ...row, payload: "old" });
    await durableOfflineDbForAccount(key).outbox.put({ ...row, payload: "new" });
    setStorageMode("tasks", "full");
    expect((await listOutboxMutations(username)).map((r) => r.payload)).toEqual(["new"]);
    expect((await getOutboxMutation(username, "o1"))?.payload).toBe("new");
  });

  it("resets the Tasks changes state and leaves no meta of the app after a discard", async () => {
    setStorageMode("tasks", "off");
    await writeTasksChangesState(username, "state-1");
    expect(await readTasksChangesState(username)).toBe("state-1");
    await writeTasksChangesState(username, null);
    expect(await readTasksChangesState(username)).toBeNull();
    await writeTasksChangesState(username, "state-2");
    await discardAppMemory("tasks");
    expect(await memoryOfflineDbForAccount(key, "tasks").meta.count()).toBe(0);
  });

  it("counts what an app in off holds in memory as lost on sign-out", async () => {
    await fillTasksMemory();
    await vi.waitFor(async () => expect(await countDiscardedUnsyncedChanges()).toBe(1));
  });

  it("keeps Notes and Docs editors on their own policy", async () => {
    setStorageMode("notes", "off");
    setStorageMode("docs", "full");
    const noteRoom = openCollabRoomPersistence("note-room", new Y.Doc(), "notes");
    await noteRoom.whenSynced;
    expect(readMemoryCollabRooms("notes").map((r) => r.name)).toEqual(["note-room"]);
    expect(await indexedDbNames()).not.toContain("note-room");

    setStorageMode("notes", "full");
    setStorageMode("docs", "off");
    const noteDurable = openCollabRoomPersistence("note-room-2", new Y.Doc(), "notes");
    await noteDurable.whenSynced;
    expect(readMemoryCollabRooms("docs")).toEqual([]);
    expect(await indexedDbNames()).toContain("note-room-2");
    await noteDurable.destroy();
  });

  it("moves a room an open editor holds to y-indexeddb, so later edits are kept", async () => {
    setStorageMode("notes", "off");
    const doc = new Y.Doc();
    const editor = openCollabPersistence("notes", "open-room", doc);
    await editor.whenSynced;
    doc.getText("t").insert(0, "before");
    expect(await changeStorageMode("notes", "full", tabDeps())).toEqual({ ok: true });
    doc.getText("t").insert(6, " after");
    await editor.set(PENDING_SERVER_SAVE_KEY, 1);
    await editor.destroy();

    expect(readMemoryCollabRooms("notes")).toEqual([]);
    const reopened = new Y.Doc();
    const durable = new IndexeddbPersistence("open-room", reopened);
    await durable.whenSynced;
    expect(reopened.getText("t").toString()).toBe("before after");
    expect(await durable.get(PENDING_SERVER_SAVE_KEY)).toBe(1);
    await durable.destroy();
  });

  it("keeps the updates a closed editor made after the last copy", async () => {
    setStorageMode("notes", "off");
    const doc = new Y.Doc();
    const editor = openCollabPersistence("notes", "closed-room", doc);
    await editor.whenSynced;
    doc.getText("t").insert(0, "before");
    const undo = await copyAppMemoryToDurable("notes");
    void undo;
    doc.getText("t").insert(6, " after");
    await editor.destroy();
    await discardMemoryCollabRooms("notes");

    const reopened = new Y.Doc();
    const durable = new IndexeddbPersistence("closed-room", reopened);
    await durable.whenSynced;
    expect(reopened.getText("t").toString()).toBe("before after");
    await durable.destroy();
  });

  it("deletes a collab database a failed copy created", async () => {
    setStorageMode("docs", "off");
    const doc = new Y.Doc();
    const room = openCollabPersistence("docs", "doc-created", doc);
    await room.whenSynced;
    doc.getText("t").insert(0, "typed");
    vi.spyOn(IndexeddbPersistence.prototype, "get").mockResolvedValue(undefined);
    await room.set(PENDING_SERVER_SAVE_KEY, 1);
    const result = await changeStorageMode("docs", "full", tabDeps());
    expect(result).toMatchObject({ ok: false, reason: "copy-failed" });
    expect(await indexedDbNames()).not.toContain("doc-created");
  });
});
