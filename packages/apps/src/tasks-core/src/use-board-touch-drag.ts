import { useEffect, useRef, type RefObject } from "react";
import type { TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";
import type { TaskWorkflowStatus } from "@/tasks-core/src/tasks-task-utils";

/** The event the board sends a column while a finger drags a card over it. */
export const BOARD_TOUCH_EVENT = "tasks-board-touch";

export type BoardTouchDetail = {
  phase: "over" | "leave" | "resolve";
  taskId: string;
  /** Finger height, viewport px. */
  y: number;
  /** Filled by the column on `resolve`: where the card would land. */
  result?: { status: TaskWorkflowStatus; placement: TasksBoardPlacement };
};

/** Calendar's touch drag: hold 160 ms to pick up; moving 10 px first is a scroll. */
const ACTIVATE_MS = 160;
const CANCEL_PX = 10;
/** Within this of the board's edge the board scrolls sideways. */
const EDGE_PX = 56;
const SCROLL_STEP_PX = 14;

type Pending = {
  pointerId: number;
  startX: number;
  startY: number;
  card: HTMLElement;
  taskId: string;
  timer: number;
};

/**
 * Drag a board card with a finger, the way Calendar drags an event on touch: native drag
 * does not run on touch, so a hold picks the card up (a copy follows the finger), the
 * column under it draws the drop line, the board scrolls at its edges, and lifting drops
 * it. A quick swipe stays a scroll and a tap an open.
 */
export function useBoardTouchDrag({
  boardRef,
  enabled,
  canDrag,
  onDrop,
}: {
  boardRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  canDrag: (taskId: string) => boolean;
  onDrop: (taskId: string, status: TaskWorkflowStatus, placement: TasksBoardPlacement) => void;
}) {
  const canDragRef = useRef(canDrag);
  canDragRef.current = canDrag;
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    const board = boardRef.current;
    if (!board || !enabled) return;

    let pending: Pending | null = null;
    let active: {
      pointerId: number;
      taskId: string;
      card: HTMLElement;
      ghost: HTMLElement;
      offsetX: number;
      offsetY: number;
      x: number;
      y: number;
      column: HTMLElement | null;
      frame: number;
      snap: string;
    } | null = null;

    const send = (column: HTMLElement, detail: BoardTouchDetail) =>
      column.dispatchEvent(new CustomEvent(BOARD_TOUCH_EVENT, { detail }));

    /** Blocks the browser's own scroll once a card is picked up. */
    const blockScroll = (event: TouchEvent) => {
      if (active && event.cancelable) event.preventDefault();
    };

    const swallowNextClick = () => {
      const stop = (event: Event) => {
        event.stopPropagation();
        event.preventDefault();
      };
      window.addEventListener("click", stop, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", stop, true), 400);
    };

    const updateTarget = () => {
      if (!active) return;
      const { x, y, ghost, offsetX, offsetY, taskId } = active;
      ghost.style.left = `${x - offsetX}px`;
      ghost.style.top = `${y - offsetY}px`;
      const column =
        document
          .elementsFromPoint(x, y)
          .find((el): el is HTMLElement => el.classList.contains("tasks-board-column")) ?? null;
      if (column !== active.column) {
        if (active.column) send(active.column, { phase: "leave", taskId, y });
        active.column = column;
      }
      if (column) send(column, { phase: "over", taskId, y });
    };

    /** Scrolls the board sideways while the finger rests near its edge. */
    const autoScroll = () => {
      if (!active) return;
      const rect = board.getBoundingClientRect();
      if (active.x < rect.left + EDGE_PX) board.scrollLeft -= SCROLL_STEP_PX;
      else if (active.x > rect.right - EDGE_PX) board.scrollLeft += SCROLL_STEP_PX;
      updateTarget();
      active.frame = requestAnimationFrame(autoScroll);
    };

    const stopListening = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("touchmove", blockScroll, true);
    };

    const finish = (drop: boolean) => {
      if (pending) {
        window.clearTimeout(pending.timer);
        pending = null;
      }
      const current = active;
      active = null;
      stopListening();
      if (!current) return;
      cancelAnimationFrame(current.frame);
      if (drop && current.column) {
        const detail: BoardTouchDetail = {
          phase: "resolve",
          taskId: current.taskId,
          y: current.y,
        };
        send(current.column, detail);
        if (detail.result) {
          onDropRef.current(current.taskId, detail.result.status, detail.result.placement);
        }
      }
      if (current.column) {
        send(current.column, { phase: "leave", taskId: current.taskId, y: current.y });
      }
      current.ghost.remove();
      current.card.removeAttribute("data-touch-dragging");
      board.style.scrollSnapType = current.snap;
      swallowNextClick();
    };

    const activate = () => {
      const p = pending;
      pending = null;
      if (!p) return;
      const rect = p.card.getBoundingClientRect();
      const ghost = p.card.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-task-id");
      ghost.removeAttribute("data-selected");
      ghost.classList.add("tasks-board-card--ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      ghost.setAttribute("aria-hidden", "true");
      board.appendChild(ghost);
      p.card.setAttribute("data-touch-dragging", "true");
      const snap = board.style.scrollSnapType;
      // Snapping would fight the edge scroll.
      board.style.scrollSnapType = "none";
      active = {
        pointerId: p.pointerId,
        taskId: p.taskId,
        card: p.card,
        ghost,
        offsetX: p.startX - rect.left,
        offsetY: p.startY - rect.top,
        x: p.startX,
        y: p.startY,
        column: null,
        frame: requestAnimationFrame(autoScroll),
        snap,
      };
      window.addEventListener("touchmove", blockScroll, { capture: true, passive: false });
      navigator.vibrate?.(8);
      updateTarget();
    };

    function onMove(event: PointerEvent) {
      if (pending && event.pointerId === pending.pointerId) {
        const distance = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
        if (distance >= CANCEL_PX) finish(false);
        return;
      }
      if (active && event.pointerId === active.pointerId) {
        active.x = event.clientX;
        active.y = event.clientY;
        updateTarget();
      }
    }

    function onUp(event: PointerEvent) {
      if (pending && event.pointerId === pending.pointerId) {
        // A tap: let the click open the card.
        finish(false);
        return;
      }
      if (active && event.pointerId === active.pointerId) finish(true);
    }

    function onCancel(event: PointerEvent) {
      if (event.pointerId === (pending ?? active)?.pointerId) finish(false);
    }

    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || pending || active) return;
      const card = (event.target as HTMLElement).closest<HTMLElement>("[data-task-id]");
      const taskId = card?.dataset.taskId;
      if (!card || !taskId || !canDragRef.current(taskId)) return;
      pending = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        card,
        taskId,
        timer: window.setTimeout(activate, ACTIVATE_MS),
      };
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onCancel, true);
    };

    board.addEventListener("pointerdown", onDown);
    return () => {
      board.removeEventListener("pointerdown", onDown);
      finish(false);
    };
  }, [boardRef, enabled]);
}
