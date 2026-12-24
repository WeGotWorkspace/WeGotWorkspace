import { useCallback } from "react";
import type { Task, TaskPatch } from "@/lib/models/tasks-types";
import { canWriteTaskList } from "@/lib/models/task-lists";
import type { TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";
import { orderWrites, sortColumnTasks } from "@/tasks-core/src/tasks-board-order";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import { workflowStatusLabel } from "@/tasks-core/src/tasks-workflow-status";
import type { TasksListState } from "@/tasks-core/src/use-tasks-list";
import type { TasksShellState } from "@/tasks-core/src/use-tasks-shell";

export type TaskWriteArgs = {
  shell: TasksShellState;
  queueMutation: TasksListState["queueMutation"];
  patchTaskInOrder: (
    taskId: string,
    patch: TaskPatch,
    opts?: { signal?: AbortSignal; shown?: Partial<Task> },
  ) => Promise<unknown>;
};

/**
 * The board's drop: a card to a column (its status) and a place in it (its sortOrder),
 * one undoable write on each task's save chain. Usually only the dropped card is
 * written; a column with no room between two cards is numbered once. The column is the dropped
 * card's own list: a sortable board shows one list, and other lists are never renumbered.
 */
export function useBoardTaskMove({ shell, queueMutation, patchTaskInOrder }: TaskWriteArgs) {
  const { L, operations, tasks, taskLists, setTasks } = shell;
  return useCallback(
    (
      taskId: string,
      status: NonNullable<Task["workflowStatus"]>,
      /** Undefined: only the column (status) changes; no place is written. */
      placement: TasksBoardPlacement | undefined,
    ) => {
      if (!operations) return;
      const task = tasks.find((item) => item.id === taskId);
      if (!task || !canWriteTaskList(taskLists.find((list) => list.id === task.taskListId))) return;
      const writable = (item: Task) =>
        canWriteTaskList(taskLists.find((list) => list.id === item.taskListId));
      const column = sortColumnTasks(
        tasks.filter(
          (item) =>
            item.taskListId === task.taskListId &&
            (item.workflowStatus ?? "needs-action") === status,
        ),
      );
      const writes = (placement === undefined ? [] : orderWrites(column, taskId, placement)).filter(
        (write) => writable(tasks.find((item) => item.id === write.taskId) ?? task),
      );
      const previousStatus = task.workflowStatus ?? "needs-action";
      const statusChanged = previousStatus !== status;
      if (!statusChanged && writes.length === 0) return;

      type Change = { taskId: string; before: TaskPatch; after: TaskPatch };
      const changes = new Map<string, Change>();
      for (const write of writes) {
        const item = tasks.find((candidate) => candidate.id === write.taskId);
        changes.set(write.taskId, {
          taskId: write.taskId,
          before: { sortOrder: item?.sortOrder ?? 0 },
          after: { sortOrder: write.sortOrder },
        });
      }
      if (statusChanged) {
        const existing = changes.get(taskId);
        changes.set(taskId, {
          taskId,
          before: { ...existing?.before, workflowStatus: previousStatus },
          after: { ...existing?.after, workflowStatus: status },
        });
      }

      const show = (key: "before" | "after") =>
        setTasks((prev) =>
          prev.map((item) => {
            const change = changes.get(item.id);
            return change ? { ...item, ...(change[key] as Partial<Task>) } : item;
          }),
        );
      show("after");
      const write = (taskIdToWrite: string, key: "before" | "after", signal?: AbortSignal) => {
        const patch = changes.get(taskIdToWrite)![key];
        return patchTaskInOrder(taskIdToWrite, patch, { signal, shown: patch as Partial<Task> });
      };

      queueMutation({
        key: `tasks:board-move:${taskId}`,
        toastMessage: statusChanged
          ? L.toastTaskStatusChanged(workflowStatusLabel(status as TaskWorkflowStatus, L))
          : L.toastTaskReordered,
        async execute(signal: AbortSignal, markCompleted: (id: string) => void) {
          for (const id of changes.keys()) {
            await write(id, "after", signal);
            markCompleted(id);
          }
        },
        async revert(completed) {
          for (const id of changes.keys()) {
            if (completed && !completed.has(id)) continue;
            await write(id, "before");
          }
        },
        undo: () => show("before"),
        undoToastMessage: L.toastStatusUndone,
      });
    },
    [L, operations, patchTaskInOrder, queueMutation, setTasks, taskLists, tasks],
  );
}
