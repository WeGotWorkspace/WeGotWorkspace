import { useCallback, useMemo, useRef } from "react";
import { Tag } from "lucide-react";
import type { Task, TaskPatch } from "@/lib/models/tasks-types";
import { canWriteTaskList } from "@/lib/models/task-lists";
import type { TagDelta } from "@/lib/tags/tag-delta";
import { normalizeTag, tagToggle } from "@/lib/tags/tag-rules";
import { collectTaskTags } from "@/tasks-core/src/tasks-task-utils";
import {
  planTaskTagRename,
  tagOfView,
  tagView,
  taskTagChange,
  withTagDelta,
  type TaskTagChange,
} from "@/tasks-core/src/tasks-tags";
import type { TasksListState } from "@/tasks-core/src/use-tasks-list";
import { tasksInProjectLists } from "@/tasks-core/src/use-tasks-project-scope";
import type { TasksShellState } from "@/tasks-core/src/use-tasks-shell";

type Args = {
  shell: TasksShellState;
  queueMutation: TasksListState["queueMutation"];
  patchTaskInOrder: (
    taskId: string,
    patch: TaskPatch,
    opts?: { signal?: AbortSignal; shown?: Partial<Task> },
  ) => Promise<unknown>;
};

const TAG_ICON = <Tag className="size-4" />;

/**
 * Tags on tasks (#2935), as in Notes: one tag on the open task, tasks dropped on a tag,
 * and a tag renamed everywhere. Each is one undoable write. The task patch carries the
 * whole `categories` list (VTODO CATEGORIES), sent on the task's own save chain so it never
 * races a save of the same task, and computed from the task as it is when it is sent.
 */
export function useTasksTags({ shell, queueMutation, patchTaskInOrder }: Args) {
  const { L, tasks, setTasks, taskLists, projectLists, operations, view, selectView } = shell;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  /** The tags in use in the lists shown (a selected Project offers only its own). */
  const tagsInUse = useMemo(
    () => collectTaskTags(tasksInProjectLists(tasks, projectLists)),
    [projectLists, tasks],
  );

  const canEditTags = useCallback(
    (task: Task) =>
      Boolean(operations) &&
      canWriteTaskList(taskLists.find((list) => list.id === task.taskListId)),
    [operations, taskLists],
  );

  /** Shows a delta on each task and returns the categories each one now has. */
  const show = useCallback(
    (changes: readonly TaskTagChange[], pick: (change: TaskTagChange) => TagDelta) => {
      const byId = new Map(changes.map((change) => [change.taskId, pick(change)] as const));
      const apply = (task: Task) => {
        const delta = byId.get(task.id);
        return delta ? { ...task, categories: withTagDelta(task.categories ?? [], delta) } : task;
      };
      tasksRef.current = tasksRef.current.map(apply);
      setTasks((prev) => prev.map(apply));
    },
    [setTasks],
  );

  /** Sends a delta to each task, from the tags it has when its turn on the chain comes. */
  const send = useCallback(
    async (
      changes: readonly TaskTagChange[],
      pick: (change: TaskTagChange) => TagDelta,
      signal?: AbortSignal,
      markCompleted?: (taskId: string) => void,
    ) => {
      for (const change of changes) {
        const task = tasksRef.current.find((item) => item.id === change.taskId);
        const categories = withTagDelta(task?.categories ?? [], pick(change));
        await patchTaskInOrder(change.taskId, { categories }, { signal, shown: { categories } });
        markCompleted?.(change.taskId);
      }
    },
    [patchTaskInOrder],
  );

  const queueTagWrite = useCallback(
    (
      key: string,
      changes: TaskTagChange[],
      messages: { toast: string; undone: string },
      after?: { undo?: () => void },
    ) => {
      if (changes.length === 0) return;
      const forward = (change: TaskTagChange) => change.delta;
      const back = (change: TaskTagChange) => change.inverse;
      show(changes, forward);
      queueMutation({
        key,
        toastMessage: messages.toast,
        icon: TAG_ICON,
        execute: (signal, markCompleted) => send(changes, forward, signal, markCompleted),
        revert: (completed) =>
          send(
            completed ? changes.filter((change) => completed.has(change.taskId)) : changes,
            back,
          ),
        undo: () => {
          show(changes, back);
          after?.undo?.();
        },
        undoToastMessage: messages.undone,
      });
    },
    [queueMutation, send, show],
  );

  /** Adds (`add`) or toggles one tag on one task, from its editor or chip. */
  const toggleTaskTag = useCallback(
    (taskId: string, rawTag: string, mode: "toggle" | "add" = "toggle") => {
      const task = tasksRef.current.find((item) => item.id === taskId);
      if (!task || !canEditTags(task)) return;
      const toggled = tagToggle(task.categories ?? [], rawTag, mode);
      if (!toggled) return;
      const delta = toggled.added ? { tagsAdd: [toggled.label] } : { tagsRemove: [rawTag.trim()] };
      const change = taskTagChange(task, delta);
      if (!change) return;
      queueTagWrite(`tasks:tag:${taskId}:${normalizeTag(toggled.label)}`, [change], {
        toast: toggled.added ? L.toastTagAdded(toggled.label) : L.toastTagRemoved(toggled.label),
        undone: toggled.added ? L.toastTagUndone : L.toastTagRemovalUndone,
      });
    },
    [L, canEditTags, queueTagWrite],
  );

  const addTaskTag = useCallback(
    (taskId: string, tag: string) => toggleTaskTag(taskId, tag, "add"),
    [toggleTaskTag],
  );
  const removeTaskTag = useCallback(
    (taskId: string, tag: string) => toggleTaskTag(taskId, tag, "toggle"),
    [toggleTaskTag],
  );

  /** Tasks dropped on a tag in the sidebar get it; tasks you cannot edit are left alone. */
  const tagTasks = useCallback(
    (ids: readonly string[], rawTag: string) => {
      const tag = normalizeTag(rawTag);
      const changes = tasksRef.current
        .filter((task) => ids.includes(task.id) && canEditTags(task))
        .map((task) => taskTagChange(task, { tagsAdd: [tag] }))
        .filter((change): change is TaskTagChange => change !== null);
      queueTagWrite(`tasks:tag-drop:${tag}:${[...ids].sort().join(",")}`, changes, {
        toast: L.toastTasksTagged(changes.length, tag),
        undone: L.toastTagUndone,
      });
    },
    [L, canEditTags, queueTagWrite],
  );

  /** Renames a tag on every task you can edit; the tag view follows the new name. */
  const renameTag = useCallback(
    (rawFrom: string, rawTo: string) => {
      const plan = planTaskTagRename(tasksRef.current, rawFrom, rawTo, canEditTags);
      if (!plan) {
        shell.showMutationError(L.tagRenameInvalidMessage);
        return;
      }
      if (plan.changes.length === 0) {
        if (plan.skippedCount > 0) shell.showMutationError(L.tagRenameReadOnlyMessage);
        return;
      }
      const viewed = tagOfView(view);
      const following = viewed !== null && normalizeTag(viewed) === plan.from;
      if (following) selectView(tagView(plan.to));
      queueTagWrite(
        `tasks:tag-rename:${plan.from}:${plan.to}`,
        plan.changes,
        {
          toast:
            plan.skippedCount > 0
              ? L.tagRenamedSomeSkipped(plan.to, plan.changes.length, plan.skippedCount)
              : L.tagRenamed(plan.to, plan.changes.length),
          undone: L.tagRenameUndone,
        },
        { undo: following ? () => selectView(tagView(plan.from)) : undefined },
      );
    },
    [L, canEditTags, queueTagWrite, selectView, shell, view],
  );

  return { tagsInUse, canEditTags, addTaskTag, removeTaskTag, tagTasks, renameTag };
}

export type TasksTagsState = ReturnType<typeof useTasksTags>;
