import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { Task } from "@/lib/models/tasks-types";
import type { TasksUILabels } from "@/tasks-core/src/tasks-labels";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";
import { workflowStatusLabel } from "@/tasks-core/src/tasks-workflow-status";
import { TasksQuickAdd } from "@/tasks-core/src/tasks-list-panel";
import { dropPlacementAt } from "@/tasks-core/src/tasks-board-drop";
import { BOARD_CARD_DRAG_TYPE } from "@/tasks-core/src/tasks-board-card";
import { BOARD_TOUCH_EVENT, type BoardTouchDetail } from "@/tasks-core/src/use-board-touch-drag";
import "@/tasks-core/src/tasks-board.css";

/** What a column carries as a drop target. */
export const BOARD_COLUMN_DROP_TYPE = "tasks-board-column";

/** The quick add a column ends in: the list view's field, adding to this column's status. */
export type TasksBoardQuickAdd = {
  onAdd: (status: TaskWorkflowStatus, title: string) => void;
  /** Lists the new task can go to (the menu at the end of the field). */
  lists?: readonly { id: string; name: string; color?: string | null }[];
  listId?: string;
  onListChange?: (listId: string) => void;
};

export type TasksBoardColumnProps = {
  status: TaskWorkflowStatus;
  tasks: Task[];
  L: TasksUILabels;
  /** Whether a drop here can change a task's status. */
  canDrop: boolean;
  /** Whether the drop line follows the pointer between cards; off, a drop always lands last. */
  sortable?: boolean;
  /** The quick add field under the cards; without it the column has none. */
  quickAdd?: TasksBoardQuickAdd;
  /** The cards, already rendered. */
  children: ReactNode;
};

/** A status column: its name and count, a card list, and the drop target for dragged cards. */
export const TasksBoardColumn = memo(function TasksBoardColumn({
  status,
  tasks,
  L,
  canDrop,
  sortable = true,
  quickAdd,
  children,
}: TasksBoardColumnProps) {
  const ref = useRef<HTMLElement | null>(null);
  const quickAddRef = useRef<HTMLInputElement | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);
  // Where the drop line sits while a card is dragged over the column (px in the card list).
  const [lineTop, setLineTop] = useState<number | null>(null);

  /** The slot under the pointer among the cards the dragged one is not. */
  const slotAt = useCallback(
    (clientY: number, draggedId: string) => {
      const list = cardsRef.current;
      if (!list) return null;
      const listTop = list.getBoundingClientRect().top - list.scrollTop;
      const boxes = Array.from(list.querySelectorAll<HTMLElement>("[data-task-id]"))
        .filter((card) => card.dataset.taskId !== draggedId)
        .map((card) => {
          const rect = card.getBoundingClientRect();
          return {
            id: card.dataset.taskId!,
            top: rect.top - listTop,
            bottom: rect.bottom - listTop,
          };
        });
      const result = dropPlacementAt(
        boxes,
        sortable ? clientY - listTop : Number.POSITIVE_INFINITY,
      );
      // An empty column draws it where the first card would start; never so near the top
      // that the list's own clip cuts the line in half.
      return { ...result, lineY: Math.max(result.lineY ?? 6, 3) };
    },
    [sortable],
  );

  // A finger drag (`use-board-touch-drag`): the board tells the column where the finger is.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onTouch = (event: Event) => {
      const detail = (event as CustomEvent<BoardTouchDetail>).detail;
      if (detail.phase === "leave") {
        setLineTop(null);
        return;
      }
      const slot = slotAt(detail.y, detail.taskId);
      if (detail.phase === "over") setLineTop(slot?.lineY ?? null);
      else detail.result = { status, placement: slot?.placement ?? null };
    };
    element.addEventListener(BOARD_TOUCH_EVENT, onTouch);
    return () => element.removeEventListener(BOARD_TOUCH_EVENT, onTouch);
  }, [slotAt, status]);

  useEffect(() => {
    const element = ref.current;
    if (!element || !canDrop) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => source.data.type === BOARD_CARD_DRAG_TYPE,
      getData: ({ input, source }) => ({
        type: BOARD_COLUMN_DROP_TYPE,
        status,
        placement: slotAt(input.clientY, String(source.data.taskId))?.placement ?? null,
      }),
      onDragEnter: ({ location, source }) =>
        setLineTop(
          slotAt(location.current.input.clientY, String(source.data.taskId))?.lineY ?? null,
        ),
      onDrag: ({ location, source }) =>
        setLineTop(
          slotAt(location.current.input.clientY, String(source.data.taskId))?.lineY ?? null,
        ),
      onDragLeave: () => setLineTop(null),
      onDrop: () => setLineTop(null),
    });
  }, [canDrop, slotAt, status]);

  const name = workflowStatusLabel(status, L);
  return (
    <section ref={ref} className="tasks-board-column" data-status={status} aria-label={name}>
      <h3 className="tasks-board-column__header">
        <span>{name}</span>
        <span className="tasks-board-column__count">{tasks.length}</span>
      </h3>
      <div ref={cardsRef} className="tasks-board-column__cards">
        {children}
        {lineTop != null ? (
          <div className="tasks-board-column__drop-line" style={{ top: lineTop }} aria-hidden />
        ) : null}
        {quickAdd ? (
          <TasksQuickAdd
            L={L}
            disabled={false}
            inputRef={quickAddRef}
            onAdd={(title) => quickAdd.onAdd(status, title)}
            lists={quickAdd.lists}
            listId={quickAdd.listId}
            onListChange={quickAdd.onListChange}
          />
        ) : null}
      </div>
    </section>
  );
});
