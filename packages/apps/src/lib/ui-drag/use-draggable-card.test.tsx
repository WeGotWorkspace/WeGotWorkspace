import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDraggableCard } from "./use-draggable-card";

function Card() {
  const card = useDraggableCard();
  return (
    <div ref={card.ref} data-testid="card" style={card.style}>
      <h2 data-testid="handle" {...card.handleProps}>
        Title
      </h2>
    </div>
  );
}

const rect = (left: number, top: number): DOMRect =>
  ({ left, top, right: left + 200, bottom: top + 100, width: 200, height: 100 }) as DOMRect;

describe("useDraggableCard", () => {
  it("moves with the pointer and stays inside the viewport", () => {
    Object.defineProperty(document.documentElement, "clientWidth", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      value: 800,
      configurable: true,
    });
    const { getByTestId } = render(<Card />);
    const card = getByTestId("card");
    const handle = getByTestId("handle");
    handle.setPointerCapture = () => undefined;
    // The card sits at (700, 100) plus whatever offset it has now.
    card.getBoundingClientRect = () => {
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(card.style.transform);
      return rect(700 + Number(m?.[1] ?? 0), 100 + Number(m?.[2] ?? 0));
    };
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -90, clientY: 60 });
    expect(card.style.transform).toBe("translate(-100px, 50px)");
    // Far past the right and bottom edge: held at the edge.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 5000, clientY: 5000 });
    expect(card.style.transform).toBe("translate(100px, 600px)");
    fireEvent.pointerUp(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 0 });
    expect(card.style.transform).toBe("translate(100px, 600px)");
    // The window gets smaller: the card is pulled back in.
    Object.defineProperty(document.documentElement, "clientWidth", {
      value: 600,
      configurable: true,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(card.style.transform).toBe("translate(-300px, 600px)");
  });
});
