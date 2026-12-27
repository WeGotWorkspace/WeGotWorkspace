import { api, OWNER } from "./live-matrix";

/**
 * The other client in Tasks e2e: straight to the JMAP API
 * (draft-ietf-jmap-tasks-07, Epic #3170), as a second device or another user.
 */
const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:tasks"];

export type JmapInvocation = [string, Record<string, unknown>, string];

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
