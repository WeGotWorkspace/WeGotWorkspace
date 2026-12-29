import { taskRecurrenceRuleToRfc8984 } from "@/lib/models/task-recurrence";
import type {
  Task,
  TaskCreate,
  TaskList,
  TaskListCreate,
  TaskListPatch,
  TaskPatch,
} from "@/lib/models/tasks-types";
import type { JmapSetError } from "../core/types.js";
import type { JmapTask, JmapTaskList, JmapTaskListRights } from "./types.js";

/**
 * The Tasks app's model and the -07 wire shape, both ways (#3170 spec
 * decision 9). JMAP is the wire shape only: Dexie rows, outbox payloads and
 * every UI reader keep the app's Task and TaskList, and the mapping happens
 * here, at the client boundary. Outbound bodies may be queued from before the
 * switch, so every one goes through the full mapping (a create that already
 * carries `taskListIds` still uses `workflowStatus`, integer `progress` and
 * `categories`).
 */

type Loose = Record<string, unknown>;

/**
 * The `properties` every `Task/get` asks for: what the app keeps of a task,
 * in wire names (the adapter renames `taskListIds`, `progress`,
 * `percentComplete`, `keywords` and `wgw:etag`). `id` comes back anyway.
 * Left out because no app code reads them: `@type`, `useDefaultAlerts`,
 * `isDraft`, `created`. `percentComplete` stays although no view shows it: a
 * task rescued into another list is rebuilt from the cached copy
 * (`taskCreateFromTask`), and without it the copy would lose the value. A test
 * checks that every field the app reads is on this list.
 */
export const TASK_PROPERTIES = [
  "id",
  "uid",
  "taskListIds",
  "title",
  "description",
  "start",
  "due",
  "completed",
  "showWithoutTime",
  "timeZone",
  "progress",
  "percentComplete",
  "priority",
  "keywords",
  "privacy",
  "sortOrder",
  "updated",
  "recurrenceRules",
  "excludedRecurrenceDates",
  "recurrenceOverrides",
  "alerts",
  "participants",
  "relatedTo",
  "wgw:etag",
] as const;

const TASK_INBOUND_SKIP = new Set([
  "taskListIds",
  "progress",
  "percentComplete",
  "keywords",
  "wgw:etag",
  "useDefaultAlerts",
]);

/**
 * App fields the server never takes back: server-set, or the REST era's own.
 * `recurrenceRulesLegacy` is REST's read-only old-form copy (#3145); a JMAP write refuses it.
 */
const TASK_OUTBOUND_DROP = new Set([
  "etag",
  "icsProps",
  "id",
  "@type",
  "isDraft",
  "recurrenceRulesLegacy",
]);

function keywordsToCategories(keywords: unknown): string[] {
  if (!keywords || typeof keywords !== "object") return [];
  return Object.entries(keywords as Record<string, unknown>)
    .filter(([, on]) => on === true)
    .map(([tag]) => tag);
}

function categoriesToKeywords(categories: unknown): Record<string, true> | null {
  if (!Array.isArray(categories)) return null;
  const keywords: Record<string, true> = {};
  for (const tag of categories) {
    if (typeof tag === "string" && tag !== "") keywords[tag] = true;
  }
  return Object.keys(keywords).length ? keywords : null;
}

/** `pending` was REST's alias of needs-action; -07 has no such value. */
function workflowToProgress(value: unknown): unknown {
  return value === "pending" ? "needs-action" : value;
}

/** Stored as cancelled (spec decision 3); the app reads what the server keeps. */
function progressToWorkflow(value: unknown): unknown {
  return value === "failed" ? "cancelled" : value;
}

/** The progress/percent/keywords renames of a task or one of its overrides, inbound. */
function inboundFields(source: Loose, target: Loose): void {
  if ("progress" in source) target.workflowStatus = progressToWorkflow(source.progress);
  if ("percentComplete" in source) target.progress = source.percentComplete;
  if ("keywords" in source) target.categories = keywordsToCategories(source.keywords);
}

function overridesFromJmap(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const out: Loose = {};
  for (const [recurrenceId, patch] of Object.entries(value as Loose)) {
    if (!patch || typeof patch !== "object") {
      out[recurrenceId] = patch;
      continue;
    }
    const mapped: Loose = {};
    for (const [key, field] of Object.entries(patch as Loose)) {
      if (key !== "progress" && key !== "percentComplete" && key !== "keywords")
        mapped[key] = field;
    }
    inboundFields(patch as Loose, mapped);
    out[recurrenceId] = mapped;
  }
  return out;
}

/** A Task from `Task/get` as the app keeps it. */
export function taskFromJmap(jmap: JmapTask): Task {
  const task: Loose = {};
  for (const [key, value] of Object.entries(jmap)) {
    if (TASK_INBOUND_SKIP.has(key)) continue;
    task[key] = key === "recurrenceOverrides" ? overridesFromJmap(value) : value;
  }
  const listIds = Object.entries(jmap.taskListIds ?? {})
    .filter(([, on]) => on === true)
    .map(([id]) => id);
  task.taskListId = listIds[0] ?? "";
  inboundFields(jmap, task);
  if (typeof jmap["wgw:etag"] === "string") task.etag = jmap["wgw:etag"];
  return task as unknown as Task;
}

/** The renames for an outbound body or patch; `keywords` null clears every tag. */
function outboundFields(source: Loose, isPatch: boolean): Loose {
  const out: Loose = {};
  for (const [key, value] of Object.entries(source)) {
    if (TASK_OUTBOUND_DROP.has(key)) continue;
    switch (key) {
      case "taskListId":
        if (typeof value === "string" && value && !("taskListIds" in source)) {
          out.taskListIds = { [value]: true };
        }
        break;
      case "workflowStatus":
        out.progress = workflowToProgress(value);
        break;
      case "progress":
        out.percentComplete = value;
        break;
      case "categories": {
        const keywords = categoriesToKeywords(value);
        if (keywords || isPatch) out.keywords = keywords;
        break;
      }
      case "recurrenceRules":
        // A write queued before #3145 can hold the old form: send RFC 8984.
        out.recurrenceRules = Array.isArray(value)
          ? value.map((rule: object) => taskRecurrenceRuleToRfc8984(rule))
          : value;
        break;
      case "recurrenceOverrides":
        out.recurrenceOverrides =
          value && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value as Loose).map(([recurrenceId, patch]) => [
                  recurrenceId,
                  patch && typeof patch === "object" ? outboundFields(patch as Loose, true) : patch,
                ]),
              )
            : value;
        break;
      default:
        out[key] = value;
    }
  }
  return out;
}

/** A create body (queued or fresh) as `Task/set` takes it. */
export function taskCreateToJmap(body: TaskCreate | Task): Partial<JmapTask> {
  return outboundFields(body as unknown as Loose, false) as Partial<JmapTask>;
}

/** A REST-era patch as a `Task/set` PatchObject (top-level keys replace the value). */
export function taskPatchToJmap(patch: TaskPatch): Record<string, unknown> {
  const out = outboundFields(patch as unknown as Loose, true);
  // A patch never moves the task: moves are their own op.
  delete out.taskListIds;
  delete out.uid;
  // REST merged `participants` per id; a top-level key would replace the map
  // (and drop everyone the patch leaves out), so each id is its own pointer.
  const participants = out.participants;
  if (participants && typeof participants === "object" && !Array.isArray(participants)) {
    delete out.participants;
    for (const [id, participant] of Object.entries(participants)) {
      out[`participants/${pointerSegment(id)}`] = participant;
    }
  }
  return out;
}

/** The PatchObject that moves a task to another list. */
export function taskMoveToJmap(taskListId: string): Record<string, unknown> {
  return { taskListIds: { [taskListId]: true } };
}

// ---- TaskList ----

function shareeRightsFromJmap(rights: Partial<JmapTaskListRights> | null | undefined) {
  return {
    mayRead: rights?.mayReadItems !== false,
    mayWrite: rights?.mayWrite === true,
    mayShare: rights?.mayShare === true,
    mayDelete: rights?.mayDelete === true,
  };
}

/** A grant as the app writes it (CalendarRights) in the -07 form the server takes. */
function shareeRightsToJmap(grant: unknown): JmapTaskListRights | null {
  if (grant === null) return null;
  const rights = (grant ?? {}) as Loose;
  const mayWrite = rights.mayWrite === true || rights.mayWriteAll === true;
  return {
    mayReadItems: rights.mayRead !== false && rights.mayReadItems !== false,
    mayWrite,
    mayUpdatePrivate: mayWrite,
    mayShare: rights.mayShare === true,
    mayDelete: rights.mayDelete === true,
  };
}

/**
 * A TaskList from `TaskList/get` as the app keeps it. `myRights.mayWrite`
 * becomes an explicit `mayWriteAll` (never missing, so `canWriteTaskList`'s
 * missing-means-writable fallback is not hit), and the `wgw:` fields lose
 * their prefix.
 */
export function taskListFromJmap(jmap: JmapTaskList): TaskList {
  const rights = jmap.myRights ?? {};
  const mayWrite = rights.mayWrite === true;
  const groupSlug = typeof jmap["wgw:groupSlug"] === "string" ? jmap["wgw:groupSlug"] : null;
  const list: Loose = {
    id: jmap.id,
    role: jmap["wgw:role"] ?? null,
    name: jmap.name,
    description: jmap.description ?? null,
    color: jmap.color ?? null,
    sortOrder: typeof jmap.sortOrder === "number" ? jmap.sortOrder : 0,
    isDefault: jmap.isDefault === true,
    isSubscribed: jmap.isSubscribed !== false,
    scope: jmap["wgw:scope"] ?? (groupSlug ? "group" : "personal"),
    projectId: jmap["wgw:projectId"] ?? null,
    groupSlug,
    shareWith:
      jmap.shareWith && typeof jmap.shareWith === "object"
        ? Object.fromEntries(
            Object.entries(jmap.shareWith).map(([id, grant]) => [id, shareeRightsFromJmap(grant)]),
          )
        : null,
    isSharee: jmap["wgw:isSharee"] === true,
    myRights: {
      mayReadItems: rights.mayReadItems !== false,
      mayWriteAll: mayWrite,
      mayWriteOwn: mayWrite,
      mayUpdatePrivate: rights.mayUpdatePrivate ?? mayWrite,
      mayRSVP: mayWrite,
      mayAdmin: false,
      mayDelete: rights.mayDelete === true,
      mayShare: rights.mayShare === true,
      ...(typeof jmap["wgw:mayRename"] === "boolean" ? { mayRename: jmap["wgw:mayRename"] } : {}),
    },
  };
  return list as unknown as TaskList;
}

export function taskListCreateToJmap(body: TaskListCreate): Partial<JmapTaskList> {
  const out: Loose = { name: body.name };
  if (body.description !== undefined) out.description = body.description;
  if (body.color !== undefined) out.color = body.color;
  if (body.groupSlug) out["wgw:groupSlug"] = body.groupSlug;
  return out as Partial<JmapTaskList>;
}

/** RFC 6901 escaping of one pointer segment (a Team grant key holds a `/`). */
function pointerSegment(id: string): string {
  return id.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * A REST-era list patch as a PatchObject. REST merges `shareWith` per grant
 * (a null grant revokes one); a top-level JMAP `shareWith` would replace the
 * map, so each grant goes as its own `shareWith/<id>` pointer. `shareWith:
 * null` still revokes every grant.
 */
export function taskListPatchToJmap(patch: TaskListPatch): Record<string, unknown> {
  const out: Loose = {};
  for (const [key, value] of Object.entries(patch as Loose)) {
    if (key === "groupSlug") {
      out["wgw:groupSlug"] = value;
    } else if (key === "shareWith") {
      if (value === null) {
        out.shareWith = null;
      } else if (value && typeof value === "object") {
        for (const [id, grant] of Object.entries(value as Loose)) {
          out[`shareWith/${pointerSegment(id)}`] = shareeRightsToJmap(grant);
        }
      }
    } else {
      out[key] = value;
    }
  }
  return out;
}

// ---- Errors ----

/**
 * The HTTP status and code a REST call failed with for the same refusal, so
 * the offline outbox (conflicts, refused writes, assignee retry) classifies a
 * SetError as it did the REST answer.
 */
export function setErrorStatus(error: JmapSetError): { status: number; code: string } {
  switch (error.type) {
    case "wgw:etagMismatch":
      return { status: 412, code: "precondition_failed" };
    case "stateMismatch":
      return { status: 412, code: "stateMismatch" };
    case "notFound":
      return { status: 404, code: "not_found" };
    case "forbidden":
      return { status: 403, code: "forbidden" };
    case "invalidParticipant":
      return { status: 422, code: "invalid_participant" };
    case "taskListHasTask":
      return { status: 409, code: "taskListHasContents" };
    case "tooLarge":
      return { status: 413, code: "tooLarge" };
    case "serverFail":
      return { status: 500, code: "serverFail" };
    default:
      return { status: 400, code: error.type };
  }
}
