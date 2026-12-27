import type { TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import type {
  Task,
  TaskCreate,
  TaskListCreate,
  TaskListPatch,
  TaskPatch,
} from "@/lib/models/tasks-types";
import {
  createTask,
  createTaskList,
  deleteTask,
  deleteTaskList,
  getTask,
  moveTask,
  patchTask,
  patchTaskList,
  TasksRequestError,
} from "@/lib/api/wgw/tasks";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { sendTaskWrites, type TaskWrite, type TaskWriteOutcome } from "@/lib/api/wgw/tasks-jmap";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";
import {
  runOutboxFlush,
  type OutboxFlushContext,
  type OutboxSendOutcome,
} from "@/lib/offline/core/outbox-flush";
import {
  getOutboxMutation,
  listOutboxMutationsForDomain,
  rebaseQueuedEntityRows,
  settleSentOutboxMutation,
} from "@/lib/offline/core/outbox-store";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import { isInvalidParticipant } from "@/lib/offline/tasks/tasks-parked-writes";
import { TASKS_DOMAIN, tasksItemsTable } from "@/lib/offline/tasks/tasks-schema";
import {
  isRefusedTaskWrite,
  settleRefusedTaskWrite,
} from "@/lib/offline/tasks/tasks-refused-write";
import {
  getTaskFromCache,
  markOutboxError,
  readTasksBootstrapFromCache,
  removeTaskFromCache,
  removeTaskListFromCache,
  tasksOutboxTaskId,
  upsertTaskInCache,
  upsertTaskListInCache,
  writeTasksBootstrapToCache,
} from "@/lib/offline/tasks/tasks-offline-store";
import { taskEtag } from "@/lib/offline/tasks/tasks-patch-merge";

export type OutboxFlushResult = {
  etagMismatches: string[];
  bootstrap: TasksAppBootstrap | null;
};

function isEtagMismatch(error: unknown): boolean {
  return error instanceof TasksRequestError && error.status === 412;
}

/** A queued row for the task, pointed at the server's id and version of it. */
function rowFollowingTask(row: OfflineOutboxRow, task: Task): OfflineOutboxRow {
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  const next = typeof payload.taskId === "string" ? { ...payload, taskId: task.id } : payload;
  return { ...row, payload: JSON.stringify(next), ifInState: taskEtag(task) };
}

/**
 * A write for `localId` landed as `task`. The task's other queued writes now
 * start from that answer (its id and etag), so they are not sent to a
 * temporary id or refused as a conflict with this write. The cache takes the
 * answer only when nothing else is owed; otherwise it keeps the local copy
 * on top of the answer, under the server id and etag, until the last write
 * lands. The answer underneath keeps fields the local copy never had (a
 * queued move patches `taskListIds` only).
 */
async function followLandedTaskWrite(
  username: string,
  sentRowId: string,
  localId: string,
  task: Task,
  stillQueued = false,
  refused = false,
): Promise<void> {
  const rebased = await rebaseQueuedEntityRows(username, {
    domain: TASKS_DOMAIN,
    entityId: localId,
    sentRowId,
    entityIdFromRow: tasksOutboxTaskId,
    rebase: (row) => rowFollowingTask(row, task),
  });
  if (stillQueued) return;
  const local = rebased > 0 ? await getTaskFromCache(username, localId) : null;
  if (localId !== task.id) await removeTaskFromCache(username, localId);
  if (local) {
    const merged = { ...task, ...local, id: task.id, uid: task.uid, etag: taskEtag(task) } as Task;
    // A refused assignee must not come back from the local copy: a queued move would send it.
    if (refused) {
      if (task.participants === undefined) delete merged.participants;
      else merged.participants = task.participants;
    }
    await upsertTaskInCache(username, merged, true);
  } else {
    await upsertTaskInCache(username, task, false);
  }
}

/** The row's `taskId`, or "" when it has none or cannot be read. */
function taskIdFromRow(row: OfflineOutboxRow): string {
  try {
    return String((JSON.parse(row.payload) as { taskId?: unknown }).taskId ?? "");
  } catch {
    return "";
  }
}

/** A row sent ahead in the batch: the row as it was sent, and what became of it. */
type PresentRow = {
  sent: OfflineOutboxRow;
  outcome: TaskWriteOutcome | { ok: false; error: unknown };
};

/** Shape of a local id (`createLocalEntityId`): a task or a list the server has not seen. */
const LOCAL_ID = /^local-(list-)?[0-9a-f]{32}$/;
const TASK_OPS = new Set(["create", "update", "move", "delete"]);
/** The server's `maxObjectsInSet`. */
const MAX_WRITES_PER_BATCH = 200;

/**
 * The write a row asks for, when it can go in a batch: it names no local id
 * (those wait for their create to land) and carries no assignees (a refused
 * assignee has its own retry per row).
 */
function batchableWrite(row: OfflineOutboxRow): TaskWrite | null {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(row.payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  const local = (id: unknown) => typeof id !== "string" || id === "" || LOCAL_ID.test(id);
  if (row.op === "create") {
    const body = payload.body as TaskCreate | undefined;
    if (!body || body.participants !== undefined) return null;
    if (Object.keys(body.taskListIds ?? {}).some((id) => local(id))) return null;
    return { kind: "create", body };
  }
  const taskId = payload.taskId;
  if (local(taskId)) return null;
  const id = taskId as string;
  if (row.op === "update") {
    const patch = payload.patch as TaskPatch | undefined;
    if (!patch || patch.participants !== undefined) return null;
    return { kind: "update", taskId: id, patch, ifMatch: row.ifInState };
  }
  if (row.op === "move") {
    if (local(payload.taskListId)) return null;
    return {
      kind: "move",
      taskId: id,
      taskListId: String(payload.taskListId),
      ifMatch: row.ifInState,
    };
  }
  if (row.op === "delete") return { kind: "delete", taskId: id, ifMatch: row.ifInState };
  return null;
}

/**
 * Sends the first queued write of each task in one `Task/set` (#3170), so ten
 * offline edits to ten tasks are one request, not ten. Only rows before the
 * first list op are taken (a list write may be what a later task write
 * needs), and only one row per task (a second write starts from the first
 * one's answer). The runner then settles each sent row with its outcome, in
 * order, exactly as if it had sent it itself; every other row goes as before.
 * A request that fails as a whole fails each sent row the same way.
 */
async function presendTaskWrites(username: string): Promise<Map<string, PresentRow>> {
  const sent = new Map<string, PresentRow>();
  const rows = await listOutboxMutationsForDomain(username, TASKS_DOMAIN);
  const seen = new Set<string>();
  const picked: { row: OfflineOutboxRow; write: TaskWrite }[] = [];
  for (const row of rows) {
    if (!TASK_OPS.has(row.op)) break;
    const entityId = tasksOutboxTaskId(row);
    if (!entityId) break;
    if (seen.has(entityId)) continue;
    seen.add(entityId);
    const write = batchableWrite(row);
    if (write) picked.push({ row, write });
    if (picked.length >= MAX_WRITES_PER_BATCH) break;
  }
  // One write costs one request either way.
  if (picked.length < 2) return sent;

  const before = picked.flatMap(({ write }) =>
    write.kind === "create" ? [] : [cachedItemAudience("tasks", write.taskId)],
  );
  let outcomes: TaskWriteOutcome[];
  try {
    outcomes = await sendTaskWrites(picked.map(({ write }) => write));
  } catch (error) {
    for (const { row } of picked) sent.set(row.id, { sent: row, outcome: { ok: false, error } });
    return sent;
  }
  picked.forEach(({ row }, index) => sent.set(row.id, { sent: row, outcome: outcomes[index] }));
  const landedLists = outcomes.flatMap((outcome) =>
    outcome.ok && outcome.task ? [outcome.task.taskListId] : [],
  );
  wakeAfterCollectionWrite([...before, cachedCollectionAudience("tasks", landedLists)]);
  return sent;
}

/** The sent row's task, or its failure thrown as the single request would have thrown it. */
function landedTask(present: PresentRow): Task {
  const { outcome } = present;
  if (!outcome.ok) throw outcome.error;
  return outcome.task!;
}

/** Sends one Tasks row; resolving plainly lets the runner remove it. */
async function sendTasksRow(
  username: string,
  cached: TasksAppBootstrap,
  payload: Record<string, unknown>,
  row: OfflineOutboxRow,
  context: OutboxFlushContext,
  presentRows: Map<string, PresentRow>,
): Promise<OutboxSendOutcome> {
  const present = presentRows.get(row.id);
  presentRows.delete(row.id);
  if (row.op === "create") {
    const body = payload.body as TaskCreate;
    const tempId = String(payload.tempTaskId ?? "");
    const task = present ? landedTask(present) : await createTask(body);
    await followLandedTaskWrite(username, row.id, tempId || task.id, task);
  } else if (row.op === "update") {
    const taskId = String(payload.taskId ?? "");
    if (present) {
      // Settled against the row as it was sent: a change made since is sent again.
      return settleLandedTaskRow(username, present.sent, taskId, landedTask(present), context);
    }
    const patch = payload.patch as TaskPatch;
    let task: Task;
    let refused = false;
    try {
      task = await patchTask(taskId, patch, { ifMatch: row.ifInState });
    } catch (error) {
      if (!isInvalidParticipant(error)) throw error;
      refused = true;
      // An assignee the server no longer accepts (read from the cached audience
      // offline): send the rest once more, and read no ids from the error.
      const { participants: _refused, ...rest } = patch;
      if (Object.keys(rest).length === 0) {
        // Nothing else to send: settle on the server copy. A failed read keeps the row queued.
        task = await getTask(taskId);
      } else {
        task = await patchTask(taskId, rest, { ifMatch: row.ifInState });
      }
    }
    // A patch merged in while this one was sent is owed on top of `task`.
    return settleLandedTaskRow(username, row, taskId, task, context, refused);
  } else if (row.op === "move") {
    const taskId = String(payload.taskId ?? "");
    const taskListId = String(payload.taskListId ?? "");
    // A move patches `taskListIds` only: the task's other fields stay as the
    // server has them, and queued edits go as their own rows.
    const task = present
      ? landedTask(present)
      : await moveTask(taskId, taskListId, { ifMatch: row.ifInState });
    // Undo may have pointed the row back while it was sent: then send it again.
    return settleLandedTaskRow(username, present?.sent ?? row, taskId, task, context);
  } else if (row.op === "delete") {
    const taskId = String(payload.taskId ?? "");
    if (present) landedTask(present);
    else await deleteTask(taskId, { ifMatch: row.ifInState });
    await removeTaskFromCache(username, taskId);
  } else if (row.op === "listCreate") {
    const body = payload.body as TaskListCreate;
    const tempId = String(payload.tempListId ?? "");
    const list = await createTaskList(body);
    if (tempId) await removeTaskListFromCache(username, tempId);
    await upsertTaskListInCache(username, list);
  } else if (row.op === "listUpdate") {
    const taskListId = String(payload.taskListId ?? "");
    const patch = payload.patch as TaskListPatch;
    const list = await patchTaskList(taskListId, patch);
    await upsertTaskListInCache(username, list);
  } else if (row.op === "listDelete") {
    const taskListId = String(payload.taskListId ?? "");
    const onDestroyRemoveContents = payload.onDestroyRemoveContents === true;
    await deleteTaskList(taskListId, { onDestroyRemoveContents });
    await removeTaskListFromCache(username, taskListId);
    if (onDestroyRemoveContents) {
      const dbTasks = cached.data.tasks.filter((task) => task.taskListId === taskListId);
      for (const task of dbTasks) {
        await removeTaskFromCache(username, task.id);
      }
    }
  }
}

/** Settles an update or move the server took, and resends a row changed meanwhile. */
async function settleLandedTaskRow(
  username: string,
  row: OfflineOutboxRow,
  taskId: string,
  task: Task,
  context: OutboxFlushContext,
  refused = false,
): Promise<OutboxSendOutcome> {
  const settlement = await settleSentOutboxMutation(username, row, {
    rebase: (current) => rowFollowingTask(current, task),
    cacheTables: (db) => [tasksItemsTable(db)],
    onRemoved: () => followLandedTaskWrite(username, row.id, taskId, task, false, refused),
    onChanged: () => followLandedTaskWrite(username, row.id, taskId, task, true, refused),
  });
  context.resend(settlement);
  return "handled";
}

export async function flushTasksOutbox(username: string): Promise<OutboxFlushResult> {
  const cached = await readTasksBootstrapFromCache(username);
  if (!cached) {
    return { etagMismatches: [], bootstrap: null };
  }

  const etagMismatches: string[] = [];
  // Signed out: nothing queued from the discarded session goes out (#2642).
  const presentRows = readLoggedOutMarker()
    ? new Map<string, PresentRow>()
    : await presendTaskWrites(username);
  // Tasks with a write that failed in this flush: their later writes wait, so
  // they are not sent from a version or to an id that write never produced.
  const held = new Set<string>();

  await runOutboxFlush<Record<string, unknown>>(username, {
    domain: TASKS_DOMAIN,
    prepare: async (listed) => {
      // Re-read: an earlier row of the same task may have rebased this one.
      const row = await getOutboxMutation(username, listed.id);
      if (!row) return null;
      const entityId = tasksOutboxTaskId(row);
      return entityId && held.has(entityId) ? null : row;
    },
    parse: (row) => JSON.parse(row.payload) as Record<string, unknown>,
    send: (payload, row, context) =>
      sendTasksRow(username, cached, payload, row, context, presentRows),
    onFailure: async ({ row, error }) => {
      const entityId = tasksOutboxTaskId(row);
      if (entityId) held.add(entityId);
      // Refused for good: the task's queued rows are dropped, so the re-read skips them.
      // A failed read of the server copy keeps the row for the next flush.
      if (isRefusedTaskWrite(row, error)) {
        if (await settleRefusedTaskWrite(username, row, error).catch(() => null)) return true;
      }
      if (isEtagMismatch(error)) {
        const taskId = taskIdFromRow(row);
        if (taskId) etagMismatches.push(taskId);
        await markOutboxError(username, row.id, "etagMismatch");
        return true;
      }
      return false;
    },
  });

  const nextBootstrap = await readTasksBootstrapFromCache(username);
  if (nextBootstrap) {
    nextBootstrap.session = cached.session;
    nextBootstrap.data.groups = cached.data.groups;
    await writeTasksBootstrapToCache(username, nextBootstrap);
  }

  return { etagMismatches, bootstrap: nextBootstrap };
}
