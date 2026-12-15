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

/**
 * Web Locks in one process, in request order: an exclusive request waits for every earlier
 * holder, a shared one only for an earlier exclusive request.
 */
function installFakeLocks(): void {
  type Entry = { exclusive: boolean; done: Promise<unknown> };
  const queues = new Map<string, Entry[]>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, options: { mode?: string }, task: () => Promise<unknown>) => {
        const exclusive = options.mode !== "shared";
        const queue = queues.get(name) ?? [];
        queues.set(name, queue);
        const earlier = queue.filter((entry) => exclusive || entry.exclusive).map((e) => e.done);
        const run = Promise.allSettled(earlier).then(task);
        queue.push({ exclusive, done: run.catch(() => undefined) });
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
  it("lets two pulls of one domain run together", async () => {
    const { withInboundSyncLock } = await import("@/lib/offline/core/connectivity-sync-runner");
    let release: () => void = () => {};
    const first = withInboundSyncLock(
      "notes",
      "alice",
      () => new Promise<void>((r) => (release = r)),
    );
    let second = false;
    await withInboundSyncLock("notes", "alice", async () => {
      second = true;
    });
    expect(second).toBe(true);
    release();
    await first;
  });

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
