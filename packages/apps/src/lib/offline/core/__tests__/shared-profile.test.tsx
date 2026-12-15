/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerDeviceProfile,
  useDeviceProfileQuestion,
} from "@/lib/offline/core/device-profile-question";
import {
  memoryOfflineDatabases,
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  countDiscardedUnsyncedChanges,
  wipeOfflineAccountData,
} from "@/lib/offline/core/offline-wipe";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { copyAppMemoryToDurable, discardAppMemory } from "@/lib/offline/core/memory-offline-data";
import { changeStorageMode, storageModeTopic } from "@/lib/offline/core/storage-mode-change";
import { enqueueOutboxMutation } from "@/lib/offline/core/outbox-store";
import {
  computeSharedSignOutPlan,
  useSharedSignOutPlan,
  type SharedSignOutPlan,
} from "@/lib/offline/core/shared-sign-out-plan";
import {
  readStoragePolicyState,
  setDeviceProfile,
  setStorageMode,
  storagePolicy,
  STORAGE_POLICY_KEY,
} from "@/lib/offline/core/storage-policy";
import {
  getUnsavedInMemory,
  resetUnsavedInMemoryForTests,
  setUnsavedInMemory,
} from "@/lib/offline/core/unsaved-in-memory";
import {
  collabRoomsInMemory,
  memoryCollabRoomNames,
  openCollabPersistence,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";

const counts = (outboxRows: number, pendingCollabBodies = 0, queuedUploads = 0) => ({
  outboxRows,
  pendingCollabBodies,
  queuedUploads,
  total: outboxRows + pendingCollabBodies + queuedUploads,
});

async function resetAll(): Promise<void> {
  localStorage.clear();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
  resetUnsavedInMemoryForTests();
  resetMemoryCollabRoomsForTests();
  for (const row of await indexedDB.databases()) if (row.name) await Dexie.delete(row.name);
}

describe("computeSharedSignOutPlan", () => {
  it("needs no dialog when nothing is unsent and no upload is queued", async () => {
    const plan = await computeSharedSignOutPlan({
      domains: ["drive", "notes"],
      countDomain: async () => counts(0),
      inMemoryCount: () => 0,
    });
    expect(plan).toMatchObject({ unsent: 0, queuedUploads: 0, needsDialog: false });
  });

  it("sums outbox rows, collab bodies and in-memory changes over every domain", async () => {
    const byDomain: Record<string, ReturnType<typeof counts>> = {
      drive: counts(1, 0, 3),
      notes: counts(2, 1),
      tasks: counts(4),
    };
    const plan = await computeSharedSignOutPlan({
      domains: Object.keys(byDomain),
      countDomain: async (domain) => byDomain[domain]!,
      inMemoryCount: () => 5,
    });
    expect(plan).toMatchObject({
      outboxRows: 7,
      pendingCollabBodies: 1,
      inMemory: 5,
      queuedUploads: 3,
      unsent: 13,
      needsDialog: true,
    });
  });

  it("asks when only an upload is queued", async () => {
    const plan = await computeSharedSignOutPlan({
      domains: ["drive"],
      countDomain: async () => counts(0, 0, 2),
      inMemoryCount: () => 0,
    });
    expect(plan.unsent).toBe(0);
    expect(plan.needsDialog).toBe(true);
  });

  it("counts a change held only in an app's memory", async () => {
    await resetAll();
    setUnsavedInMemory("notes", "collab", 2);
    const plan = await computeSharedSignOutPlan({
      domains: [],
      countDomain: async () => counts(0),
    });
    expect(plan).toMatchObject({ inMemory: 2, unsent: 2, needsDialog: true });
  });
});

describe("useSharedSignOutPlan", () => {
  afterEach(cleanup);

  it("does not plan for an own profile or an unanswered device", () => {
    const countDomain = vi.fn(async () => counts(0));
    const { result } = renderHook(() => useSharedSignOutPlan({ profile: "own", countDomain }));
    expect(result.current.status).toBe("not-shared");
    expect(countDomain).not.toHaveBeenCalled();
  });

  it("plans for a shared profile", async () => {
    const { result } = renderHook(() =>
      useSharedSignOutPlan({
        profile: "shared",
        domains: ["notes"],
        countDomain: async () => counts(2),
        inMemoryCount: () => 0,
      }),
    );
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.plan?.needsDialog).toBe(true);
  });

  it("reports an error instead of a clean plan when counting fails", async () => {
    const { result } = renderHook(() =>
      useSharedSignOutPlan({
        profile: "shared",
        domains: ["notes"],
        countDomain: async () => {
          throw new Error("idb down");
        },
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("error"));
  });
});

describe("device profile question", () => {
  beforeEach(resetAll);
  afterEach(cleanup);

  const clean: SharedSignOutPlan = {
    outboxRows: 0,
    pendingCollabBodies: 0,
    inMemory: 0,
    queuedUploads: 0,
    unsent: 0,
    needsDialog: false,
  };

  it("leaves an existing device asked-for but behaving as today", () => {
    const { result } = renderHook(() => useDeviceProfileQuestion());
    expect(result.current.shouldAsk).toBe(true);
    expect(readStoragePolicyState().profile).toBeNull();
  });

  it("stops asking once answered", async () => {
    const { result } = renderHook(() => useDeviceProfileQuestion());
    await act(async () => {
      await result.current.answer("own");
    });
    expect(result.current.shouldAsk).toBe(false);
    expect(readStoragePolicyState().profile).toBe("own");
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toContain("own");
  });

  it("wipes what the device holds when the answer is shared", async () => {
    const wipeDomain = vi.fn(async () => undefined);
    const result = await answerDeviceProfile(
      "shared",
      {},
      { computePlan: async () => clean, wipeDomain, domains: ["notes", "tasks"] },
    );
    expect(result.status).toBe("saved");
    expect(readStoragePolicyState().profile).toBe("shared");
    expect(wipeDomain).toHaveBeenCalledTimes(2);
    expect(wipeDomain).toHaveBeenCalledWith("notes", { discardQueuedUploads: false });
  });

  it("does not discard unsent changes unseen when the answer is shared", async () => {
    const wipeDomain = vi.fn(async () => undefined);
    const plan = { ...clean, unsent: 3, outboxRows: 3, needsDialog: true };
    const first = await answerDeviceProfile(
      "shared",
      {},
      { computePlan: async () => plan, wipeDomain, domains: ["notes"] },
    );
    expect(first).toEqual({ status: "needs-confirm", plan });
    expect(readStoragePolicyState().profile).toBeNull();
    expect(wipeDomain).not.toHaveBeenCalled();

    await answerDeviceProfile(
      "shared",
      { confirmed: true },
      { computePlan: async () => plan, wipeDomain, domains: ["notes"] },
    );
    expect(readStoragePolicyState().profile).toBe("shared");
    expect(wipeDomain).toHaveBeenCalledWith("notes", { discardQueuedUploads: true });
  });
});

describe("device profile answer: failure and memory", () => {
  beforeEach(resetAll);
  afterEach(cleanup);

  const clean: SharedSignOutPlan = {
    outboxRows: 0,
    pendingCollabBodies: 0,
    inMemory: 0,
    queuedUploads: 0,
    unsent: 0,
    needsDialog: false,
  };

  it("leaves the profile unanswered when a wipe throws", async () => {
    const wipeDomain = vi.fn(async () => {
      throw new Error("blocked");
    });
    await expect(
      answerDeviceProfile(
        "shared",
        {},
        { computePlan: async () => clean, wipeDomain, domains: ["notes"] },
      ),
    ).rejects.toThrow("blocked");
    expect(readStoragePolicyState().profile).toBeNull();
  });

  it("removes a memory outbox row when a confirmed shared answer discards it", async () => {
    setStorageMode("tasks", "off");
    const username = "answer-user";
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
    await enqueueOutboxMutation(username, {
      id: "o1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    expect(await db.outbox.count()).toBe(1);
    await answerDeviceProfile(
      "shared",
      { confirmed: true },
      {
        computePlan: async () => ({ ...clean, inMemory: 1, unsent: 1, needsDialog: true }),
        wipeDomain: async () => undefined,
        domains: [],
      },
    );
    expect(await db.outbox.count()).toBe(0);
    expect(readStoragePolicyState().profile).toBe("shared");
  });
});

describe("shared profile behaviors", () => {
  beforeEach(resetAll);

  it("persists no collab room even when an app is raised to full", () => {
    setDeviceProfile("shared");
    setStorageMode("notes", "full");
    expect(collabRoomsInMemory("notes")).toBe(true);
    expect(collabRoomsInMemory("docs")).toBe(true);
  });

  it("keeps collab rooms durable on an own profile in full mode", () => {
    setDeviceProfile("own");
    expect(collabRoomsInMemory("notes")).toBe(false);
  });

  it("sign-out clears what apps in off hold in memory and its count", async () => {
    setDeviceProfile("shared");
    const username = "shared-user";
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
    expect(memoryOfflineDatabases()).toContain(db);
    await enqueueOutboxMutation(username, {
      id: "o1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    await vi.waitFor(() => expect(getUnsavedInMemory("tasks").count).toBeGreaterThan(0));
    await wipeOfflineAccountData();
    for (const memory of memoryOfflineDatabases()) {
      for (const table of memory.tables) expect(await table.count()).toBe(0);
    }
    await vi.waitFor(() => expect(getUnsavedInMemory("tasks").count).toBe(0));
  });

  it("counts an unsaved room that no cached row names", async () => {
    const doc = new Y.Doc();
    const room = new IndexeddbPersistence("orphan-node:v3", doc);
    await room.whenSynced;
    await room.set(PENDING_SERVER_SAVE_KEY, "1");
    await room.destroy();
    expect(await countDiscardedUnsyncedChanges()).toBe(1);
  });

  it("keeps rooms in memory when an app is raised from off on a shared profile", async () => {
    setDeviceProfile("shared");
    const doc = new Y.Doc();
    const store = openCollabPersistence("notes", "note-1:v2", doc);
    await store.whenSynced;
    doc.getText("t").insert(0, "unsent");
    const result = await changeStorageMode("notes", "full", {
      self: { id: "tab", copyToDurable: copyAppMemoryToDurable, discardMemory: discardAppMemory },
      topic: storageModeTopic("shared-raise-test"),
      otherTabIds: async () => [],
      ackTimeoutMs: 100,
      applyMode: (app, mode) => void setStorageMode(app, mode),
      readMode: (app) => storagePolicy(app).mode,
    });
    expect(result.ok).toBe(true);
    expect(memoryCollabRoomNames("notes")).toContain("note-1:v2");
    const names = (await indexedDB.databases()).map((row) => row.name);
    expect(names).not.toContain("note-1:v2");
  });
});
