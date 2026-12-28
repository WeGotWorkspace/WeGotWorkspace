import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createTasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import { TasksRequestError } from "@/lib/api/wgw/tasks";
import type { TaskWrite } from "@/lib/api/wgw/tasks-jmap";
import { TASKS_DOMAIN } from "@/lib/offline/tasks/tasks-schema";
import {
  enqueueCoalescedTaskUpdate,
  enqueueOutboxMutation,
  listOutboxMutations,
  readTasksBootstrapFromCache,
  upsertTaskInCache,
  writeTasksBootstrapToCache,
} from "@/lib/offline/tasks/tasks-offline-store";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { tasksItemsTable, tasksListsTable } from "@/lib/offline/tasks/tasks-schema";
import { flushTasksOutbox } from "@/lib/offline/tasks/tasks-outbox-flush";
import {
  subscribeTaskWriteRefused,
  type TaskWriteRefused,
} from "@/lib/offline/tasks/tasks-refused-write";
import { listParkedWrites } from "@/lib/offline/core/parked-writes";

const username = "alice";
const bootstrap = createTasksAppBootstrap({
  session: {
    ...createTasksAppBootstrap().session,
    user: { ...createTasksAppBootstrap().session.user, username },
  },
});
const task = bootstrap.data.tasks[0]!;

const { createTask, deleteTask, deleteTaskList, getTask, patchTask, moveTask, batches } =
  vi.hoisted(() => ({
    createTask: vi.fn(),
    deleteTask: vi.fn(),
    deleteTaskList: vi.fn(),
    getTask: vi.fn(),
    patchTask: vi.fn(),
    moveTask: vi.fn(),
    /** Each batched `Task/set` the flush sent, as its writes. */
    batches: [] as TaskWrite[][],
  }));

const marker = vi.hoisted(() => ({ loggedOut: false }));
vi.mock("@/lib/api/wgw/logged-out-marker", () => ({ readLoggedOutMarker: () => marker.loggedOut }));

vi.mock("@/lib/api/wgw/tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/tasks")>();
  return {
    ...actual,
    createTask,
    patchTask,
    getTask,
    deleteTask,
    moveTask,
    deleteTaskList,
    TasksRequestError: actual.TasksRequestError,
  };
});

// A batch answers each write as the single call would: the tests keep driving
// the per-write mocks, and `batches` records what went out together.
vi.mock("@/lib/api/wgw/tasks-jmap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/tasks-jmap")>();
  return {
    ...actual,
    sendTaskWrites: vi.fn(async (writes: TaskWrite[]) => {
      batches.push(writes);
      return Promise.all(
        writes.map(async (write) => {
          try {
            const answer =
              write.kind === "create"
                ? await createTask(write.body)
                : write.kind === "update"
                  ? await patchTask(write.taskId, write.patch, { ifMatch: write.ifMatch })
                  : write.kind === "move"
                    ? await moveTask(write.taskId, write.taskListId, { ifMatch: write.ifMatch })
                    : (await deleteTask(write.taskId, { ifMatch: write.ifMatch }), null);
            return { ok: true, task: answer ?? null };
          } catch (error) {
            return { ok: false, error };
          }
        }),
      );
    }),
  };
});

describe("flushTasksOutbox", () => {
  beforeEach(async () => {
    createTask.mockReset();
    patchTask.mockReset();
    getTask.mockReset();
    deleteTask.mockReset();
    moveTask.mockReset();
    deleteTaskList.mockReset();
    batches.length = 0;
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await tasksItemsTable(db).clear();
    await tasksListsTable(db).clear();
    await db.meta.clear();
    await writeTasksBootstrapToCache(username, bootstrap);
  });

  async function queueRename(id: string, title: string) {
    await upsertTaskInCache(username, { ...task, title }, true);
    await enqueueOutboxMutation(username, {
      id,
      domain: TASKS_DOMAIN,
      op: "update",
      payload: JSON.stringify({ taskId: task.id, patch: { title } }),
    });
  }

  async function cachedTask() {
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    const row = await tasksItemsTable(db).get(task.id);
    return row ? (JSON.parse(row.data) as typeof task) : undefined;
  }

  function watchRefusals(): TaskWriteRefused[] {
    const seen: TaskWriteRefused[] = [];
    const stop = subscribeTaskWriteRefused((event) => seen.push(event));
    onTestFinished(stop);
    return seen;
  }

  /** What waits in the rescue dialog: [task id, kind, reason, list, title]. */
  async function parked() {
    return (await listParkedWrites<typeof task>(username, TASKS_DOMAIN)).map((write) => [
      write.entityId,
      write.kind,
      write.reason,
      write.containerId,
      write.item.title,
    ]);
  }

  it("parks a write refused as read-only and shows the server copy again (#1825)", async () => {
    const refusals = watchRefusals();
    await queueRename("queued-rename", "Mine");
    patchTask.mockRejectedValue(new TasksRequestError("PATCH /tasks/items failed (403)", 403));
    getTask.mockResolvedValue(task);

    const result = await flushTasksOutbox(username);

    expect(result.etagMismatches).toEqual([]);
    expect(await listOutboxMutations(username)).toEqual([]);
    expect((await cachedTask())?.title).toBe(task.title);
    expect(refusals).toEqual([
      { username, taskId: task.id, title: task.title, reason: "readOnly", parked: true },
    ]);
    expect(await parked()).toEqual([[task.id, "edit", "readOnly", task.taskListId, "Mine"]]);
  });

  it("parks a write to a task that is gone, and drops its later writes (#1825)", async () => {
    const refusals = watchRefusals();
    await queueRename("queued-rename", "Mine");
    await enqueueOutboxMutation(username, {
      id: "queued-delete",
      domain: TASKS_DOMAIN,
      op: "delete",
      payload: JSON.stringify({ taskId: task.id }),
    });
    patchTask.mockRejectedValue(new TasksRequestError("PATCH /tasks/items failed (404)", 404));
    getTask.mockRejectedValue(new TasksRequestError("GET /tasks/items failed (404)", 404));

    await flushTasksOutbox(username);

    expect(await listOutboxMutations(username)).toEqual([]);
    expect(await cachedTask()).toBeUndefined();
    expect(deleteTask).not.toHaveBeenCalled();
    expect(refusals).toEqual([
      { username, taskId: task.id, title: "Mine", reason: "gone", parked: true },
    ]);
    expect(await parked()).toEqual([[task.id, "edit", "gone", task.taskListId, "Mine"]]);
  });

  it("drops a queued delete of a task that is gone without a notice", async () => {
    const refusals = watchRefusals();
    await enqueueOutboxMutation(username, {
      id: "queued-delete",
      domain: TASKS_DOMAIN,
      op: "delete",
      payload: JSON.stringify({ taskId: task.id }),
    });
    deleteTask.mockRejectedValue(new TasksRequestError("DELETE /tasks/items failed (404)", 404));
    getTask.mockRejectedValue(new TasksRequestError("GET /tasks/items failed (404)", 404));

    await flushTasksOutbox(username);

    expect(await listOutboxMutations(username)).toEqual([]);
    expect(await cachedTask()).toBeUndefined();
    expect(refusals).toEqual([]);
    expect(await parked()).toEqual([]);
  });

  it("keeps a refused write queued while the server copy cannot be read", async () => {
    const refusals = watchRefusals();
    await queueRename("queued-rename", "Mine");
    patchTask.mockRejectedValue(new TasksRequestError("PATCH /tasks/items failed (403)", 403));
    getTask.mockRejectedValue(new TypeError("Failed to fetch"));

    await flushTasksOutbox(username);

    const outbox = await listOutboxMutations(username);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.lastStatus).toBe(403);
    expect((await cachedTask())?.title).toBe("Mine");
    expect(refusals).toEqual([]);
  });

  it("leaves an offline-created task and its edit queued when the edit gets a 404", async () => {
    const refusals = watchRefusals();
    const tempId = `local-${"ab12".repeat(8)}`;
    await upsertTaskInCache(username, { ...task, id: tempId, title: "New" }, true);
    await enqueueOutboxMutation(username, {
      id: "queued-create",
      domain: TASKS_DOMAIN,
      op: "create",
      payload: JSON.stringify({
        tempTaskId: tempId,
        body: { title: "New", taskListId: task.taskListId },
      }),
    });
    await enqueueOutboxMutation(username, {
      id: "queued-edit",
      domain: TASKS_DOMAIN,
      op: "update",
      payload: JSON.stringify({ taskId: tempId, patch: { title: "Newer" } }),
    });
    createTask.mockRejectedValue(new TasksRequestError("POST /tasks/items failed (500)", 500));
    patchTask.mockRejectedValue(new TasksRequestError("PATCH /tasks/items failed (404)", 404));
    getTask.mockRejectedValue(new TasksRequestError("GET /tasks/items failed (404)", 404));

    await flushTasksOutbox(username);

    const ids = (await listOutboxMutations(username)).map((row) => row.id).sort();
    expect(ids).toEqual(["queued-create", "queued-edit"]);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    expect(await tasksItemsTable(db).get(tempId)).toBeDefined();
    expect(refusals).toEqual([]);
  });

  it.each([
    [403, "readOnly"],
    [404, "gone"],
  ] as const)(
    "parks a task added offline, with its edit, when the create gets a %i",
    async (status, reason) => {
      const refusals = watchRefusals();
      const tempId = `local-${"cd34".repeat(8)}`;
      await upsertTaskInCache(username, { ...task, id: tempId, title: "New" }, true);
      await enqueueOutboxMutation(username, {
        id: "queued-create",
        domain: TASKS_DOMAIN,
        op: "create",
        payload: JSON.stringify({
          tempTaskId: tempId,
          body: { title: "New", taskListId: task.taskListId },
        }),
      });
      await enqueueOutboxMutation(username, {
        id: "queued-edit",
        domain: TASKS_DOMAIN,
        op: "update",
        payload: JSON.stringify({ taskId: tempId, patch: { title: "Newer" } }),
      });
      createTask.mockRejectedValue(
        new TasksRequestError(`POST /tasks/items failed (${status})`, status),
      );

      await flushTasksOutbox(username);

      expect(await listOutboxMutations(username)).toEqual([]);
      const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
      expect(await tasksItemsTable(db).get(tempId)).toBeUndefined();
      expect(getTask).not.toHaveBeenCalled();
      expect(patchTask).not.toHaveBeenCalled();
      expect(refusals).toEqual([{ username, taskId: tempId, title: "New", reason, parked: true }]);
      expect(await parked()).toEqual([[tempId, "create", reason, task.taskListId, "New"]]);
    },
  );

  it("drops a write to a server task whose id starts with local- (#1825)", async () => {
    const refusals = watchRefusals();
    const serverId = "local-1a2b3c4d";
    await upsertTaskInCache(username, { ...task, id: serverId, title: "Local" }, false);
    await enqueueOutboxMutation(username, {
      id: "queued-edit",
      domain: TASKS_DOMAIN,
      op: "update",
      payload: JSON.stringify({ taskId: serverId, patch: { title: "Local 2" } }),
    });
    patchTask.mockRejectedValue(new TasksRequestError("PATCH /tasks/items failed (404)", 404));
    getTask.mockRejectedValue(new TasksRequestError("GET /tasks/items failed (404)", 404));

    await flushTasksOutbox(username);

    expect(await listOutboxMutations(username)).toEqual([]);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    expect(await tasksItemsTable(db).get(serverId)).toBeUndefined();
    expect(refusals).toEqual([
      { username, taskId: serverId, title: "Local", reason: "gone", parked: true },
    ]);
  });

  it("sends a patch merged in while the first one was on its way (#1711)", async () => {
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "First" }, "etag-1");
    let answerFirst!: (value: unknown) => void;
    patchTask.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    patchTask.mockResolvedValueOnce({ ...task, title: "Second", etag: "etag-3" });

    const flushing = flushTasksOutbox(username);
    await vi.waitFor(() => expect(patchTask).toHaveBeenCalledOnce());
    await upsertTaskInCache(username, { ...task, title: "Second" }, true);
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "Second" }, "etag-1");
    answerFirst({ ...task, title: "First", etag: "etag-2" });
    await flushing;

    expect(patchTask).toHaveBeenCalledTimes(2);
    // Rebased on the first answer, so the second send is no stale-etag conflict.
    expect(patchTask.mock.calls[1]).toEqual([task.id, { title: "Second" }, { ifMatch: "etag-2" }]);
    expect(await listOutboxMutations(username)).toEqual([]);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    const cached = await tasksItemsTable(db).get(task.id);
    expect(JSON.parse(cached?.data ?? "{}")).toMatchObject({ title: "Second" });
  });

  it("keeps an edit merged in while an assignee-only patch is refused, and keeps the row when the server copy cannot be read", async () => {
    const refused = () => new TasksRequestError("PATCH failed (422)", 422, "invalid_participant");
    const participants = { "u:bob": { "@type": "Participant" as const, roles: ["attendee"] } };
    await enqueueCoalescedTaskUpdate(username, task.id, { participants }, "etag-1");
    let refuse!: (error: unknown) => void;
    patchTask.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    patchTask.mockRejectedValueOnce(refused());
    patchTask.mockResolvedValueOnce({ ...task, title: "Later", etag: "etag-3" });
    getTask.mockResolvedValue({ ...task, etag: "etag-2" });

    const flushing = flushTasksOutbox(username);
    await vi.waitFor(() => expect(patchTask).toHaveBeenCalledOnce());
    await upsertTaskInCache(username, { ...task, title: "Later" }, true);
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "Later" }, "etag-1");
    refuse(refused());
    await flushing;

    expect(patchTask).toHaveBeenCalledTimes(3);
    expect(patchTask.mock.calls[2]![1]).toEqual({ title: "Later" });
    expect(await listOutboxMutations(username)).toEqual([]);
    expect(await cachedTask()).toMatchObject({ title: "Later" });
    expect((await cachedTask())?.participants).toBeUndefined();

    patchTask.mockReset();
    getTask.mockReset();
    await enqueueCoalescedTaskUpdate(username, task.id, { participants }, "etag-3");
    patchTask.mockRejectedValueOnce(refused());
    getTask.mockRejectedValueOnce(new Error("offline"));

    await flushTasksOutbox(username);

    expect(await listOutboxMutations(username)).toHaveLength(1);
  });

  it("sends the rest of a patch whose assignees the server refused, and drops a refused assignee-only patch", async () => {
    const refused = () => new TasksRequestError("PATCH failed (422)", 422, "invalid_participant");
    const participants = { "u:bob": { "@type": "Participant" as const, roles: ["attendee"] } };
    await enqueueCoalescedTaskUpdate(
      username,
      task.id,
      { title: "Renamed", participants },
      "etag-1",
    );
    patchTask.mockRejectedValueOnce(refused());
    patchTask.mockResolvedValueOnce({ ...task, title: "Renamed", etag: "etag-2" });

    await flushTasksOutbox(username);

    expect(patchTask).toHaveBeenCalledTimes(2);
    expect(patchTask.mock.calls[1]).toEqual([task.id, { title: "Renamed" }, { ifMatch: "etag-1" }]);
    expect(await listOutboxMutations(username)).toEqual([]);

    await enqueueCoalescedTaskUpdate(username, task.id, { participants }, "etag-2");
    patchTask.mockReset();
    patchTask.mockRejectedValueOnce(refused());
    getTask.mockResolvedValueOnce({ ...task, etag: "etag-3" });

    await flushTasksOutbox(username);

    expect(patchTask).toHaveBeenCalledOnce();
    expect(await listOutboxMutations(username)).toEqual([]);
    expect((await cachedTask())?.participants).toBeUndefined();
  });

  it.each([["update"], ["move"]])(
    "moves the server copy when a refused assignee is queued with a move, %s first",
    async (first) => {
      const refused = () => new TasksRequestError("PATCH failed (422)", 422, "invalid_participant");
      const participants = { "u:bob": { "@type": "Participant" as const, roles: ["attendee"] } };
      await upsertTaskInCache(username, { ...task, participants, etag: "e0" }, true);
      const enqueueMove = () =>
        enqueueOutboxMutation(username, {
          id: "queued-move",
          domain: TASKS_DOMAIN,
          op: "move",
          payload: JSON.stringify({ taskId: task.id, taskListId: "work" }),
          ifInState: "e0",
        });
      if (first === "move") await enqueueMove();
      await enqueueCoalescedTaskUpdate(username, task.id, { participants }, "e0");
      if (first === "update") await enqueueMove();
      patchTask.mockRejectedValue(refused());
      getTask.mockResolvedValue({ ...task, etag: "e0" });
      moveTask.mockResolvedValue({ ...task, taskListId: "work", etag: "e1" });

      await flushTasksOutbox(username);

      // A move patches `taskListIds` only, so it never carries the refused assignee.
      expect(moveTask).toHaveBeenCalledWith(task.id, "work", expect.anything());
      expect(await listOutboxMutations(username)).toEqual([]);
      expect((await cachedTask())?.participants).toBeUndefined();
    },
  );

  it("sends an edit to a task created offline to the id the create got (#1816)", async () => {
    const tempId = "local-abc";
    await upsertTaskInCache(
      username,
      { ...task, id: tempId, title: "Renamed", etag: `local-etag-${tempId}` },
      true,
    );
    await enqueueOutboxMutation(username, {
      id: "queued-create",
      domain: TASKS_DOMAIN,
      op: "create",
      payload: JSON.stringify({
        creationId: tempId,
        tempTaskId: tempId,
        body: { title: "First", taskListIds: { [task.taskListId]: true } },
      }),
    });
    await enqueueCoalescedTaskUpdate(
      username,
      tempId,
      { title: "Renamed" },
      `local-etag-${tempId}`,
    );
    createTask.mockResolvedValue({ ...task, id: "server-1", title: "First", etag: "e1" });
    patchTask.mockResolvedValue({ ...task, id: "server-1", title: "Renamed", etag: "e2" });

    const result = await flushTasksOutbox(username);

    expect(patchTask).toHaveBeenCalledWith("server-1", { title: "Renamed" }, { ifMatch: "e1" });
    expect(result.etagMismatches).toEqual([]);
    expect(await listOutboxMutations(username)).toEqual([]);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    expect(await tasksItemsTable(db).get(tempId)).toBeUndefined();
    const cached = await tasksItemsTable(db).get("server-1");
    expect(cached?.pendingSync).toBe(false);
    expect(JSON.parse(cached?.data ?? "{}")).toMatchObject({ title: "Renamed", etag: "e2" });
  });

  it("sends a rename queued after a move from the version the move produced (#1814)", async () => {
    await upsertTaskInCache(
      username,
      { ...task, taskListId: "work", title: "Renamed", etag: "e0" },
      true,
    );
    await enqueueOutboxMutation(username, {
      id: "queued-move",
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId: task.id, taskListId: "work" }),
      ifInState: "e0",
    });
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "Renamed" }, "e0");
    moveTask.mockResolvedValue({ ...task, taskListId: "work", etag: "e1" });
    patchTask.mockResolvedValue({ ...task, taskListId: "work", title: "Renamed", etag: "e2" });

    const result = await flushTasksOutbox(username);

    expect(moveTask).toHaveBeenCalledWith(task.id, "work", { ifMatch: "e0" });
    expect(patchTask).toHaveBeenCalledWith(task.id, { title: "Renamed" }, { ifMatch: "e1" });
    expect(result.etagMismatches).toEqual([]);
    expect(await listOutboxMutations(username)).toEqual([]);
  });

  it("sends a move again when undo pointed it back while it was on its way", async () => {
    await upsertTaskInCache(username, { ...task, taskListId: "work", etag: "e0" }, true);
    await enqueueOutboxMutation(username, {
      id: "queued-move",
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId: task.id, taskListId: "work" }),
      ifInState: "e0",
    });
    let answerFirst!: (value: unknown) => void;
    moveTask.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    moveTask.mockResolvedValueOnce({ ...task, etag: "e2" });

    const flushing = flushTasksOutbox(username);
    await vi.waitFor(() => expect(moveTask).toHaveBeenCalledOnce());
    // Undo offline rewrites the queued row in place (see queueOfflineMove).
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    const row = await db.outbox.get("queued-move");
    await db.outbox.put({
      ...row!,
      payload: JSON.stringify({ taskId: task.id, taskListId: task.taskListId }),
    });
    await upsertTaskInCache(username, { ...task, etag: "e0" }, true);
    answerFirst({ ...task, taskListId: "work", etag: "e1" });
    await flushing;

    expect(moveTask).toHaveBeenCalledTimes(2);
    expect(moveTask.mock.calls[1]).toEqual([task.id, task.taskListId, { ifMatch: "e1" }]);
    expect(await listOutboxMutations(username)).toEqual([]);
  });

  it("keeps the local copy while a later write for the task is still owed", async () => {
    await upsertTaskInCache(
      username,
      { ...task, taskListId: "work", title: "Renamed", etag: "e0" },
      true,
    );
    await enqueueOutboxMutation(username, {
      id: "queued-move",
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId: task.id, taskListId: "work" }),
      ifInState: "e0",
    });
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "Renamed" }, "e0");
    moveTask.mockResolvedValue({ ...task, taskListId: "work", title: "Moved only", etag: "e1" });
    patchTask.mockRejectedValue(new TypeError("Failed to fetch"));

    await flushTasksOutbox(username);

    const outbox = await listOutboxMutations(username);
    expect(outbox.map((row) => [row.op, row.ifInState])).toEqual([["update", "e1"]]);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    const cached = await tasksItemsTable(db).get(task.id);
    expect(cached?.pendingSync).toBe(true);
    expect(JSON.parse(cached?.data ?? "{}")).toMatchObject({ title: "Renamed", etag: "e1" });
  });

  it("keeps server-only fields on the local copy while a later write is owed", async () => {
    const tempId = "local-fields";
    await upsertTaskInCache(username, { ...task, id: tempId, title: "Renamed" }, true);
    await enqueueOutboxMutation(username, {
      id: "queued-create",
      domain: TASKS_DOMAIN,
      op: "create",
      payload: JSON.stringify({
        creationId: tempId,
        tempTaskId: tempId,
        body: { title: "First", taskListIds: { [task.taskListId]: true } },
      }),
    });
    await enqueueCoalescedTaskUpdate(username, tempId, { title: "Renamed" }, undefined);
    createTask.mockResolvedValue({
      ...task,
      id: "srv-1",
      etag: "e1",
      showWithoutTime: true,
      timeZone: "Europe/Berlin",
    });
    patchTask.mockRejectedValue(new TypeError("Failed to fetch"));

    await flushTasksOutbox(username);

    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    const cached = await tasksItemsTable(db).get("srv-1");
    expect(JSON.parse(cached?.data ?? "{}")).toMatchObject({
      title: "Renamed",
      showWithoutTime: true,
      timeZone: "Europe/Berlin",
    });
  });

  it("holds a task's later writes when an earlier one fails", async () => {
    const tempId = "local-held";
    await upsertTaskInCache(username, { ...task, id: tempId, title: "Renamed" }, true);
    await enqueueOutboxMutation(username, {
      id: "queued-create",
      domain: TASKS_DOMAIN,
      op: "create",
      payload: JSON.stringify({
        creationId: tempId,
        tempTaskId: tempId,
        body: { title: "First", taskListIds: { [task.taskListId]: true } },
      }),
    });
    await enqueueCoalescedTaskUpdate(username, tempId, { title: "Renamed" }, undefined);
    createTask.mockRejectedValue(new TasksRequestError("POST /tasks/items failed (500)", 500));

    await flushTasksOutbox(username);

    expect(patchTask).not.toHaveBeenCalled();
    const outbox = await listOutboxMutations(username);
    expect(outbox.map((row) => [row.op, row.retries])).toEqual([
      ["create", 1],
      ["update", 0],
    ]);
  });

  it("does not send a rename after a move the server refused as a conflict", async () => {
    await enqueueOutboxMutation(username, {
      id: "queued-move",
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId: task.id, taskListId: "work" }),
      ifInState: "e0",
    });
    await enqueueCoalescedTaskUpdate(username, task.id, { title: "Renamed" }, "e0");
    moveTask.mockRejectedValue(new TasksRequestError("Task/set update failed", 412));

    const result = await flushTasksOutbox(username);

    expect(result.etagMismatches).toEqual([task.id]);
    expect(patchTask).not.toHaveBeenCalled();
  });

  it("moves a task created offline to the id its create got, sending only the list", async () => {
    const tempId = "local-move";
    // The optimistic row of an older app version had no due flags.
    await upsertTaskInCache(
      username,
      { ...task, id: tempId, taskListId: "work", due: "2026-11-08T09:00:00" },
      true,
    );
    await enqueueOutboxMutation(username, {
      id: "queued-create",
      domain: TASKS_DOMAIN,
      op: "create",
      payload: JSON.stringify({
        creationId: tempId,
        tempTaskId: tempId,
        body: { title: task.title, taskListIds: { [task.taskListId]: true } },
      }),
    });
    await enqueueOutboxMutation(username, {
      id: "queued-move",
      domain: TASKS_DOMAIN,
      op: "move",
      payload: JSON.stringify({ taskId: tempId, taskListId: "work" }),
      ifInState: `local-etag-${tempId}`,
    });
    const created = {
      ...task,
      id: "server-2",
      due: "2026-11-08T09:00:00",
      showWithoutTime: false,
      timeZone: "Europe/Amsterdam",
      etag: "e1",
    };
    createTask.mockResolvedValue(created);
    moveTask.mockResolvedValue({ ...created, taskListId: "work", etag: "e2" });

    await flushTasksOutbox(username);

    // A move is a patch of `taskListIds`: the server keeps its own due fields.
    expect(moveTask).toHaveBeenCalledWith("server-2", "work", { ifMatch: "e1" });
    expect(await listOutboxMutations(username)).toEqual([]);
  });

  it("drops only the deleted list's tasks from the cache on a queued list delete (#1812)", async () => {
    await enqueueOutboxMutation(username, {
      id: "queued-list-delete",
      domain: TASKS_DOMAIN,
      op: "listDelete",
      payload: JSON.stringify({ taskListId: "work", onDestroyRemoveContents: true }),
    });
    deleteTaskList.mockResolvedValue(undefined);

    await flushTasksOutbox(username);

    expect(deleteTaskList).toHaveBeenCalledWith("work", { onDestroyRemoveContents: true });
    const cached = await readTasksBootstrapFromCache(username);
    const kept = bootstrap.data.tasks.filter((entry) => entry.taskListId !== "work");
    expect(kept.length).toBeGreaterThan(0);
    expect(cached?.data.tasks.map((entry) => entry.id).sort()).toEqual(
      kept.map((entry) => entry.id).sort(),
    );
    expect(cached?.data.taskLists.map((list) => list.id)).not.toContain("work");
    expect(await listOutboxMutations(username)).toEqual([]);
  });

  describe("one Task/set for many queued writes (#3170)", () => {
    const ids = Array.from({ length: 10 }, (_, index) => `srv-${index}`);

    async function queueEdits() {
      for (const id of ids) {
        await upsertTaskInCache(username, { ...task, id, etag: `e-${id}` }, false);
        await enqueueCoalescedTaskUpdate(username, id, { title: `Edited ${id}` }, `e-${id}`);
      }
    }

    it("sends ten offline edits of ten tasks as one batch", async () => {
      await queueEdits();
      patchTask.mockImplementation(async (id: string) => ({ ...task, id, etag: `n-${id}` }));

      const result = await flushTasksOutbox(username);

      expect(batches).toHaveLength(1);
      expect(batches[0]!.map((write) => write.kind === "update" && write.taskId)).toEqual(ids);
      expect(batches[0]![0]).toMatchObject({
        ifMatch: "e-srv-0",
        patch: { title: "Edited srv-0" },
      });
      expect(patchTask).toHaveBeenCalledTimes(ids.length);
      expect(result.etagMismatches).toEqual([]);
      expect(await listOutboxMutations(username)).toEqual([]);
      const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
      expect(JSON.parse((await tasksItemsTable(db).get("srv-3"))!.data)).toMatchObject({
        etag: "n-srv-3",
      });
    });

    it("refuses only the task whose etag is stale; the others land", async () => {
      await queueEdits();
      patchTask.mockImplementation(async (id: string) => {
        if (id === "srv-4") throw new TasksRequestError("Task/set update failed", 412);
        return { ...task, id, etag: `n-${id}` };
      });

      const result = await flushTasksOutbox(username);

      expect(batches).toHaveLength(1);
      expect(result.etagMismatches).toEqual(["srv-4"]);
      const outbox = await listOutboxMutations(username);
      expect(outbox.map((row) => JSON.parse(row.payload).taskId)).toEqual(["srv-4"]);
    });

    it("keeps a task's second write for after the batch, from the etag the first produced", async () => {
      await queueEdits();
      await enqueueOutboxMutation(username, {
        id: "second-move",
        domain: TASKS_DOMAIN,
        op: "move",
        payload: JSON.stringify({ taskId: "srv-0", taskListId: "work" }),
        ifInState: "e-srv-0",
      });
      patchTask.mockImplementation(async (id: string) => ({ ...task, id, etag: `n-${id}` }));
      moveTask.mockResolvedValue({ ...task, id: "srv-0", taskListId: "work", etag: "m-srv-0" });

      await flushTasksOutbox(username);

      expect(batches).toHaveLength(1);
      expect(batches[0]!.some((write) => write.kind === "move")).toBe(false);
      expect(moveTask).toHaveBeenCalledWith("srv-0", "work", { ifMatch: "n-srv-0" });
      expect(await listOutboxMutations(username)).toEqual([]);
    });

    it("does not batch writes queued after a list write", async () => {
      await upsertTaskInCache(username, { ...task, id: "srv-a", etag: "e-a" }, false);
      await upsertTaskInCache(username, { ...task, id: "srv-b", etag: "e-b" }, false);
      await enqueueOutboxMutation(username, {
        id: "queued-list-delete",
        domain: TASKS_DOMAIN,
        op: "listDelete",
        payload: JSON.stringify({ taskListId: "work", onDestroyRemoveContents: false }),
      });
      await enqueueCoalescedTaskUpdate(username, "srv-a", { title: "A" }, "e-a");
      await enqueueCoalescedTaskUpdate(username, "srv-b", { title: "B" }, "e-b");
      deleteTaskList.mockResolvedValue(undefined);
      patchTask.mockImplementation(async (id: string) => ({ ...task, id, etag: `n-${id}` }));

      await flushTasksOutbox(username);

      expect(batches).toEqual([]);
      expect(patchTask).toHaveBeenCalledTimes(2);
      expect(await listOutboxMutations(username)).toEqual([]);
    });

    it("sends nothing while signed out", async () => {
      await queueEdits();
      marker.loggedOut = true;
      onTestFinished(() => {
        marker.loggedOut = false;
      });

      await flushTasksOutbox(username);

      expect(batches).toEqual([]);
      expect(patchTask).not.toHaveBeenCalled();
      expect(await listOutboxMutations(username)).toHaveLength(ids.length);
    });

    it("leaves every write queued with its error when the batch never reaches the server", async () => {
      await queueEdits();
      const { sendTaskWrites } = await import("@/lib/api/wgw/tasks-jmap");
      vi.mocked(sendTaskWrites).mockRejectedValueOnce(new TypeError("Failed to fetch"));

      await flushTasksOutbox(username);

      expect(patchTask).not.toHaveBeenCalled();
      const outbox = await listOutboxMutations(username);
      expect(outbox).toHaveLength(ids.length);
      expect(outbox.every((row) => row.retries === 1)).toBe(true);
    });
  });
});
