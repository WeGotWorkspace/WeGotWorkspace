/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import Dexie from "dexie";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { changeStorageMode } from "@/lib/offline/core/storage-mode-change";
import {
  countUnsavedInOtherTabs,
  memoryWipeTopic,
  startMemoryWipeResponder,
  wipeMemoryInOtherTabs,
} from "@/lib/offline/core/memory-wipe-broadcast";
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
import { wipeOfflineAccountData } from "@/lib/offline/core/offline-wipe";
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
  STORAGE_POLICY_KEY,
  writeStoragePolicyState,
} from "@/lib/offline/core/storage-policy";
import {
  getUnsavedInMemory,
  resetUnsavedInMemoryForTests,
  setUnsavedInMemory,
} from "@/lib/offline/core/unsaved-in-memory";
import {
  clearMemoryCollabRooms,
  collabRoomsInMemory,
  isWipedCollabPersistence,
  listCollabRoomNames,
  openCollabPersistence,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";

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
      countUnsynced: async () => 0,
      countUploads: async () => 0,
      inMemoryCount: () => 0,
    });
    expect(plan).toMatchObject({ unsent: 0, queuedUploads: 0, needsDialog: false });
  });

  it("asks when only an upload is queued", async () => {
    const plan = await computeSharedSignOutPlan({
      countUnsynced: async () => 0,
      countUploads: async () => 2,
      inMemoryCount: () => 0,
    });
    expect(plan).toMatchObject({ unsent: 0, queuedUploads: 2, needsDialog: true });
  });

  it("throws when a count fails, so the caller asks instead of wiping", async () => {
    await expect(
      computeSharedSignOutPlan({
        countUnsynced: async () => {
          throw new Error("idb down");
        },
      }),
    ).rejects.toThrow();
  });

  describe("against the real device-wide counts", () => {
    beforeEach(resetAll);

    it("counts a change an app in off holds only in memory", async () => {
      setDeviceProfile("shared");
      setUnsavedInMemory("notes", "collab", 2);
      const plan = await computeSharedSignOutPlan();
      expect(plan).toMatchObject({ inMemory: 2, needsDialog: true });
      expect(plan.unsent).toBeGreaterThanOrEqual(2);
    });

    it("counts a listed collab room with an unsent body that no cached row names", async () => {
      setDeviceProfile("shared");
      const doc = new Y.Doc();
      const room = new IndexeddbPersistence("fn-orphan-room:v3", doc);
      await room.whenSynced;
      await room.set(PENDING_SERVER_SAVE_KEY, 1);
      await room.destroy();
      doc.destroy();
      const plan = await computeSharedSignOutPlan();
      expect(plan.unsent).toBe(1);
      expect(plan.needsDialog).toBe(true);
    });
  });
});

describe("useSharedSignOutPlan", () => {
  beforeEach(resetAll);
  afterEach(cleanup);

  it("does not plan for an own profile or an unanswered device", () => {
    setDeviceProfile("own");
    const countUnsynced = vi.fn(async () => 0);
    const { result } = renderHook(() => useSharedSignOutPlan({ countUnsynced }));
    expect(result.current.status).toBe("not-shared");
    expect(countUnsynced).not.toHaveBeenCalled();
  });

  it("plans for a shared profile, counting once even with inline deps", async () => {
    setDeviceProfile("shared");
    const countUnsynced = vi.fn(async () => 2);
    const { result } = renderHook(() =>
      useSharedSignOutPlan({
        countUnsynced: () => countUnsynced(),
        countUploads: async () => 0,
        inMemoryCount: () => 0,
      }),
    );
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.plan?.needsDialog).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(countUnsynced).toHaveBeenCalledTimes(1);
  });

  it("follows the profile while mounted", async () => {
    setDeviceProfile("own");
    const { result } = renderHook(() =>
      useSharedSignOutPlan({ countUnsynced: async () => 0, countUploads: async () => 0 }),
    );
    expect(result.current.status).toBe("not-shared");
    act(() => {
      setDeviceProfile("shared");
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
  });

  it("reports an error instead of a clean plan when counting fails", async () => {
    setDeviceProfile("shared");
    const { result } = renderHook(() =>
      useSharedSignOutPlan({
        countUnsynced: async () => {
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

  const clean: SharedSignOutPlan = { inMemory: 0, unsent: 0, queuedUploads: 0, needsDialog: false };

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

  it("wipes what the device holds, then saves, when the answer is shared", async () => {
    const order: string[] = [];
    const result = await answerDeviceProfile(
      "shared",
      {},
      {
        computePlan: async () => clean,
        wipeDomain: async (domain) => {
          order.push(`wipe:${domain}:${readStoragePolicyState().profile}`);
        },
        wipeMemory: async () => {
          order.push("memory");
        },
        domains: ["notes", "tasks"],
      },
    );
    expect(result.status).toBe("saved");
    expect(order).toEqual(["wipe:notes:null", "wipe:tasks:null", "memory"]);
    expect(readStoragePolicyState().profile).toBe("shared");
  });

  it("leaves the question unanswered when a wipe throws", async () => {
    await expect(
      answerDeviceProfile(
        "shared",
        {},
        {
          computePlan: async () => clean,
          wipeDomain: async () => {
            throw new Error("blocked");
          },
          wipeMemory: async () => undefined,
          domains: ["notes"],
        },
      ),
    ).rejects.toThrow("blocked");
    expect(readStoragePolicyState().profile).toBeNull();
  });

  it("does not discard unsent changes unseen when the answer is shared", async () => {
    const wipeDomain = vi.fn(async () => undefined);
    const plan = { ...clean, unsent: 3, needsDialog: true };
    const deps = {
      computePlan: async () => plan,
      wipeDomain,
      wipeMemory: async () => undefined,
      domains: ["notes"],
    };
    const first = await answerDeviceProfile("shared", {}, deps);
    expect(first).toEqual({ status: "needs-confirm", plan });
    expect(readStoragePolicyState().profile).toBeNull();
    expect(wipeDomain).not.toHaveBeenCalled();

    await answerDeviceProfile("shared", { confirmed: true }, deps);
    expect(readStoragePolicyState().profile).toBe("shared");
    expect(wipeDomain).toHaveBeenCalledWith("notes", { discardQueuedUploads: true });
  });

  it("clears a confirmed answer's memory outbox rows", async () => {
    const username = "answer-user";
    setStorageMode("tasks", "off");
    await enqueueOutboxMutation(username, {
      id: "m1",
      domain: "tasks",
      op: "create",
      payload: "{}",
    });
    await vi.waitFor(() => expect(getUnsavedInMemory("tasks").count).toBe(1));
    await answerDeviceProfile("shared", { confirmed: true }, { domains: [] });
    expect(readStoragePolicyState().profile).toBe("shared");
    await vi.waitFor(() => expect(getUnsavedInMemory("tasks").count).toBe(0));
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
});

describe("a store still held after sign-out", () => {
  beforeEach(resetAll);

  it("does not bring its wiped room back and is marked wiped", async () => {
    setDeviceProfile("shared");
    const doc = new Y.Doc();
    const persistence = openCollabPersistence("notes", "wiped-room", doc);
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    expect(getUnsavedInMemory("notes").count).toBe(1);
    expect(isWipedCollabPersistence(persistence)).toBe(false);

    clearMemoryCollabRooms();
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    doc.getText("t").insert(0, "after the wipe");

    expect(isWipedCollabPersistence(persistence)).toBe(true);
    expect([...((await listCollabRoomNames("notes")) ?? [])]).not.toContain("wiped-room");
    expect(await persistence.get(PENDING_SERVER_SAVE_KEY)).toBeUndefined();
    expect(getUnsavedInMemory("notes").count).toBe(0);
  });
});

describe("shared profile and mode raises", () => {
  beforeEach(resetAll);

  it("keeps collab rooms in memory when an app is raised from off", async () => {
    setDeviceProfile("shared");
    const doc = new Y.Doc();
    const persistence = openCollabPersistence("notes", "gate-raise-room", doc);
    doc.getText("t").insert(0, "unsent");
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    expect(getUnsavedInMemory("notes").count).toBe(1);

    const result = await changeStorageMode("notes", "full");
    expect(result.ok).toBe(true);

    expect(await indexedDB.databases()).toEqual([]);
    expect([...((await listCollabRoomNames("notes")) ?? [])]).toContain("gate-raise-room");
    expect(getUnsavedInMemory("notes").count).toBe(1);
    await persistence.destroy();
  });

  it("copies the rooms of an app that is raised after the profile became own", async () => {
    setDeviceProfile("shared");
    setStorageMode("notes", "full");
    const doc = new Y.Doc();
    const persistence = openCollabPersistence("notes", "gate-raise-room", doc);
    doc.getText("t").insert(0, "unsent");
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    expect(await indexedDB.databases()).toEqual([]);

    writeStoragePolicyState((current) => ({
      ...current,
      profile: "own",
      modes: { notes: "off" },
    }));
    const result = await changeStorageMode("notes", "full");
    expect(result.ok).toBe(true);

    expect([...((await listCollabRoomNames("notes")) ?? [])]).toContain("gate-raise-room");
    const reader = new IndexeddbPersistence("gate-raise-room", new Y.Doc());
    await reader.whenSynced;
    expect(reader.doc.getText("t").toString()).toBe("unsent");
    await reader.destroy();
    await persistence.destroy();
  });
});

describe("memory wipe across tabs", () => {
  it("makes every other tab drop its memory and waits for them", async () => {
    // One channel object per tab, as in a browser: a tab does not hear its own message.
    const wiped: string[] = [];
    const tabA = memoryWipeTopic("wipe-test");
    const unsubscribeB = startMemoryWipeResponder(
      async () => void wiped.push("b"),
      "tab-b",
      memoryWipeTopic("wipe-test"),
    );
    const unsubscribeC = startMemoryWipeResponder(
      async () => void wiped.push("c"),
      "tab-c",
      memoryWipeTopic("wipe-test"),
    );
    const ok = await wipeMemoryInOtherTabs({
      channel: tabA,
      tabId: "tab-a",
      otherTabIds: async () => ["tab-b", "tab-c"],
      timeoutMs: 1000,
    });
    expect(ok).toBe(true);
    expect(wiped.sort()).toEqual(["b", "c"]);
    unsubscribeB();
    unsubscribeC();
  });

  it("sums what the other tabs hold unsaved, for the sign-out screen", async () => {
    const unsubscribeB = startMemoryWipeResponder(
      async () => undefined,
      "tab-b",
      memoryWipeTopic("count-test"),
      () => 2,
    );
    const unsubscribeC = startMemoryWipeResponder(
      async () => undefined,
      "tab-c",
      memoryWipeTopic("count-test"),
      () => 3,
    );
    const total = await countUnsavedInOtherTabs({
      channel: memoryWipeTopic("count-test"),
      tabId: "tab-a",
      otherTabIds: async () => ["tab-b", "tab-c"],
      timeoutMs: 1000,
    });
    expect(total).toBe(5);
    unsubscribeB();
    unsubscribeC();
  });

  it("reports a tab that does not answer in time", async () => {
    const ok = await wipeMemoryInOtherTabs({
      channel: memoryWipeTopic("wipe-test-silent"),
      tabId: "tab-a",
      otherTabIds: async () => ["tab-ghost"],
      timeoutMs: 50,
    });
    expect(ok).toBe(false);
  });

  it("has nothing to wait for without other tabs", async () => {
    expect(await wipeMemoryInOtherTabs({ otherTabIds: async () => [] })).toBe(true);
  });
});
