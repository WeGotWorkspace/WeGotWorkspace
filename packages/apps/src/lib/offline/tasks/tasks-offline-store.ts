import type { TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import { rememberOfflineTasksUsername } from "@/lib/offline/core/offline-session";
import type { Task, TaskList, TaskListMember, TaskPatch } from "@/lib/models/tasks-types";
import { taskWithRfc8984Recurrence } from "@/lib/models/task-recurrence";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  parseMirrorRows,
  readMirrorSession,
  replaceMirrorRows,
  writeMirrorSession,
} from "@/lib/offline/core/mirror-cache";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import {
  isSyncNoticeOutboxRow,
  listOutboxMutationsForDomain,
} from "@/lib/offline/core/outbox-store";
import { enqueueCoalescedOutboxUpdate } from "@/lib/offline/core/outbox-coalescing";
import { createLocalEntityId, outboxEntityIdReader } from "@/lib/offline/core/outbox-entity-id";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import {
  TASKS_DOMAIN,
  tasksItemsTable,
  tasksListsTable,
  type OfflineTaskRow,
} from "@/lib/offline/tasks/tasks-schema";
import { coalesceTaskPatches } from "@/lib/offline/tasks/tasks-patch-merge";

export {
  enqueueOutboxMutation,
  listOutboxMutations,
  markOutboxError,
  removeOutboxMutation,
} from "@/lib/offline/core/outbox-store";

const META_SESSION = "tasks:session";
const META_GROUPS = "tasks:groups";
/** The JMAP Tasks state (`TaskList`/`Task` share one) that the cached lists and tasks reflect. */
const META_CHANGES_STATE = "tasks:changes-state";

function taskRow(task: Task, pendingSync: boolean): OfflineTaskRow {
  return {
    id: task.id,
    taskListId: task.taskListId,
    // Rules are kept in the RFC 8984 form only (#3145).
    data: JSON.stringify(taskWithRfc8984Recurrence(task)),
    pendingSync,
    updatedAt: Date.now(),
  };
}

export async function readTasksBootstrapFromCache(
  username: string,
): Promise<TasksAppBootstrap | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  const session = await readMirrorSession<TasksAppBootstrap["session"]>(db, META_SESSION);
  if (!session) return null;

  const lists = await tasksListsTable(db).toArray();
  const items = await tasksItemsTable(db).toArray();
  if (lists.length === 0 && items.length === 0) return null;

  const taskLists = parseMirrorRows<TaskList>(lists);
  // A row cached before #3145 can hold the old recurrence form.
  const tasks = parseMirrorRows<Task>(items).map(taskWithRfc8984Recurrence);
  const groupsRow = await db.meta.get(META_GROUPS);
  const groups = groupsRow?.value
    ? (JSON.parse(groupsRow.value) as TasksAppBootstrap["data"]["groups"])
    : undefined;

  return {
    session,
    data: { taskLists, tasks, groups },
  };
}

export async function writeTasksBootstrapToCache(
  username: string,
  bootstrap: TasksAppBootstrap,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await writeMirrorSession(db, META_SESSION, bootstrap.session);
  // Unknown Teams (failed load) keep the cached list instead of reading as "no Team".
  if (bootstrap.data.groups) {
    await db.meta.put({ key: META_GROUPS, value: JSON.stringify(bootstrap.data.groups) });
  }
  rememberOfflineTasksUsername(username);
  await replaceMirrorRows(
    tasksListsTable(db),
    bootstrap.data.taskLists.map((list) => ({
      id: list.id,
      data: JSON.stringify(list),
    })),
  );
  await replaceMirrorRows(
    tasksItemsTable(db),
    bootstrap.data.tasks.map((task) => taskRow(task, false)),
  );
}

export async function upsertTaskInCache(
  username: string,
  task: Task,
  pendingSync = false,
): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await tasksItemsTable(db).put(taskRow(task, pendingSync));
}

export async function getTaskFromCache(username: string, taskId: string): Promise<Task | null> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  const row = await tasksItemsTable(db).get(taskId);
  return row ? taskWithRfc8984Recurrence(JSON.parse(row.data) as Task) : null;
}

export async function removeTaskFromCache(username: string, taskId: string): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await tasksItemsTable(db).delete(taskId);
}

export async function upsertTaskListInCache(username: string, list: TaskList): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await tasksListsTable(db).put({
    id: list.id,
    data: JSON.stringify(list),
  });
}

export async function removeTaskListFromCache(username: string, listId: string): Promise<void> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  await tasksListsTable(db).delete(listId);
}

export async function listCachedTasksForList(username: string, listId: string): Promise<Task[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  const rows = await tasksItemsTable(db).where("taskListId").equals(listId).toArray();
  return rows.map((row) => taskWithRfc8984Recurrence(JSON.parse(row.data) as Task));
}

export function readTasksChangesState(username: string): Promise<string | null> {
  return readMeta(username, META_CHANGES_STATE, "tasks");
}

export async function writeTasksChangesState(
  username: string,
  state: string | null,
): Promise<void> {
  if (state === null) {
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
    await db.meta.delete(META_CHANGES_STATE);
    return;
  }
  await writeMeta(username, META_CHANGES_STATE, state, "tasks");
}

export async function listFailedTaskOutbox(username: string): Promise<OfflineOutboxRow[]> {
  const rows = await listOutboxMutationsForDomain(username, TASKS_DOMAIN);
  return rows.filter(isSyncNoticeOutboxRow);
}

export async function listPendingTaskIds(username: string): Promise<string[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "tasks");
  const rows = await tasksItemsTable(db)
    .filter((row) => row.pendingSync)
    .toArray();
  return rows.map((row) => row.id);
}

export const tasksOutboxTaskId = outboxEntityIdReader(TASKS_DOMAIN, [
  "taskId",
  "tempTaskId",
  "creationId",
]);

export const tasksOutboxTaskListId = outboxEntityIdReader(TASKS_DOMAIN, [
  "taskListId",
  "tempListId",
  "creationId",
]);

export async function enqueueCoalescedTaskUpdate(
  username: string,
  taskId: string,
  patch: TaskPatch,
  ifInState: string | undefined,
): Promise<void> {
  await enqueueCoalescedOutboxUpdate({
    username,
    domain: TASKS_DOMAIN,
    entityId: taskId,
    patch,
    ifInState,
    mergePatches: coalesceTaskPatches,
    entityIdFromRow: tasksOutboxTaskId,
    buildUpdatePayload: (entityId, mergedPatch) => ({ taskId: entityId, patch: mergedPatch }),
    readPatchFromPayload: (payload) => payload.patch as TaskPatch,
  });
}

export function createTempTaskId(): string {
  return createLocalEntityId();
}

export function createTempTaskListId(): string {
  return createLocalEntityId("local-list-");
}

const META_LIST_MEMBERS_PREFIX = "tasks:list-members:";

/** The list audience last fetched online, for the picker offline (#2172). */
export async function readCachedTaskListMembers(
  username: string,
  taskListId: string,
): Promise<TaskListMember[] | null> {
  const raw = await readMeta(username, META_LIST_MEMBERS_PREFIX + taskListId, "tasks");
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskListMember[]) : null;
  } catch {
    return null;
  }
}

export async function writeCachedTaskListMembers(
  username: string,
  taskListId: string,
  members: readonly TaskListMember[],
): Promise<void> {
  await writeMeta(
    username,
    META_LIST_MEMBERS_PREFIX + taskListId,
    JSON.stringify(members),
    "tasks",
  );
}
