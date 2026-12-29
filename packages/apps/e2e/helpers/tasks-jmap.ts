import type { Request } from "@playwright/test";
import type { JmapSetError } from "../../src/lib/jmap-client/core/types";
import {
  setErrorStatus,
  taskCreateToJmap,
  taskFromJmap,
  taskListCreateToJmap,
  taskListFromJmap,
  taskListPatchToJmap,
  taskMoveToJmap,
  taskPatchToJmap,
} from "../../src/lib/jmap-client/tasks/JmapTasksAdapter";
import type { JmapTask, JmapTaskList } from "../../src/lib/jmap-client/tasks/types";
import type {
  Task,
  TaskCreate,
  TaskList,
  TaskListCreate,
  TaskListPatch,
  TaskPatch,
} from "../../src/lib/models/tasks-types";
import { api, OWNER } from "./live-matrix";

/**
 * The other client in Tasks e2e: straight to the JMAP API
 * (draft-ietf-jmap-tasks-07, Epic #3170), as a second device or another user.
 */
const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:tasks"];

export type JmapInvocation = [string, Record<string, unknown>, string];

/** The app's JMAP endpoint, for `context.route`: Tasks reads and writes go here (#3170). */
export const JMAP_ROUTE = /\/api\/v1\/jmap$/;

/** The method calls of an app request to `/jmap`; none for any other request. */
export function jmapCallsIn(request: Request): JmapInvocation[] {
  if (request.method() !== "POST" || !JMAP_ROUTE.test(request.url())) return [];
  try {
    const body = JSON.parse(request.postData() ?? "{}") as { methodCalls?: JmapInvocation[] };
    return body.methodCalls ?? [];
  } catch {
    return [];
  }
}

/** The tasks an app request creates: the `create` objects of its `Task/set` calls. */
export function taskCreatesIn(request: Request): Record<string, unknown>[] {
  return jmapCallsIn(request).flatMap(([name, args]) =>
    name === "Task/set"
      ? Object.values((args.create ?? {}) as Record<string, Record<string, unknown>>)
      : [],
  );
}

/** A Tasks changes pull: a `/jmap` request with `Task/changes`. */
export function isTaskChangesPull(request: Request): boolean {
  return jmapCallsIn(request).some(([name]) => name === "Task/changes");
}

/** Sends one JMAP request as `user`; throws on an HTTP or method error. */
export async function tasksJmap(
  methodCalls: JmapInvocation[],
  user = OWNER,
): Promise<JmapInvocation[]> {
  const res = await api(user, "POST", "/jmap", { using: USING, methodCalls });
  if (res.status !== 200) {
    throw new Error(`JMAP as ${user} failed: ${res.status} ${JSON.stringify(res.json)}`);
  }
  const responses = (res.json as { methodResponses: JmapInvocation[] }).methodResponses;
  const failed = responses.find(([name]) => name === "error");
  if (failed) throw new Error(`JMAP as ${user}: ${JSON.stringify(failed[1])}`);
  return responses;
}

/** The result of the call with `callId`. */
export function resultOf(
  responses: JmapInvocation[],
  callId: string,
): Record<string, unknown> & { created?: Record<string, { id: string; "wgw:etag"?: string }> } {
  const hit = responses.find(([, , id]) => id === callId);
  if (!hit) throw new Error(`No JMAP response for ${callId}`);
  return hit[1];
}

/** Throws when a /set call refused any create, update or destroy. */
export function assertSet(result: Record<string, unknown>, what: string): void {
  for (const key of ["notCreated", "notUpdated", "notDestroyed"]) {
    const refused = result[key] as Record<string, unknown> | null | undefined;
    if (refused && Object.keys(refused).length > 0) {
      throw new Error(`${what}: ${key} ${JSON.stringify(refused)}`);
    }
  }
}

/** Creates tasks on one list, 200 per Task/set (the server's maxObjectsInSet); returns their ids in order. */
export async function createTasksJmap(
  listId: string,
  tasks: Record<string, unknown>[],
  user = OWNER,
): Promise<string[]> {
  const ids: string[] = [];
  for (let start = 0; start < tasks.length; start += 200) {
    const slice = tasks.slice(start, start + 200);
    const create: Record<string, unknown> = {};
    slice.forEach((task, index) => {
      create[`c${index}`] = { "@type": "Task", taskListIds: { [listId]: true }, ...task };
    });
    const responses = await tasksJmap([["Task/set", { accountId: user, create }, "s"]], user);
    const result = resultOf(responses, "s");
    assertSet(result, `create ${slice.length} tasks`);
    slice.forEach((_, index) => ids.push(result.created![`c${index}`]!.id));
  }
  return ids;
}

// --- REST-shaped reads and writes over JMAP ------------------------------------------------------
//
// The e2e specs compare tasks and lists in the app's model (`taskListId`,
// `workflowStatus`, `etag`, `myRights.mayWriteAll`). These go over /jmap and map
// through the app's own adapter, so a spec reads what the app reads (#3170).

/** A JMAP answer as a REST-like status and body: 200 with the record, or the refusal. */
export type Answer = { status: number; json: unknown };

function refused(error: Record<string, unknown>): Answer {
  const { status, code } = setErrorStatus(error as unknown as JmapSetError);
  return { status, json: { code, ...error } };
}

/** Every list `user` sees, in the app's model. */
export async function taskListsOf(user = OWNER): Promise<TaskList[]> {
  const result = resultOf(
    await tasksJmap([["TaskList/get", { accountId: user, ids: null }, "g"]], user),
    "g",
  );
  return (result.list as JmapTaskList[]).map(taskListFromJmap);
}

/** The tasks on one list, every page, in the app's model. */
export async function tasksOnList(listId: string, user = OWNER): Promise<Task[]> {
  const out: Task[] = [];
  for (let position = 0; ; position += 500) {
    const responses = await tasksJmap(
      [
        [
          "Task/query",
          {
            accountId: user,
            filter: { inTaskList: listId },
            sort: [{ property: "id" }],
            position,
            limit: 500,
          },
          "q",
        ],
        [
          "Task/get",
          { accountId: user, "#ids": { resultOf: "q", name: "Task/query", path: "/ids" } },
          "g",
        ],
      ],
      user,
    );
    const page = (resultOf(responses, "g").list as JmapTask[]).map(taskFromJmap);
    out.push(...page);
    if (page.length < 500) return out;
  }
}

/** One task in the app's model; 404 when `user` cannot see it. */
export async function readTask(taskId: string, user = OWNER): Promise<Answer> {
  const result = resultOf(
    await tasksJmap([["Task/get", { accountId: user, ids: [taskId] }, "g"]], user),
    "g",
  );
  const task = (result.list as JmapTask[])[0];
  return task
    ? { status: 200, json: taskFromJmap(task) }
    : { status: 404, json: { code: "not_found" } };
}

/** Creates a task from a REST-era body (`taskListIds` or `taskListId`); 201 with the stored task. */
export async function writeNewTask(body: Record<string, unknown>, user = OWNER): Promise<Answer> {
  const set = resultOf(
    await tasksJmap(
      [
        [
          "Task/set",
          { accountId: user, create: { c: taskCreateToJmap(body as unknown as TaskCreate) } },
          "s",
        ],
      ],
      user,
    ),
    "s",
  );
  const notCreated = (set.notCreated as Record<string, Record<string, unknown>> | null)?.c;
  if (notCreated) return refused(notCreated);
  // A back-reference to `/created/c/id` is one id, not the list Task/get takes: read it next.
  return readTask(set.created!.c!.id, user).then((read) => ({ ...read, status: 201 }));
}

/** Patches a task from a REST-era patch, guarded by `ifMatch` when given; 200 with the stored task. */
export async function writeTaskPatch(
  taskId: string,
  patch: Record<string, unknown>,
  ifMatch?: string,
  user = OWNER,
): Promise<Answer> {
  const update: Record<string, unknown> = { ...taskPatchToJmap(patch as TaskPatch) };
  if (typeof patch.taskListId === "string") Object.assign(update, taskMoveToJmap(patch.taskListId));
  const responses = await tasksJmap(
    [
      [
        "Task/set",
        {
          accountId: user,
          update: { [taskId]: update },
          ...(ifMatch ? { "wgw:ifMatch": { [taskId]: ifMatch } } : {}),
        },
        "s",
      ],
      ["Task/get", { accountId: user, ids: [taskId] }, "g"],
    ],
    user,
  );
  const notUpdated = (
    resultOf(responses, "s").notUpdated as Record<string, Record<string, unknown>> | null
  )?.[taskId];
  if (notUpdated) return refused(notUpdated);
  return { status: 200, json: taskFromJmap((resultOf(responses, "g").list as JmapTask[])[0]!) };
}

/** Deletes a task, guarded by `ifMatch` when given; 204, or the refusal (404 when gone). */
export async function writeTaskDelete(
  taskId: string,
  ifMatch?: string,
  user = OWNER,
): Promise<Answer> {
  const result = resultOf(
    await tasksJmap(
      [
        [
          "Task/set",
          {
            accountId: user,
            destroy: [taskId],
            ...(ifMatch ? { "wgw:ifMatch": { [taskId]: ifMatch } } : {}),
          },
          "s",
        ],
      ],
      user,
    ),
    "s",
  );
  const notDestroyed = (result.notDestroyed as Record<string, Record<string, unknown>> | null)?.[
    taskId
  ];
  return notDestroyed ? refused(notDestroyed) : { status: 204, json: null };
}

/** Creates a list from a REST-era body (`name`, `color`, `groupSlug`); 201 with the list. */
export async function writeNewTaskList(
  body: Record<string, unknown>,
  user = OWNER,
): Promise<Answer> {
  const result = resultOf(
    await tasksJmap(
      [
        [
          "TaskList/set",
          {
            accountId: user,
            create: { c: taskListCreateToJmap(body as unknown as TaskListCreate) },
          },
          "s",
        ],
      ],
      user,
    ),
    "s",
  );
  const notCreated = (result.notCreated as Record<string, Record<string, unknown>> | null)?.c;
  if (notCreated) return refused(notCreated);
  return { status: 201, json: taskListFromJmap(result.created!.c as unknown as JmapTaskList) };
}

/** Patches a list from a REST-era patch (`shareWith` merges per grant); 200, or the refusal. */
export async function writeTaskListPatch(
  listId: string,
  patch: Record<string, unknown>,
  user = OWNER,
): Promise<Answer> {
  const result = resultOf(
    await tasksJmap(
      [
        [
          "TaskList/set",
          { accountId: user, update: { [listId]: taskListPatchToJmap(patch as TaskListPatch) } },
          "s",
        ],
      ],
      user,
    ),
    "s",
  );
  const notUpdated = (result.notUpdated as Record<string, Record<string, unknown>> | null)?.[
    listId
  ];
  return notUpdated ? refused(notUpdated) : { status: 200, json: null };
}

/** Deletes a list and its tasks; 204, or the refusal (404 when gone). */
export async function writeTaskListDelete(listId: string, user = OWNER): Promise<Answer> {
  const result = resultOf(
    await tasksJmap(
      [["TaskList/set", { accountId: user, destroy: [listId], onDestroyRemoveTasks: true }, "s"]],
      user,
    ),
    "s",
  );
  const notDestroyed = (result.notDestroyed as Record<string, Record<string, unknown>> | null)?.[
    listId
  ];
  return notDestroyed ? refused(notDestroyed) : { status: 204, json: null };
}
