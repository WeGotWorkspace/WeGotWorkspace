/** JMAP over a persona's client. Throws on a method-level error so the action fails with it. */
export const USING = {
  calendars: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"],
  contacts: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:contacts"],
  files: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode", "https://wegotworkspace.org/jmap/filenode-version-check"],
  assembly: ["urn:ietf:params:jmap:core", "https://wegotworkspace.org/jmap/blob-assembly"],
  availability: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:availability", "urn:ietf:params:jmap:calendars"],
  notes: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:notes"],
  chat: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:chat"],
  tasks: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:tasks"],
  fileshare: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:fileshare"],
  calendarInbox: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:calendar-inbox"],
  calendarSettings: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:calendar-settings"],
  teams: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:teams"],
  threads: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:threads"],
  notifications: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:notifications"],
  admin: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:admin"],
};

export async function jmap(client, using, calls) {
  const res = await client.post("/api/v1/jmap", { using, methodCalls: calls.map((c, i) => [c[0], c[1], c[2] ?? `c${i}`]) });
  for (const [name, args] of res.methodResponses ?? []) {
    if (name === "error") {
      const e = new Error(`JMAP error ${args.type}: ${args.description ?? ""}`);
      e.jmap = args;
      throw e;
    }
  }
  return res.methodResponses;
}

/** One call, returning its result object. */
export async function jmap1(client, using, name, args) {
  const [[, result]] = await jmap(client, using, [[name, args]]);
  return result;
}

/** Throws when a /set call reports notCreated / notUpdated / notDestroyed. */
export function setOk(result, what) {
  for (const k of ["notCreated", "notUpdated", "notDestroyed"]) {
    const bad = result?.[k] && Object.values(result[k])[0];
    if (bad) {
      const e = new Error(`${what}: ${k} ${bad.type}${bad.description ? ` (${bad.description})` : ""}${bad.properties ? ` [${bad.properties}]` : ""}`);
      e.setError = bad;
      throw e;
    }
  }
  return result;
}

/** One task as `accountId` sees it (draft-ietf-jmap-tasks-07), or null when it is hidden or gone. */
export async function getTask(client, accountId, taskId, properties) {
  const got = await jmap1(client, USING.tasks, "Task/get", { accountId, ids: [taskId], ...(properties ? { properties } : {}) });
  return (got.list ?? [])[0] ?? null;
}

/** Every task on one list, as `accountId` sees it, 500 per page (the server's maxObjectsInGet). */
export async function tasksOnList(client, accountId, taskListId, properties) {
  const out = [];
  for (let position = 0; ; position += 500) {
    const responses = await jmap(client, USING.tasks, [
      ["Task/query", { accountId, filter: { inTaskList: taskListId }, sort: [{ property: "id" }], position, limit: 500 }, "q"],
      ["Task/get", { accountId, "#ids": { resultOf: "q", name: "Task/query", path: "/ids" }, ...(properties ? { properties } : {}) }, "g"],
    ]);
    const page = responses.find(([, , id]) => id === "g")?.[1]?.list ?? [];
    out.push(...page);
    if (page.length < 500) return out;
  }
}

/** Applies a JMAP patch to one task; throws when the server refuses it. */
export async function updateTask(client, accountId, taskId, patch) {
  return setOk(await jmap1(client, USING.tasks, "Task/set", { accountId, update: { [taskId]: patch } }), "update task");
}

// --- Comments and threads (ThreadEntry, urn:wgw:jmap:threads, #3224) ---------------------------
// One model for every subject: a Docs file (`subjectType: "file"`, the Drive path) or a task
// (`subjectType: "task"`, the task id).

/** Posts one entry (a Docs comment, a reply with `parentId`, a task comment) under the creation id `id`; returns the stored id. */
export async function postThreadEntry(client, accountId, subjectType, subjectId, fields, id) {
  const result = setOk(await jmap1(client, USING.threads, "ThreadEntry/set", { accountId, create: { [id]: { subjectType, subjectId, ...fields } } }), "post comment");
  return result.created?.[id]?.id ?? id;
}

/** Applies a patch to one entry (`body`, `toggleReaction`, a Docs root's `resolved`/`archived`); throws when refused. */
export async function updateThreadEntry(client, accountId, entryId, patch) {
  return setOk(await jmap1(client, USING.threads, "ThreadEntry/set", { accountId, update: { [entryId]: patch } }), "update comment");
}

/** Every entry of one subject's thread in thread order, or null when `accountId` cannot read the subject (or it is gone). */
export async function threadEntries(client, accountId, subjectType, subjectId) {
  try {
    const responses = await jmap(client, USING.threads, [
      ["ThreadEntry/query", { accountId, filter: { subjectType, subjectId } }, "q"],
      ["ThreadEntry/get", { accountId, "#ids": { resultOf: "q", name: "ThreadEntry/query", path: "/ids" } }, "g"],
    ]);
    return responses.find(([, , id]) => id === "g")?.[1]?.list ?? [];
  } catch (e) {
    if (e.jmap?.type === "forbidden") return null;
    throw e;
  }
}

/** The newest 100 rows of a persona's notification inbox, newest first (what the bell and Home read). */
export async function inboxRows(client, accountId) {
  const [, [, got]] = await jmap(client, USING.notifications, [
    ["Notification/query", { accountId, sort: [{ property: "createdAt", isAscending: false }], limit: 100 }, "q"],
    ["Notification/get", { accountId, "#ids": { resultOf: "q", name: "Notification/query", path: "/ids" } }, "g"],
  ]);
  return got.list ?? [];
}
