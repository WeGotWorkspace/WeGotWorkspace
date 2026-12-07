import type { Task } from "@/lib/models/tasks-types";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";

/** The columns every board has, left to right. */
export const BOARD_STATUSES: readonly TaskWorkflowStatus[] = [
  "needs-action",
  "in-process",
  "completed",
];

export type TasksBoardColumnData = { status: TaskWorkflowStatus; tasks: Task[] };

function taskStatus(task: Task): TaskWorkflowStatus {
  return (task.workflowStatus ?? "needs-action") as TaskWorkflowStatus;
}

/**
 * One column per status, in the order the tasks arrive. A Cancelled column joins
 * only while a task has that status, so most boards keep three columns.
 */
export function boardColumns(tasks: readonly Task[]): TasksBoardColumnData[] {
  const statuses: TaskWorkflowStatus[] = tasks.some((task) => taskStatus(task) === "cancelled")
    ? [...BOARD_STATUSES, "cancelled"]
    : [...BOARD_STATUSES];
  return statuses.map((status) => ({
    status,
    tasks: tasks.filter((task) => taskStatus(task) === status),
  }));
}

/** Where a dropped card lands: next to another card, or (none) at the end of the column. */
export type TasksBoardPlacement = { targetTaskId: string; edge: "top" | "bottom" } | null;

/**
 * The tasks with one moved to a status and a place in it: before or after the card it
 * was dropped on, else last. A column keeps the order of the array, so this is also the
 * sort within a column. The same array when nothing changes.
 */
export function placeTask(
  tasks: readonly Task[],
  taskId: string,
  status: TaskWorkflowStatus,
  placement: TasksBoardPlacement,
): readonly Task[] {
  const task = tasks.find((item) => item.id === taskId);
  if (!task || placement?.targetTaskId === taskId) return tasks;
  const moved: Task = taskStatus(task) === status ? task : { ...task, workflowStatus: status };
  const rest = tasks.filter((item) => item.id !== taskId);
  let at = -1;
  if (placement) {
    const targetIndex = rest.findIndex((item) => item.id === placement.targetTaskId);
    if (targetIndex >= 0) at = placement.edge === "top" ? targetIndex : targetIndex + 1;
  }
  if (at < 0) {
    // Last in its column: right after the column's final card.
    const last = rest.map((item) => taskStatus(item) === status).lastIndexOf(true);
    at = last < 0 ? rest.length : last + 1;
  }
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
  return next.every((item, index) => item === tasks[index]) ? tasks : next;
}
