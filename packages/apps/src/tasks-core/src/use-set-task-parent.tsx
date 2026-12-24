import { useCallback } from "react";
import type { Task, TaskPatch } from "@/lib/models/tasks-types";
import { canWriteTaskList } from "@/lib/models/task-lists";
import { taskListTitle } from "@/lib/models/task-fields";
import { taskParentUid, withParentUid } from "@/lib/models/task-subtasks";
import type { TasksListState } from "@/tasks-core/src/use-tasks-list";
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

/**
 * Puts a task under another task of its list, or takes it out (`null`) (#1415): one
 * undoable write of its `relatedTo`, on the task's save chain. Other relations stay.
 */
export function useSetTaskParent({ shell, queueMutation, patchTaskInOrder }: Args) {
  const { L, operations, tasks, taskLists, setTasks } = shell;
  return useCallback(
    (taskId: string, parentUid: string | null) => {
      if (!operations) return;
      const task = tasks.find((item) => item.id === taskId);
      if (!task || !canWriteTaskList(taskLists.find((list) => list.id === task.taskListId))) return;
      if (taskParentUid(task) === parentUid) return;
      const before: TaskPatch = { relatedTo: task.relatedTo ?? null };
      const after: TaskPatch = { relatedTo: withParentUid(task, parentUid) };
      const parent = parentUid
        ? tasks.find((item) => item.uid === parentUid && item.taskListId === task.taskListId)
        : undefined;

      const show = (patch: TaskPatch) =>
        setTasks((prev) =>
          prev.map((item) =>
            item.id === taskId ? { ...item, ...(patch as Partial<Task>) } : item,
          ),
        );
      const write = (patch: TaskPatch, signal?: AbortSignal) =>
        patchTaskInOrder(taskId, patch, { signal, shown: patch as Partial<Task> });

      show(after);
      queueMutation({
        key: `tasks:set-parent:${taskId}`,
        toastMessage: parent
          ? L.toastSubtaskParentSet(taskListTitle(parent, L.untitledTask))
          : L.toastSubtaskParentCleared,
        async execute(signal: AbortSignal, markCompleted: (id: string) => void) {
          await write(after, signal);
          markCompleted(taskId);
        },
        async revert(completed) {
          if (completed && !completed.has(taskId)) return;
          await write(before);
        },
        undo: () => show(before),
        undoToastMessage: L.toastSubtaskParentUndone,
      });
    },
    [L, operations, patchTaskInOrder, queueMutation, setTasks, taskLists, tasks],
  );
}
