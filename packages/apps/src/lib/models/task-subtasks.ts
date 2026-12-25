import type { Task } from "@/lib/models/tasks-types";
import { isTaskCompleted } from "@/lib/models/task-fields";

/**
 * Subtasks (#1415). A subtask is its own task whose `relatedTo` names its parent's
 * UID with `relation.parent` (iCalendar `RELATED-TO;RELTYPE=PARENT`), the link
 * Tasks.org, jtx Board, Thunderbird and Apple Reminders write too.
 */

export type SubtaskProgress = { done: number; total: number };

type Relations = NonNullable<Task["relatedTo"]>;

/**
 * The task's `relatedTo`. A row cached before RELATED-TO became `relatedTo` has the
 * key absent and its parent in `icsProps`: that parent is materialized here. A
 * present `null` or `{}` means no relations.
 */
export function effectiveRelatedTo(
  task: Pick<Task, "relatedTo" | "uid" | "icsProps">,
): Relations | null {
  if (task.relatedTo !== undefined) return task.relatedTo;
  for (const [key, value] of Object.entries(task.icsProps ?? {})) {
    if (key.toUpperCase() !== "RELATED-TO") continue;
    const uid = typeof value === "string" ? value.trim() : "";
    if (uid && uid !== task.uid) return subtaskRelatedTo(uid);
  }
  return null;
}

/** The UID of the task's parent, or null. With several parent links the first one wins. */
export function taskParentUid(task: Pick<Task, "relatedTo" | "uid" | "icsProps">): string | null {
  for (const [uid, entry] of Object.entries(effectiveRelatedTo(task) ?? {})) {
    if (uid && uid !== task.uid && entry?.relation?.parent === true) return uid;
  }
  return null;
}

/** The `relatedTo` of a new subtask of `parentUid`. */
export function subtaskRelatedTo(parentUid: string): Relations {
  return { [parentUid]: { "@type": "Relation", relation: { parent: true } } };
}

function listUidKey(taskListId: string | undefined, uid: string | undefined): string {
  return `${taskListId ?? ""}\u0000${uid ?? ""}`;
}

/**
 * `relatedTo` with `parentUid` as the only parent (null: none), keeping every
 * other relation (a sibling or another app's link). Null when nothing is left.
 */
export function withParentUid(
  task: Pick<Task, "relatedTo" | "uid" | "icsProps">,
  parentUid: string | null,
): Relations | null {
  const next: Relations = {};
  for (const [uid, entry] of Object.entries(effectiveRelatedTo(task) ?? {})) {
    if (entry?.relation?.parent !== true) {
      next[uid] = entry;
      continue;
    }
    const { parent: _parent, ...relation } = entry.relation;
    if (Object.keys(relation).length > 0) next[uid] = { ...entry, relation };
  }
  if (parentUid) {
    const existing = next[parentUid];
    next[parentUid] = existing
      ? { ...existing, relation: { ...existing.relation, parent: true } }
      : subtaskRelatedTo(parentUid)[parentUid];
  }
  return Object.keys(next).length > 0 ? next : null;
}

/**
 * The tasks `task` can be put under: open, top-level tasks of its own list with a
 * UID, never itself. A task with subtasks of its own gets none (one level, #1415).
 * The current parent is always first, so the picker can show it.
 */
export function parentCandidates(task: Task, allTasks: readonly Task[]): Task[] {
  const current = taskParentUid(task);
  if (!current && subtasksOf(task, allTasks).length > 0) return [];
  const sameList = allTasks.filter(
    (t) => t.id !== task.id && t.taskListId === task.taskListId && Boolean(t.uid),
  );
  const parent = current ? sameList.find((t) => t.uid === current) : undefined;
  const rest = sameList.filter(
    (t) =>
      t !== parent &&
      t.uid !== task.uid &&
      !t.id.startsWith("pending-") &&
      !isTaskCompleted(t) &&
      taskParentUid(t) === null,
  );
  return parent ? [parent, ...rest] : rest;
}

/** The direct children of `parent` among `tasks`, in the order they come. */
export function subtasksOf(
  parent: Pick<Task, "uid" | "id" | "taskListId">,
  tasks: readonly Task[],
): Task[] {
  const uid = parent.uid;
  if (!uid) return [];
  return tasks.filter(
    (task) =>
      task.id !== parent.id && task.taskListId === parent.taskListId && taskParentUid(task) === uid,
  );
}

/**
 * Done / total per parent task id, over every loaded task: a parent row counts
 * all of its children, also the ones a filter hides.
 */
export function subtaskProgressByParentId(
  tasks: readonly Task[],
): ReadonlyMap<string, SubtaskProgress> {
  // A child links to a parent in its own list only.
  const parentIdByKey = new Map<string, string>();
  for (const task of tasks) {
    const key = listUidKey(task.taskListId, task.uid ?? undefined);
    if (task.uid && !parentIdByKey.has(key)) parentIdByKey.set(key, task.id);
  }
  const progress = new Map<string, SubtaskProgress>();
  for (const task of tasks) {
    const parentUid = taskParentUid(task);
    const parentId = parentUid
      ? parentIdByKey.get(listUidKey(task.taskListId, parentUid))
      : undefined;
    if (!parentId || parentId === task.id) continue;
    const entry = progress.get(parentId) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (isTaskCompleted(task)) entry.done += 1;
    progress.set(parentId, entry);
  }
  return progress;
}

/**
 * The rows of a list view without the subtasks whose parent is also a row: those
 * show in the parent's detail. A subtask whose parent is filtered out, searched
 * out or gone stays a row, so no task disappears.
 */
export function withoutNestedSubtasks(rows: readonly Task[]): Task[] {
  const rowsByKey = new Map<string, Task>();
  for (const task of rows) {
    const key = listUidKey(task.taskListId, task.uid ?? undefined);
    if (task.uid && !rowsByKey.has(key)) rowsByKey.set(key, task);
  }
  // Nested when the parent is a row and the chain of parents ends at a top-level
  // row. A loop from another app (A under B under A) never ends: its tasks stay rows.
  const nested = (task: Task): boolean => {
    const firstParent = taskParentUid(task);
    if (!firstParent || !rowsByKey.has(listUidKey(task.taskListId, firstParent))) return false;
    const seen = new Set<string>(task.uid ? [task.uid] : []);
    let uid: string | null = firstParent;
    while (uid && rowsByKey.has(listUidKey(task.taskListId, uid))) {
      if (seen.has(uid)) return false;
      seen.add(uid);
      uid = taskParentUid(rowsByKey.get(listUidKey(task.taskListId, uid))!);
    }
    return true;
  };
  return rows.filter((task) => !nested(task));
}

/**
 * The open task's subtask parts, worked out from every loaded task: the section
 * with its direct children, and (on a subtask) the link to its parent.
 */
export function taskSubtaskParts({
  task,
  allTasks,
  writable,
}: {
  task: Task;
  allTasks: readonly Task[];
  writable: boolean;
}): {
  subtasks: Task[];
  parent: Task | null;
  canAdd: boolean;
  addWaiting: boolean;
  /** Tasks the open one can be put under; empty when it cannot get a parent. */
  parentOptions: Task[];
} {
  const parentUid = taskParentUid(task);
  const parent = parentUid
    ? (allTasks.find(
        (t) => t.uid === parentUid && t.id !== task.id && t.taskListId === task.taskListId,
      ) ?? null)
    : null;
  return {
    subtasks: subtasksOf(task, allTasks),
    parent,
    // One level from here: a subtask gets no subtasks of its own (#1415 non-goal).
    canAdd: writable && parent === null && parentUid === null,
    addWaiting: task.id.startsWith("pending-"),
    parentOptions: writable && task.uid ? parentCandidates(task, allTasks) : [],
  };
}
