import type { Task } from "@/lib/models/tasks-types";
import { invertTagDelta, type TagDelta } from "@/lib/tags/tag-delta";
import { isValidNewTag, normalizeTag } from "@/lib/tags/tag-rules";

/** The sidebar and route key of a tag view. */
export function tagView(tag: string): string {
  return `tag:${tag}`;
}

/** The tag a `tag:` view filters on, or null for any other view. */
export function tagOfView(view: string): string | null {
  return view.startsWith("tag:") ? view.slice(4) : null;
}

/** Picking the tag of the view you are in goes back to All, as in Notes. */
export function nextTasksTagView(view: string, tag: string): string {
  const tagged = tagOfView(view);
  return tagged !== null && normalizeTag(tagged) === normalizeTag(tag) ? "state:all" : tagView(tag);
}

/**
 * The tags after a delta. Removing matches any case (a `Work` from another app goes with
 * `work`); adding skips a tag already there in any case and keeps the spelling given, so
 * an Undo puts back exactly what was removed.
 */
export function withTagDelta(tags: readonly string[], delta: TagDelta): string[] {
  const removed = new Set((delta.tagsRemove ?? []).map(normalizeTag));
  const next = tags.filter((tag) => !removed.has(normalizeTag(tag)));
  for (const tag of delta.tagsAdd ?? []) {
    if (!next.some((current) => normalizeTag(current) === normalizeTag(tag))) next.push(tag);
  }
  return next;
}

/** One task's part of a tag write: what to send, and what takes it back. */
export type TaskTagChange = { taskId: string; delta: TagDelta; inverse: TagDelta };

/** The change a delta makes to a task, or null when it changes nothing. */
export function taskTagChange(task: Task, delta: TagDelta): TaskTagChange | null {
  const before = task.categories ?? [];
  const after = withTagDelta(before, delta);
  const inverse = invertTagDelta(before, after);
  if (!inverse.tagsAdd && !inverse.tagsRemove) return null;
  return { taskId: task.id, delta, inverse };
}

export type TaskTagRenamePlan = {
  from: string;
  to: string;
  changes: TaskTagChange[];
  /** Tasks with the tag in lists you can only read: they keep it. */
  skippedCount: number;
};

/**
 * Renaming a tag on every task you can edit. A task that already has the new name only
 * loses the old one (the two merge). Null when the new name is not a valid tag; an
 * unchanged name or a tag no task has plans no change.
 */
export function planTaskTagRename(
  tasks: readonly Task[],
  rawFrom: string,
  rawTo: string,
  canEdit: (task: Task) => boolean,
): TaskTagRenamePlan | null {
  if (!isValidNewTag(rawTo)) return null;
  const from = normalizeTag(rawFrom);
  const to = normalizeTag(rawTo);
  const plan: TaskTagRenamePlan = { from, to, changes: [], skippedCount: 0 };
  if (from === to) return plan;
  const delta: TagDelta = { tagsRemove: [from], tagsAdd: [to] };
  for (const task of tasks) {
    if (!(task.categories ?? []).some((tag) => normalizeTag(tag) === from)) continue;
    if (!canEdit(task)) {
      plan.skippedCount += 1;
      continue;
    }
    const change = taskTagChange(task, delta);
    if (change) plan.changes.push(change);
  }
  return plan;
}
