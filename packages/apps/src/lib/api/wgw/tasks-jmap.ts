import { ApiError } from "@/lib/api/api-error";
import { apiErrorText } from "@/lib/api/wgw/error-text";
import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { JmapClient, JmapMethodError, JmapRequestError } from "@/lib/jmap-client";
import type { JmapSetError } from "@/lib/jmap-client";
import {
  setErrorStatus,
  taskCreateToJmap,
  taskFromJmap,
  taskMoveToJmap,
  taskPatchToJmap,
} from "@/lib/jmap-client/tasks/JmapTasksAdapter";
import { JmapTasksClient } from "@/lib/jmap-client/tasks/JmapTasksClient";
import type { Task, TaskCreate, TaskPatch } from "@/lib/models/tasks-types";

/** `code` is the API error code (REST) or the SetError / method error type (JMAP). */
export class TasksRequestError extends ApiError {}

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/** The Tasks JMAP client (#3170 chunk D); the session is fetched once per page. */
export function tasksJmapClient(): JmapClient {
  if (!cachedClient) {
    cachedClient = new JmapClient({
      sessionUrl: "/jmap/session",
      fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
    });
  }
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetTasksJmapClientForTests(): void {
  cachedClient = null;
}

export async function connectedTasks(): Promise<JmapTasksClient> {
  const client = tasksJmapClient();
  if (!client.isConnected) {
    try {
      await client.connect();
    } catch (error) {
      throw asTasksError(error);
    }
  }
  return new JmapTasksClient(client);
}

/**
 * A JMAP failure as the `TasksRequestError` the REST call threw, so callers
 * keep classifying on `status` and `code`. A fetch that never reached the
 * server (offline) is passed on as it is, so the offline queue still sees it.
 */
export function asTasksError(error: unknown): unknown {
  if (error instanceof TasksRequestError) return error;
  if (error instanceof JmapRequestError) {
    const body = (error.detail ?? {}) as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : error.problemType;
    return new TasksRequestError(
      error.message,
      error.status ?? 502,
      code,
      apiErrorText(error.detail) ?? undefined,
    );
  }
  if (error instanceof JmapMethodError) {
    const status =
      error.errorType === "forbidden" ? 403 : error.errorType === "serverFail" ? 500 : 400;
    return new TasksRequestError(error.message, status, error.errorType, error.args.description);
  }
  return error;
}

export function setErrorToTasksError(where: string, error: JmapSetError): TasksRequestError {
  const { status, code } = setErrorStatus(error);
  return new TasksRequestError(`${where} failed (${error.type})`, status, code, error.description);
}

/** Runs one JMAP exchange and rethrows its failures as REST-shaped errors. */
export async function withTasks<T>(run: (tasks: JmapTasksClient) => Promise<T>): Promise<T> {
  const tasks = await connectedTasks();
  try {
    return await run(tasks);
  } catch (error) {
    throw asTasksError(error);
  }
}

/** One task write, in the app's shape. `ifMatch` is the etag the write was based on. */
export type TaskWrite =
  | { kind: "create"; body: TaskCreate }
  | { kind: "update"; taskId: string; patch: TaskPatch; ifMatch?: string }
  | { kind: "move"; taskId: string; taskListId: string; ifMatch?: string }
  | { kind: "delete"; taskId: string; ifMatch?: string };

/** What became of one write: the task as the server has it now (none for a delete), or why not. */
export type TaskWriteOutcome =
  { ok: true; task: Task | null } | { ok: false; error: TasksRequestError };

/**
 * Several task writes in one `Task/set` (and, where it fits, the reads of
 * what they wrote) in one request. Each write is refused or applied on its
 * own: a stale `ifMatch` refuses only that task (`wgw:etagMismatch` → 412).
 * At most one write per task id. A failure of the whole request throws.
 */
export async function sendTaskWrites(writes: TaskWrite[]): Promise<TaskWriteOutcome[]> {
  const create: Record<string, Record<string, unknown>> = {};
  const update: Record<string, Record<string, unknown>> = {};
  const destroy: string[] = [];
  const ifMatch: Record<string, string> = {};
  // An update, move or delete without an etag is not sent: REST refused it as 412.
  const unguarded = (write: TaskWrite) => write.kind !== "create" && !write.ifMatch;
  writes.forEach((write, index) => {
    if (write.kind === "create") {
      create[`c${index}`] = taskCreateToJmap(write.body);
      return;
    }
    if (unguarded(write)) return;
    ifMatch[write.taskId] = write.ifMatch!;
    if (write.kind === "update") update[write.taskId] = taskPatchToJmap(write.patch);
    else if (write.kind === "move") update[write.taskId] = taskMoveToJmap(write.taskListId);
    else destroy.push(write.taskId);
  });

  const sendsAny =
    Object.keys(create).length > 0 || Object.keys(update).length > 0 || destroy.length > 0;
  const result = sendsAny
    ? await withTasks((tasks) => tasks.setTasks({ create, update, destroy, ifMatch }))
    : null;
  const set: Partial<NonNullable<typeof result>["set"]> = result?.set ?? {};
  const read = (id: string | undefined): TaskWriteOutcome => {
    const task = id ? result?.tasks.get(id) : undefined;
    return task
      ? { ok: true, task: taskFromJmap(task) }
      : {
          ok: false,
          error: new TasksRequestError("Task/get did not return the written task", 502),
        };
  };
  return writes.map((write, index): TaskWriteOutcome => {
    if (write.kind === "create") {
      const key = `c${index}`;
      const refused = set.notCreated?.[key];
      if (refused) return { ok: false, error: setErrorToTasksError("Task/set create", refused) };
      return read(set.created?.[key]?.id);
    }
    if (unguarded(write)) {
      return {
        ok: false,
        error: new TasksRequestError("Task write has no etag", 412, "precondition_failed"),
      };
    }
    if (write.kind === "delete") {
      const refused = set.notDestroyed?.[write.taskId];
      if (refused) return { ok: false, error: setErrorToTasksError("Task/set destroy", refused) };
      return { ok: true, task: null };
    }
    const refused = set.notUpdated?.[write.taskId];
    if (refused) return { ok: false, error: setErrorToTasksError("Task/set update", refused) };
    return read(write.taskId);
  });
}

/** One write; throws its refusal. */
export async function sendTaskWrite(write: TaskWrite): Promise<Task | null> {
  const [outcome] = await sendTaskWrites([write]);
  if (!outcome.ok) throw outcome.error;
  return outcome.task;
}
