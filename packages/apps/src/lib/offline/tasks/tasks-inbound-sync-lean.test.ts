/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/models/tasks-types";
import { syncTasksInbound } from "@/lib/offline/tasks/tasks-inbound-sync";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

const reconcileTasksSnapshot = vi.fn();
const DAY_MS = 24 * 60 * 60 * 1000;

vi.mock("@/lib/api/wgw/tasks", () => ({
  fetchTasksLiveBootstrap: async () => ({ data: { taskLists: [], tasks: [] } }),
  isTasksCannotCalculateChanges: () => false,
  listTaskListChanges: async () => ({ newState: "s1", created: [], updated: [], destroyed: [] }),
  listTaskLists: vi.fn(),
  listTasks: vi.fn(),
}));
vi.mock("@/lib/offline/core/connectivity-sync-runner", () => ({
  withOutboxLock: async (_d: string, _u: string, fn: () => unknown) => fn(),
  withOutboxLockIfFree: async (_d: string, _u: string, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/offline/tasks/tasks-offline-store", () => ({
  readTasksChangesState: async () => null,
  writeTasksChangesState: vi.fn(),
}));
vi.mock("@/lib/offline/tasks/tasks-inbound", () => ({
  ingestRemoteTaskList: vi.fn(),
  ingestRemoteTaskListDestroyed: vi.fn(),
  readTasksPendingWrites: async () => ({
    tasks: new Map([["queued-old", {}]]),
    lists: new Set(),
    deletingLists: new Set(),
  }),
  reconcileTaskListResync: vi.fn(),
  reconcileTasksSnapshot: (...args: unknown[]) => reconcileTasksSnapshot(...args),
}));
vi.mock("@/lib/offline/core/opened-items", () => ({
  readOpenedItemIds: async () => new Set(["opened-old"]),
}));

function task(id: string, daysAgo: number): Task {
  return { id, updated: new Date(Date.now() - daysAgo * DAY_MS).toISOString() } as Task;
}

async function keptIds(): Promise<string[]> {
  await syncTasksInbound("ada");
  const accepts = reconcileTasksSnapshot.mock.calls[0]?.[3] as (task: Task) => boolean;
  return ["recent", "old", "opened-old", "queued-old"].filter((id) =>
    accepts(task(id, id === "recent" ? 2 : 90)),
  );
}

describe("syncTasksInbound by storage mode", () => {
  beforeEach(() => {
    localStorage.clear();
    reconcileTasksSnapshot.mockReset();
  });

  it("keeps every task in full, as before", async () => {
    expect(await keptIds()).toEqual(["recent", "old", "opened-old", "queued-old"]);
  });

  it("keeps the recent, opened and queued tasks in lean", async () => {
    setStorageMode("tasks", "lean");
    expect(await keptIds()).toEqual(["recent", "opened-old", "queued-old"]);
  });
});
