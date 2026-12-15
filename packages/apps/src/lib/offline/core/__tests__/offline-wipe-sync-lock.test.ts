// @vitest-environment jsdom
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import { offlineDbForAccount, resetOfflineDatabaseCache } from "@/lib/offline/core/offline-db";
import { wipeOfflineDomain } from "@/lib/offline/core/offline-wipe-domain";
import "@/lib/offline/tasks/tasks-schema";
import { syncTasksInbound } from "@/lib/offline/tasks/tasks-inbound-sync";
import {
  readTasksChangesState,
  writeTasksChangesState,
} from "@/lib/offline/tasks/tasks-offline-store";

vi.mock("@/lib/api/wgw/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/tasks")>()),
  listTaskListChanges: vi.fn(),
  listTaskLists: vi.fn(),
  listTasks: vi.fn(),
}));

const { listTaskListChanges, listTaskLists, listTasks } = await import("@/lib/api/wgw/tasks");

/** Exclusive Web Locks in one process: later requests for a name wait for the holder. */
function installFakeLocks(): void {
  const tails = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, _options: unknown, task: () => Promise<unknown>) => {
        const run = (tails.get(name) ?? Promise.resolve()).then(task, task);
        tails.set(
          name,
          run.catch(() => undefined),
        );
        return run;
      },
    },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  installFakeLocks();
});

afterEach(async () => {
  Reflect.deleteProperty(navigator, "locks");
  resetOfflineDatabaseCache();
  for (const row of await indexedDB.databases()) if (row.name) await Dexie.delete(row.name);
  vi.clearAllMocks();
});

describe("domain wipe and a running pull", () => {
  it("waits for a Tasks pull that already read its token", async () => {
    rememberOfflineUsername("tasks", "alice");
    await writeTasksChangesState("alice", "s1");
    const db = offlineDbForAccount("alice");
    await db.table("tasks_task_lists").bulkPut([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    vi.mocked(listTaskListChanges).mockResolvedValue({
      oldState: "s1",
      newState: "s2",
      created: ["a"],
      updated: [],
      destroyed: [],
    } as never);
    let release: () => void = () => {};
    vi.mocked(listTaskLists).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ id: "a", name: "A" }] as never);
        }),
    );
    vi.mocked(listTasks).mockResolvedValue([] as never);

    const pull = syncTasksInbound("alice", { waitForLock: true });
    await vi.waitFor(() => expect(listTaskLists).toHaveBeenCalled());
    const wipe = wipeOfflineDomain("tasks");
    // The wipe has to queue behind the pull, not clear under it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await db.table("tasks_task_lists").count()).toBe(2);
    release();
    await Promise.all([pull, wipe]);

    const rows = await offlineDbForAccount("alice").table("tasks_task_lists").count();
    const token = await readTasksChangesState("alice");
    expect(rows === 2 || token === null).toBe(true);
  });
});
