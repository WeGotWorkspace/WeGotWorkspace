import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import {
  ingestRemoteTask,
  ingestRemoteTaskDestroyed,
  ingestRemoteTaskList,
  ingestRemoteTaskListDestroyed,
  ingestRemoteTaskChanges,
  readTasksPendingWrites,
  reconcileTasksSnapshot,
} from "@/lib/offline/tasks/tasks-inbound";

const outboxRows = vi.fn<() => Promise<OfflineOutboxRow[]>>();
const listPending = vi.fn<() => Promise<string[]>>();
const upsert = vi.fn();
const remove = vi.fn();
const upsertList = vi.fn();
const removeList = vi.fn();
const listTasksForList = vi.fn<() => Promise<Task[]>>();
const readCache = vi.fn<() => Promise<{ data: { tasks: Task[]; taskLists: TaskList[] } } | null>>();
const reportConflicts = vi.fn();
const getCached = vi.fn(async (_user: string, _id: string): Promise<Task | null> => null);

async function pendingNone() {
  return readTasksPendingWrites("ada");
}

vi.mock("@/lib/offline/core/outbox-store", () => ({
  listOutboxMutationsForDomain: () => outboxRows(),
}));

vi.mock("@/lib/offline/tasks/tasks-offline-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/offline/tasks/tasks-offline-store")>();
  return {
    tasksOutboxTaskId: actual.tasksOutboxTaskId,
    tasksOutboxTaskListId: actual.tasksOutboxTaskListId,
    listPendingTaskIds: () => listPending(),
    upsertTaskInCache: (...args: unknown[]) => upsert(...args),
    removeTaskFromCache: (...args: unknown[]) => remove(...args),
    upsertTaskListInCache: (...args: unknown[]) => upsertList(...args),
    removeTaskListFromCache: (...args: unknown[]) => removeList(...args),
    listCachedTasksForList: () => listTasksForList(),
    readTasksBootstrapFromCache: () => readCache(),
    getTaskFromCache: (user: string, id: string) => getCached(user, id),
  };
});

vi.mock("@/lib/offline/tasks/tasks-sync-conflicts", () => ({
  reportTasksSyncConflicts: (...args: unknown[]) => reportConflicts(...args),
}));

function task(id: string, title: string, etag: string, taskListId = "inbox"): Task {
  return {
    "@type": "Task",
    id,
    taskListId,
    uid: `urn:uuid:${id}`,
    title,
    description: null,
    due: null,
    workflowStatus: "needs-action",
    priority: null,
    isDraft: false,
    sortOrder: 0,
    categories: [],
    etag,
  } as Task;
}

function list(id: string, name: string): TaskList {
  return {
    id,
    name,
    color: null,
    scope: "personal",
    groupSlug: null,
    sortOrder: 0,
    isDefault: false,
    isSubscribed: true,
  } as TaskList;
}

function outbox(
  op: string,
  payload: Record<string, unknown>,
  ifInState?: string,
): OfflineOutboxRow {
  return {
    id: `row-${op}-${JSON.stringify(payload)}`,
    domain: "tasks",
    op,
    payload: JSON.stringify(payload),
    ifInState,
  } as OfflineOutboxRow;
}

describe("tasks-inbound", () => {
  beforeEach(() => {
    for (const mock of [
      outboxRows,
      listPending,
      upsert,
      remove,
      upsertList,
      removeList,
      listTasksForList,
      readCache,
      reportConflicts,
    ]) {
      mock.mockReset();
    }
    outboxRows.mockResolvedValue([]);
    listPending.mockResolvedValue([]);
    listTasksForList.mockResolvedValue([]);
    readCache.mockResolvedValue({ data: { tasks: [], taskLists: [] } });
    getCached.mockReset();
    getCached.mockResolvedValue(null);
  });

  it("remote rename updates a task with no local write", async () => {
    const renamed = task("t1", "Renamed elsewhere", "e2");
    await expect(ingestRemoteTask("ada", renamed)).resolves.toBe("upserted");
    expect(upsert).toHaveBeenCalledWith("ada", renamed, false);
    expect(reportConflicts).not.toHaveBeenCalled();
  });

  it("remote delete removes a task with no local write", async () => {
    await expect(ingestRemoteTaskDestroyed("ada", "t1")).resolves.toBe("removed");
    expect(remove).toHaveBeenCalledWith("ada", "t1");
  });

  it("a pending local edit is not overwritten and raises a conflict when the server moved", async () => {
    outboxRows.mockResolvedValue([
      outbox("update", { taskId: "t1", patch: { title: "Mine" } }, "e1"),
    ]);
    listPending.mockResolvedValue(["t1"]);
    await expect(ingestRemoteTask("ada", task("t1", "Theirs", "e2"))).resolves.toBe(
      "skipped-pending",
    );
    expect(upsert).not.toHaveBeenCalled();
    expect(reportConflicts).toHaveBeenCalledWith(["t1"]);
  });

  it("a pending local edit is not a conflict while the server still has its base version", async () => {
    outboxRows.mockResolvedValue([
      outbox("update", { taskId: "t1", patch: { title: "Mine" } }, "e1"),
    ]);
    listPending.mockResolvedValue(["t1"]);
    await expect(ingestRemoteTask("ada", task("t1", "Old", "e1"))).resolves.toBe("skipped-pending");
    expect(upsert).not.toHaveBeenCalled();
    expect(reportConflicts).not.toHaveBeenCalled();
  });

  it("a queued local delete is not brought back by a remote update", async () => {
    // The queued delete already removed the cache row; only the outbox knows.
    outboxRows.mockResolvedValue([outbox("delete", { taskId: "t1" }, "e1")]);
    await expect(ingestRemoteTask("ada", task("t1", "Still there", "e1"))).resolves.toBe(
      "skipped-pending",
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it("deleted on both sides is not a conflict", async () => {
    outboxRows.mockResolvedValue([outbox("delete", { taskId: "t1" }, "e1")]);
    await expect(ingestRemoteTaskDestroyed("ada", "t1")).resolves.toBe("skipped-pending");
    expect(remove).not.toHaveBeenCalled();
    expect(reportConflicts).not.toHaveBeenCalled();
  });

  it("a remote delete of a locally edited task keeps it and raises a conflict", async () => {
    outboxRows.mockResolvedValue([outbox("update", { taskId: "t1", patch: {} }, "e1")]);
    listPending.mockResolvedValue(["t1"]);
    await expect(ingestRemoteTaskDestroyed("ada", "t1")).resolves.toBe("skipped-pending");
    expect(remove).not.toHaveBeenCalled();
    expect(reportConflicts).toHaveBeenCalledWith(["t1"]);
  });

  it("upserts a remote list unless a list write is queued", async () => {
    await expect(ingestRemoteTaskList("ada", list("inbox", "Inbox"))).resolves.toBe("upserted");
    expect(upsertList).toHaveBeenCalledWith("ada", list("inbox", "Inbox"));

    upsertList.mockReset();
    outboxRows.mockResolvedValue([
      outbox("listUpdate", { taskListId: "inbox", patch: { name: "Mine" } }),
    ]);
    await expect(ingestRemoteTaskList("ada", list("inbox", "Theirs"))).resolves.toBe(
      "skipped-pending",
    );
    expect(upsertList).not.toHaveBeenCalled();
  });

  it("a destroyed list removes its tasks except pending ones", async () => {
    outboxRows.mockResolvedValue([outbox("update", { taskId: "t-pending", patch: {} }, "e1")]);
    listPending.mockResolvedValue(["t-pending"]);
    listTasksForList.mockResolvedValue([
      task("t-gone", "Gone", "e1", "work"),
      task("t-pending", "Edited here", "e1", "work"),
    ]);
    await expect(ingestRemoteTaskListDestroyed("ada", "work")).resolves.toBe("removed");
    expect(remove).toHaveBeenCalledWith("ada", "t-gone");
    expect(remove).not.toHaveBeenCalledWith("ada", "t-pending");
    expect(reportConflicts).toHaveBeenCalledWith(["t-pending"]);
    expect(removeList).toHaveBeenCalledWith("ada", "work");
  });

  it("a changes round upserts the changed tasks and drops the destroyed ones (#3170)", async () => {
    const renamed = task("t1", "New title", "e2");
    await ingestRemoteTaskChanges("ada", [renamed], ["t-gone"], await pendingNone());
    expect(upsert).toHaveBeenCalledWith("ada", renamed, false);
    expect(remove).toHaveBeenCalledWith("ada", "t-gone");
    expect(reportConflicts).not.toHaveBeenCalled();
  });

  it("a changes round keeps pending writes and reports every clash once", async () => {
    outboxRows.mockResolvedValue([
      { ...outbox("update", { taskId: "t1", patch: { title: "Mine" } }), ifInState: "e1" },
      { ...outbox("update", { taskId: "t2", patch: { title: "Mine too" } }), ifInState: "e1" },
    ]);
    const pending = await readTasksPendingWrites("ada");
    await ingestRemoteTaskChanges("ada", [task("t1", "Theirs", "e2")], ["t2"], pending);
    expect(upsert).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(reportConflicts).toHaveBeenCalledTimes(1);
    expect(reportConflicts).toHaveBeenCalledWith(["t1", "t2"]);
  });

  it("a changes round keeps a task outside the lean window only when it is cached already", async () => {
    getCached.mockImplementation(async (_user: string, id: string) =>
      id === "t-cached" ? task("t-cached", "Old", "e1") : null,
    );
    const rejectAll = () => false;
    await ingestRemoteTaskChanges(
      "ada",
      [task("t-cached", "Fresh", "e2"), task("t-new", "Not kept", "e1")],
      [],
      await pendingNone(),
      rejectAll,
    );
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith("ada", task("t-cached", "Fresh", "e2"), false);
  });

  it("snapshot reconcile drops cached lists and tasks the server no longer has", async () => {
    listPending.mockResolvedValue(["t-pending"]);
    readCache.mockResolvedValue({
      data: {
        taskLists: [list("inbox", "Inbox"), list("gone", "Gone")],
        tasks: [
          task("t1", "Kept", "e1"),
          task("t-stale", "Stale", "e1", "gone"),
          task("t-pending", "Pending", "e1", "gone"),
        ],
      },
    });
    const kept = task("t1", "Kept", "e1");
    await reconcileTasksSnapshot("ada", [list("inbox", "Inbox")], [kept]);
    expect(upsertList).toHaveBeenCalledWith("ada", list("inbox", "Inbox"));
    expect(upsert).toHaveBeenCalledWith("ada", kept, false);
    expect(remove).toHaveBeenCalledWith("ada", "t-stale");
    expect(remove).not.toHaveBeenCalledWith("ada", "t-pending");
    expect(removeList).toHaveBeenCalledWith("ada", "gone");
  });
});
