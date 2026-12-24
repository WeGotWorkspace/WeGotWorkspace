import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOARD_TOUCH_EVENT,
  useBoardTouchDrag,
  type BoardTouchDetail,
} from "@/tasks-core/src/use-board-touch-drag";

function pointer(type: string, init: { id?: number; x?: number; y?: number; kind?: string }) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: init.id ?? 1,
    pointerType: init.kind ?? "touch",
    clientX: init.x ?? 0,
    clientY: init.y ?? 0,
  });
  return event;
}

describe("useBoardTouchDrag", () => {
  let board: HTMLDivElement;
  let card: HTMLDivElement;
  let column: HTMLDivElement;
  let phases: BoardTouchDetail["phase"][];
  const onDrop = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    onDrop.mockReset();
    phases = [];
    board = document.createElement("div");
    column = document.createElement("div");
    column.className = "tasks-board-column";
    card = document.createElement("div");
    card.dataset.taskId = "t1";
    column.appendChild(card);
    board.appendChild(column);
    document.body.appendChild(board);
    column.addEventListener(BOARD_TOUCH_EVENT, (event) => {
      const detail = (event as CustomEvent<BoardTouchDetail>).detail;
      phases.push(detail.phase);
      if (detail.phase === "resolve") {
        detail.result = { status: "completed", placement: { kind: "end" } } as never;
      }
    });
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [column],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    board.remove();
    document.body.querySelectorAll(".tasks-board-card--ghost").forEach((el) => el.remove());
  });

  const mount = (enabled = true, canDrag = () => true) =>
    renderHook(() => useBoardTouchDrag({ boardRef: { current: board }, enabled, canDrag, onDrop }));

  it("picks a card up after the hold, follows the finger and drops where it lifts", () => {
    mount();
    card.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
    vi.advanceTimersByTime(170);
    expect(card.getAttribute("data-touch-dragging")).toBe("true");
    expect(board.querySelector(".tasks-board-card--ghost")).not.toBeNull();
    window.dispatchEvent(pointer("pointermove", { x: 40, y: 50 }));
    window.dispatchEvent(pointer("pointerup", { x: 40, y: 50 }));
    expect(onDrop).toHaveBeenCalledWith("t1", "completed", { kind: "end" });
    expect(phases).toContain("over");
    expect(phases).toContain("resolve");
    expect(phases.at(-1)).toBe("leave");
    expect(card.hasAttribute("data-touch-dragging")).toBe(false);
    expect(board.querySelector(".tasks-board-card--ghost")).toBeNull();
  });

  it("treats a quick swipe as a scroll, not a drag", () => {
    mount();
    card.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
    window.dispatchEvent(pointer("pointermove", { x: 10, y: 40 }));
    vi.advanceTimersByTime(300);
    expect(card.hasAttribute("data-touch-dragging")).toBe(false);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("leaves a tap to the click", () => {
    mount();
    card.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
    window.dispatchEvent(pointer("pointerup", { x: 10, y: 10 }));
    vi.advanceTimersByTime(300);
    expect(card.hasAttribute("data-touch-dragging")).toBe(false);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("drops nothing when the gesture is cancelled", () => {
    mount();
    card.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
    vi.advanceTimersByTime(170);
    window.dispatchEvent(pointer("pointercancel", { x: 10, y: 10 }));
    expect(onDrop).not.toHaveBeenCalled();
    expect(board.querySelector(".tasks-board-card--ghost")).toBeNull();
  });

  const stays = (kind = "touch") => {
    card.dispatchEvent(pointer("pointerdown", { kind }));
    vi.advanceTimersByTime(300);
    expect(card.hasAttribute("data-touch-dragging")).toBe(false);
  };

  it("ignores cards that cannot drag", () => {
    mount(true, () => false);
    stays();
  });

  it("ignores the mouse", () => {
    mount();
    stays("mouse");
  });

  it("does nothing on a disabled board", () => {
    mount(false);
    stays();
  });

  it("scrolls the board sideways while the finger rests at its edge", () => {
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
      window.setTimeout(() => fn(0), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
    board.getBoundingClientRect = () => ({ left: 0, right: 300 }) as DOMRect;
    mount();
    card.dispatchEvent(pointer("pointerdown", { x: 295, y: 10 }));
    vi.advanceTimersByTime(170);
    vi.advanceTimersByTime(40);
    expect(board.scrollLeft).toBeGreaterThan(0);
    window.dispatchEvent(pointer("pointerup", { x: 295, y: 10 }));
    vi.unstubAllGlobals();
  });
});
