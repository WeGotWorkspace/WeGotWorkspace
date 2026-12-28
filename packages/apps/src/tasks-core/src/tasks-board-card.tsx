import { forwardRef, memo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CircleCheck } from "lucide-react";
import { draggable } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { cn } from "@/lib/utils";
import type { Task, TaskList } from "@/lib/models/tasks-types";
import type { SubtaskProgress } from "@/lib/models/task-subtasks";
import { isTaskCompleted, taskListTitle } from "@/lib/models/task-fields";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import { TasksListRowMarks, TasksListRowMeta } from "@/tasks-core/src/tasks-list-row";
import { TagGroup } from "@/tag/src/tag";
import "@/tasks-core/src/tasks-board.css";

/** What a dragged card carries; the board's drop handler reads it back. */
export const BOARD_CARD_DRAG_TYPE = "tasks-board-card";

export type TasksBoardCardProps = {
  task: Task;
  L: TasksUILabels;
  taskList: TaskList | undefined;
  taskLists: TaskList[];
  /** Done / total of the task's subtasks, when it has any (#1415). */
  subtasks?: SubtaskProgress;
  /** The card whose quick view is open. */
  selected: boolean;
  /** Drag needs a mouse and a writable list; phones change the status in the task instead. */
  canDrag: boolean;
  /** Must keep its identity across renders, or every card re-renders. */
  onOpen: (taskId: string, element: HTMLElement) => void;
};

/**
 * One task on the board. The list row's meta and marks, on a card that drags (Pragmatic
 * drag and drop: the browser's own drag, no per-move React work) and opens the
 * quick view on click, Enter or Space. Its tags show as chips at the bottom right, before the marks, view only
 * (list rows show none, as in Notes); they are edited in the quick view.
 */
export const TasksBoardCard = memo(
  forwardRef<HTMLDivElement, TasksBoardCardProps>(function TasksBoardCard(
    { task, L, taskList, taskLists, subtasks, selected, canDrag, onOpen },
    forwardedRef,
  ) {
    const ref = useRef<HTMLDivElement | null>(null);
    const completed = isTaskCompleted(task);
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
      const element = ref.current;
      if (!element || !canDrag) return;
      return draggable({
        element,
        getInitialData: () => ({ type: BOARD_CARD_DRAG_TYPE, taskId: task.id }),
        onDragStart: () => setDragging(true),
        onDrop: () => setDragging(false),
      });
    }, [canDrag, task.id]);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onOpen(task.id, event.currentTarget);
    };

    return (
      <div
        ref={(node) => {
          ref.current = node;
          if (typeof forwardedRef === "function") forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        }}
        role="button"
        tabIndex={0}
        className={cn("tasks-board-card", completed && "tasks-board-card--done")}
        data-task-id={task.id}
        data-selected={selected ? "true" : undefined}
        data-dragging={dragging ? "true" : undefined}
        onClick={(event) => onOpen(task.id, event.currentTarget)}
        onKeyDown={onKeyDown}
      >
        <span className="tasks-board-card__title">
          {completed ? <CircleCheck className="tasks-board-card__done-mark" aria-hidden /> : null}
          {taskListTitle(task, "") || L.untitledTask}
        </span>
        <div className="tasks-board-card__foot">
          <TasksListRowMeta
            task={task}
            L={L}
            taskList={taskList}
            taskLists={taskLists}
            subtasks={subtasks}
            hideStatus
          />
          <span className="tasks-board-card__end">
            {task.categories && task.categories.length > 0 ? (
              <TagGroup tags={task.categories} readonly className="tasks-board-card__tags" />
            ) : null}
            <TasksListRowMarks task={task} L={L} hideEmptyPriority />
          </span>
        </div>
      </div>
    );
  }),
);
