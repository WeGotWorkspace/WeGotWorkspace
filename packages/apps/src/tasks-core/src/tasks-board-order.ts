import type { Task } from "@/lib/models/tasks-types";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import type { TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";

/** The gap between neighbouring places: a drop between two cards takes the middle. */
export const SORT_ORDER_STEP = 1024;

/** A task with a stored place has a sortOrder above 0 (0 is "none", the server's default). */
const placed = (task: Task) => (task.sortOrder ?? 0) > 0;

/**
 * A column's cards in board order: the ones with a stored place first (lowest first),
 * then the ones without, in the order they arrive. Stable, so ties keep arrival order.
 */
export function sortColumnTasks(tasks: readonly Task[]): Task[] {
  const withPlace = tasks.filter(placed).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  return [...withPlace, ...tasks.filter((task) => !placed(task))];
}

export type TaskOrderWrite = { taskId: string; sortOrder: number };

/**
 * The writes a drop needs. `column` is the target column's cards in board order (the
 * dragged one may be among them); the card lands before or after the one named by
 * `placement`, else last. Usually one write: the dragged card takes the middle of its
 * new neighbours. When there is no room (neighbours side by side) or a neighbour has no
 * stored place yet, the whole column is numbered once, writing only the cards whose
 * number changes. Empty when the card is already where it is dropped.
 */
export function orderWrites(
  column: readonly Task[],
  movedId: string,
  placement: TasksBoardPlacement,
): TaskOrderWrite[] {
  if (placement?.targetTaskId === movedId) return [];
  const moved = column.find((task) => task.id === movedId);
  const rest = column.filter((task) => task.id !== movedId);
  let at = rest.length;
  if (placement && placement.targetTaskId !== movedId) {
    const target = rest.findIndex((task) => task.id === placement.targetTaskId);
    if (target >= 0) at = placement.edge === "top" ? target : target + 1;
  }
  const alreadyThere =
    moved !== undefined && column.findIndex((task) => task.id === movedId) === at && placed(moved);
  if (alreadyThere) return [];

  const before = rest[at - 1];
  const after = rest[at];
  const single = singleValue(before, after);
  if (single !== null) return [{ taskId: movedId, sortOrder: single }];

  const ids = rest.map((task) => task.id);
  const ordered = [...ids.slice(0, at), movedId, ...ids.slice(at)];
  const byId = new Map(rest.map((task) => [task.id, task] as const));
  const writes: TaskOrderWrite[] = [];
  ordered.forEach((id, index) => {
    const sortOrder = (index + 1) * SORT_ORDER_STEP;
    if (id === movedId || (byId.get(id)?.sortOrder ?? 0) !== sortOrder) {
      writes.push({ taskId: id, sortOrder });
    }
  });
  return writes;
}

/** The place between two neighbours, or null when there is no whole number free there. */
function singleValue(before: Task | undefined, after: Task | undefined): number | null {
  const low = before ? (placed(before) ? before.sortOrder! : null) : 0;
  const high = after ? (placed(after) ? after.sortOrder! : null) : Number.POSITIVE_INFINITY;
  // A neighbour with no place yet: the column has to be numbered first.
  if (low === null) return null;
  if (high === null) return low + SORT_ORDER_STEP;
  if (high === Number.POSITIVE_INFINITY) return low + SORT_ORDER_STEP;
  const middle = Math.floor((low + high) / 2);
  return middle > low && middle < high ? middle : null;
}

/** A moved card's new status, kept apart from the tasks it passes. */
export type BoardMove = {
  taskId: string;
  status: TaskWorkflowStatus;
  writes: TaskOrderWrite[];
};
