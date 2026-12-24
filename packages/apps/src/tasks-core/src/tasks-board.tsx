import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import type { SubtaskProgress } from "@/lib/models/task-subtasks";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import { boardColumns, type TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";
import { BOARD_CARD_DRAG_TYPE, TasksBoardCard } from "@/tasks-core/src/tasks-board-card";
import {
  BOARD_COLUMN_DROP_TYPE,
  TasksBoardColumn,
  type TasksBoardQuickAdd,
} from "@/tasks-core/src/tasks-board-column";
import { useBoardTouchDrag } from "@/tasks-core/src/use-board-touch-drag";
import "@/tasks-core/src/tasks-board.css";

export type TasksBoardProps = {
  tasks: Task[];
  taskLists: TaskList[];
  L: TasksUILabels;
  /** Done / total subtasks per parent task id (#1415), as on the list rows. */
  subtaskProgress?: ReadonlyMap<string, SubtaskProgress>;
  /** The task whose quick view is open. */
  selectedTaskId: string | null;
  /** Lists the viewer may write to; a card of any other list does not drag. */
  writableListIds: ReadonlySet<string>;
  isTouch: boolean;
  /** Must keep its identity across renders, or every card re-renders. */
  onOpenTask: (taskId: string, element: HTMLElement) => void;
  /** A card was dropped: in a column (another status, or the same one to sort), next to a card or last. */
  onMoveTask: (taskId: string, status: TaskWorkflowStatus, placement: TasksBoardPlacement) => void;
  /** The statuses that get a column (the header filter); all four when omitted. */
  statuses?: ReadonlySet<TaskWorkflowStatus> | null;
  /** Whether cards can be put between others; off, a drop only picks the column. */
  sortable?: boolean;
  /** The quick add field every column ends in. */
  quickAdd?: TasksBoardQuickAdd;
  /** Rendered after the columns: the popover and side panel hang off the board. */
  children?: ReactNode;
};

/**
 * The tasks by status, one scrolling column each. Dragging a card to another column
 * changes its status; everything else (editing, the full task) is the quick view and
 * side panel the board opens.
 */
export function TasksBoard({
  tasks,
  taskLists,
  L,
  subtaskProgress,
  selectedTaskId,
  writableListIds,
  isTouch,
  onOpenTask,
  onMoveTask,
  statuses = null,
  sortable = true,
  quickAdd,
  children,
}: TasksBoardProps) {
  const columns = useMemo(() => boardColumns(tasks, statuses), [tasks, statuses]);
  const listById = useMemo(() => new Map(taskLists.map((list) => [list.id, list])), [taskLists]);

  const onMoveRef = useLatestRef(onMoveTask);
  useEffect(
    () =>
      monitorForElements({
        canMonitor: ({ source }) => source.data.type === BOARD_CARD_DRAG_TYPE,
        onDrop: ({ source, location }) => {
          // The column under the pointer says the slot (before a card, or last).
          const target = location.current.dropTargets.find(
            (item) => item.data.type === BOARD_COLUMN_DROP_TYPE,
          );
          if (!target) return;
          onMoveRef.current(
            String(source.data.taskId),
            target.data.status as TaskWorkflowStatus,
            (target.data.placement as TasksBoardPlacement) ?? null,
          );
        },
      }),
    [onMoveRef],
  );

  const boardRef = useRef<HTMLDivElement | null>(null);
  const canDragTask = useCallback(
    (taskId: string) => {
      const task = tasks.find((item) => item.id === taskId);
      return task != null && writableListIds.has(task.taskListId);
    },
    [tasks, writableListIds],
  );
  useBoardTouchDrag({
    boardRef,
    enabled: isTouch,
    canDrag: canDragTask,
    onDrop: (taskId, status, placement) => onMoveRef.current(taskId, status, placement),
  });

  return (
    <div ref={boardRef} className="tasks-board" role="group">
      {columns.map((column) => (
        <TasksBoardColumn
          key={column.status}
          status={column.status}
          tasks={column.tasks}
          L={L}
          canDrop={!isTouch}
          sortable={sortable}
          quickAdd={quickAdd}
        >
          {column.tasks.map((task) => (
            <TasksBoardCard
              key={task.id}
              task={task}
              L={L}
              taskList={listById.get(task.taskListId)}
              taskLists={taskLists}
              subtasks={subtaskProgress?.get(task.id)}
              selected={task.id === selectedTaskId}
              canDrag={!isTouch && writableListIds.has(task.taskListId)}
              onOpen={onOpenTask}
            />
          ))}
        </TasksBoardColumn>
      ))}
      {children}
    </div>
  );
}

/** A ref that always holds the latest value, for callbacks a long-lived listener calls. */
function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
