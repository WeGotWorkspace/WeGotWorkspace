import { apiErrorText } from "@/lib/api/wgw/error-text";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { mapSettingsGroupsToTeamOptions } from "@/lib/sharing/team-owner-options";
import { WgwAppDisabledError } from "@/lib/api/wgw/app-disabled-error";
import type {
  Task,
  TaskCreate,
  TaskImportResponse,
  TaskList,
  TaskListCreate,
  TaskListMember,
  TaskListMembersResponse,
  TaskListPatch,
  TaskPatch,
} from "@wgw/openapi-types/tasks-types";
import type { JmapSetError } from "@/lib/jmap-client";
import type { JmapTasksSnapshot } from "@/lib/jmap-client/tasks/JmapTasksClient";
import {
  taskFromJmap,
  taskListCreateToJmap,
  taskListFromJmap,
  taskListPatchToJmap,
} from "@/lib/jmap-client/tasks/JmapTasksAdapter";
import {
  sendTaskWrite,
  setErrorToTasksError,
  TasksRequestError,
  withTasks,
} from "@/lib/api/wgw/tasks-jmap";
import type { TasksAppBootstrap } from "@/lib/api/mock/tasks-bootstrap";
import type { TaskProjectGroupOption } from "@/lib/models/tasks-types";
import { wgwFetch, wgwFetchPrincipal, wgwReadJson, wgwSettingsStateRead } from "@/lib/api/wgw/http";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";

export { TasksRequestError } from "@/lib/api/wgw/tasks-jmap";

export function isTasksCannotCalculateChanges(error: unknown): boolean {
  return error instanceof TasksRequestError && error.code === "cannotCalculateChanges";
}

type TasksRequestOpts = {
  signal?: AbortSignal;
  ifMatch?: string;
};

async function requestTasksJson(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
  opts?: TasksRequestOpts,
): Promise<unknown> {
  const headers = new Headers();
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (opts?.ifMatch) {
    headers.set("If-Match", opts.ifMatch);
  }

  const init: RequestInit = { method, signal: opts?.signal, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  const res = await wgwFetch(path, init);
  if (!res.ok) {
    let code: string | undefined;
    let detail: string | undefined;
    try {
      const errorBody = (await res.json()) as { code?: unknown };
      if (typeof errorBody.code === "string") code = errorBody.code;
      detail = apiErrorText(errorBody) ?? undefined;
    } catch {
      // Status alone is enough when the body is not JSON.
    }
    throw new TasksRequestError(
      `${method} ${path} failed (${res.status})`,
      res.status,
      code,
      detail,
    );
  }
  if (res.status === 204) return undefined;
  return wgwReadJson(res);
}

/** Every list the account can see. */
export async function listTaskLists(_opts?: { signal?: AbortSignal }): Promise<TaskList[]> {
  const response = await withTasks((tasks) => tasks.getTaskLists(null));
  return response.list.map(taskListFromJmap);
}

/**
 * The account state now (TaskList and Task share it): what a pull resumes
 * from. Read before a snapshot, a change in between shows up again next pull.
 */
export async function readTasksState(): Promise<string> {
  return withTasks((tasks) => tasks.state());
}

/** What changed since a state: lists and tasks to upsert, ids to drop. */
export type TasksChanges = {
  newState: string;
  lists: { records: TaskList[]; destroyed: string[] };
  tasks: { records: Task[]; destroyed: string[] };
};

/**
 * One inbound round (#3170): `TaskList/changes` + `Task/changes` with
 * referenced gets of what changed, in one request. Only changed tasks travel.
 * Throws `cannotCalculateChanges` when the state is unknown or expired.
 */
export async function pullTasksChanges(since: string): Promise<TasksChanges> {
  const round = await withTasks((tasks) => tasks.changes(since));
  return {
    newState: round.newState,
    lists: {
      records: round.lists.records.map(taskListFromJmap),
      destroyed: round.lists.destroyed,
    },
    tasks: { records: round.tasks.records.map(taskFromJmap), destroyed: round.tasks.destroyed },
  };
}

/** Every list and task, and the state they reflect (one request for up to 500 tasks). */
export type TasksSnapshot = { taskLists: TaskList[]; tasks: Task[]; state: string };

/** How a cold Tasks load reads the server: the list on screen first, and what has arrived so far. */
export type TasksSnapshotOptions = {
  /** The list on screen (#3271): read before the other lists. */
  firstListId?: string;
  /** What has been read so far, after each request while more is to come. */
  onProgress?: (partial: TasksSnapshot) => void;
};

function tasksSnapshotFromJmap(snapshot: JmapTasksSnapshot): TasksSnapshot {
  return {
    taskLists: snapshot.lists.map(taskListFromJmap),
    tasks: snapshot.tasks.map(taskFromJmap),
    state: snapshot.state,
  };
}

export async function fetchTasksSnapshot(options?: TasksSnapshotOptions): Promise<TasksSnapshot> {
  const onProgress = options?.onProgress;
  const snapshot = await withTasks((tasks) =>
    tasks.snapshot({
      firstListId: options?.firstListId,
      onProgress: onProgress && ((partial) => onProgress(tasksSnapshotFromJmap(partial))),
    }),
  );
  return tasksSnapshotFromJmap(snapshot);
}

export async function getTask(taskId: string, _opts?: { signal?: AbortSignal }): Promise<Task> {
  const response = await withTasks((tasks) => tasks.getTasks([taskId]));
  const task = response.list.find((candidate) => candidate.id === taskId);
  if (!task) throw new TasksRequestError(`Task ${taskId} not found`, 404, "not_found");
  return taskFromJmap(task);
}

export async function createTask(body: TaskCreate, _opts?: TasksRequestOpts): Promise<Task> {
  const task = (await sendTaskWrite({ kind: "create", body }))!;
  wakeAfterCollectionWrite([cachedCollectionAudience("tasks", [task.taskListId])]);
  return task;
}

export async function patchTask(
  taskId: string,
  patch: TaskPatch,
  opts?: TasksRequestOpts,
): Promise<Task> {
  const before = cachedItemAudience("tasks", taskId);
  const task = (await sendTaskWrite({ kind: "update", taskId, patch, ifMatch: opts?.ifMatch }))!;
  wakeAfterCollectionWrite([before, cachedCollectionAudience("tasks", [task.taskListId])]);
  return task;
}

/** Moves a task to another list: a patch of `taskListIds`, nothing else is sent. */
export async function moveTask(
  taskId: string,
  taskListId: string,
  opts?: TasksRequestOpts,
): Promise<Task> {
  const before = cachedItemAudience("tasks", taskId);
  const task = (await sendTaskWrite({ kind: "move", taskId, taskListId, ifMatch: opts?.ifMatch }))!;
  wakeAfterCollectionWrite([before, cachedCollectionAudience("tasks", [task.taskListId])]);
  return task;
}

export async function deleteTask(taskId: string, opts?: TasksRequestOpts): Promise<void> {
  const before = cachedItemAudience("tasks", taskId);
  await sendTaskWrite({ kind: "delete", taskId, ifMatch: opts?.ifMatch });
  wakeAfterCollectionWrite([before]);
}

/**
 * POST /tasks/items/import (#1624). A 400 that carries `list`/`errors` is an
 * import where every task failed (for example all UIDs already exist): it is
 * returned as a result, not thrown, so the person sees each reason.
 */
export async function importTasksLive(
  icsText: string,
  opts: { taskListId: string; signal?: AbortSignal },
): Promise<TaskImportResponse> {
  const path = `/tasks/items/import?taskListId=${encodeURIComponent(opts.taskListId)}`;
  const res = await wgwFetch(path, {
    method: "POST",
    headers: { "Content-Type": "text/calendar" },
    body: icsText,
    signal: opts.signal,
    noResponseTimeout: true,
  });
  let body: unknown;
  try {
    body = await wgwReadJson(res);
  } catch {
    body = undefined;
  }
  const result = parseTaskImportResponse(body);
  if (result && (res.ok || res.status === 400)) {
    if (result.list.length > 0) {
      wakeAfterCollectionWrite([cachedCollectionAudience("tasks", [opts.taskListId])]);
    }
    return result;
  }
  const error = body && typeof body === "object" ? (body as { code?: unknown }) : {};
  throw new TasksRequestError(
    apiErrorText(body) ?? `POST /tasks/items/import failed (${res.status})`,
    res.status,
    typeof error.code === "string" ? error.code : undefined,
  );
}

function parseTaskImportResponse(body: unknown): TaskImportResponse | null {
  if (!body || typeof body !== "object") return null;
  const value = body as Partial<TaskImportResponse>;
  if (!Array.isArray(value.list) || !Array.isArray(value.errors)) return null;
  const events = value.skipped?.events;
  return {
    list: value.list,
    errors: value.errors,
    skipped: { events: typeof events === "number" ? events : 0 },
  };
}

function listSetResult(
  where: string,
  set: {
    notCreated?: Record<string, JmapSetError> | null;
    notUpdated?: Record<string, JmapSetError> | null;
    notDestroyed?: Record<string, JmapSetError> | null;
  },
  key: string,
): void {
  const refused = set.notCreated?.[key] ?? set.notUpdated?.[key] ?? set.notDestroyed?.[key];
  if (refused) throw setErrorToTasksError(where, refused);
}

export async function createTaskList(
  body: TaskListCreate,
  _opts?: TasksRequestOpts,
): Promise<TaskList> {
  const result = await withTasks((tasks) =>
    tasks.setTaskLists({ create: { new: taskListCreateToJmap(body) } }),
  );
  listSetResult("TaskList/set create", result.set, "new");
  const created = result.set.created?.new?.id;
  const jmap = created ? result.lists.get(created) : undefined;
  if (!jmap) throw new TasksRequestError("TaskList/set did not return the list", 502);
  const list = taskListFromJmap(jmap);
  wakeAfterCollectionWrite([], list);
  return list;
}

export async function patchTaskList(
  taskListId: string,
  patch: TaskListPatch,
  _opts?: TasksRequestOpts,
): Promise<TaskList> {
  const before = cachedCollectionAudience("tasks", [taskListId]);
  const result = await withTasks((tasks) =>
    tasks.setTaskLists({ update: { [taskListId]: taskListPatchToJmap(patch) } }),
  );
  listSetResult("TaskList/set update", result.set, taskListId);
  const jmap = result.lists.get(taskListId);
  if (!jmap) throw new TasksRequestError("TaskList/get did not return the list", 502);
  const list = taskListFromJmap(jmap);
  wakeAfterCollectionWrite([before], list);
  return list;
}

export async function deleteTaskList(
  taskListId: string,
  opts?: TasksRequestOpts & { onDestroyRemoveContents?: boolean },
): Promise<void> {
  const before = cachedCollectionAudience("tasks", [taskListId]);
  const result = await withTasks((tasks) =>
    tasks.setTaskLists({
      destroy: [taskListId],
      onDestroyRemoveTasks: opts?.onDestroyRemoveContents === true,
    }),
  );
  listSetResult("TaskList/set destroy", result.set, taskListId);
  wakeAfterCollectionWrite([before]);
}

export function mapTaskProjectGroups(
  groups: { id: string; displayName: string; isTeamAdmin?: boolean }[],
): TaskProjectGroupOption[] {
  return mapSettingsGroupsToTeamOptions(groups);
}

/**
 * The account part of the Tasks bootstrap: who is signed in and the Teams, from the
 * once-per-browser account reads, so it costs no request of its own. Throws when
 * an admin turned Tasks off for this account.
 */
export async function fetchTasksAccountPart(): Promise<{
  session: WorkspaceSession;
  groups: TaskProjectGroupOption[] | undefined;
}> {
  const session = await wgwFetchPrincipal();

  const settingsRead = await wgwSettingsStateRead.read();
  // Stays undefined when the Teams could not be loaded: not the same as "no Team".
  let groups: TaskProjectGroupOption[] | undefined;
  if (settingsRead.ok) {
    const settings = settingsRead.json as {
      apps?: { tasks?: boolean };
      groups?: { id: string; displayName: string; isTeamAdmin?: boolean }[];
    };
    if (settings.apps?.tasks === false) {
      throw new WgwAppDisabledError("TASKS_SETTINGS_MISSING");
    }
    if (Array.isArray(settings.groups)) {
      groups = mapTaskProjectGroups(settings.groups);
    }
  }
  return { session, groups };
}

export async function fetchTasksLiveBootstrap(): Promise<TasksAppBootstrap> {
  return (await fetchTasksLiveBootstrapWithState()).bootstrap;
}

/** The bootstrap and the state its snapshot reflects, from the same request. */
export async function fetchTasksLiveBootstrapWithState(options?: {
  firstListId?: string;
  /** The bootstrap so far, after each snapshot request while more is to come (#3271). */
  onProgress?: (partial: TasksAppBootstrap) => void;
}): Promise<{
  bootstrap: TasksAppBootstrap;
  state: string;
}> {
  const { session, groups } = await fetchTasksAccountPart();
  const toBootstrap = (snapshot: TasksSnapshot): TasksAppBootstrap => ({
    data: { taskLists: snapshot.taskLists, tasks: snapshot.tasks, groups },
    session,
  });
  const onProgress = options?.onProgress;
  const snapshot = await fetchTasksSnapshot({
    firstListId: options?.firstListId,
    onProgress: onProgress && ((partial) => onProgress(toBootstrap(partial))),
  });
  return { bootstrap: toBootstrap(snapshot), state: snapshot.state };
}

/**
 * Who can see a list and how (#2172 audience): for the assignee picker and for
 * mentions and names in a task thread. Only someone who can edit the list may
 * ask; others get 403.
 */
export async function listTaskListMembers(
  taskListId: string,
  opts?: { signal?: AbortSignal },
): Promise<TaskListMember[]> {
  const json = (await requestTasksJson(
    `/tasks/tasklists/${encodeURIComponent(taskListId)}/members`,
    "GET",
    undefined,
    opts,
  )) as Partial<TaskListMembersResponse> | undefined;
  return Array.isArray(json?.list) ? json.list : [];
}
