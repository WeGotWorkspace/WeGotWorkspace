import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TruncatedLabel } from "@/ui/truncated-label";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Tip({ delay = 300 }: { delay?: number }) {
  return (
    <TooltipProvider delayDuration={delay}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button">Save</button>
        </TooltipTrigger>
        <TooltipContent>Save the file</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function tooltip() {
  return screen.queryByRole("tooltip");
}

describe("Tooltip (mounted on first hover or focus)", () => {
  it("renders only the bare trigger while it has not been hovered or focused", () => {
    render(<Tip />);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.getAttribute("data-state")).toBe("closed");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(tooltip()).toBeNull();
  });

  it("opens after the provider delay on hover, on the same trigger element", () => {
    render(<Tip delay={300} />);
    const button = screen.getByRole("button", { name: "Save" });

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(250));
    expect(tooltip()).toBeNull();
    act(() => vi.advanceTimersByTime(100));

    expect(tooltip()?.textContent).toBe("Save the file");
    expect(screen.getByRole("button", { name: "Save" })).toBe(button);
    expect(button.getAttribute("data-state")).toBe("delayed-open");
    expect(button.getAttribute("aria-describedby")).toBe(tooltip()?.id);

    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    fireEvent.pointerDown(document.body);
    act(() => vi.advanceTimersByTime(500));
  });

  it("opens at once on keyboard focus and keeps the focus on the trigger", () => {
    render(<Tip />);
    const button = screen.getByRole("button", { name: "Save" });

    act(() => button.focus());

    expect(document.activeElement).toBe(button);
    expect(tooltip()?.textContent).toBe("Save the file");
    expect(button.getAttribute("data-state")).toBe("instant-open");

    act(() => button.blur());
    expect(button.getAttribute("data-state")).toBe("closed");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });

  it("does not open on the focus that follows a pointer press", () => {
    render(<Tip delay={0} />);
    const button = screen.getByRole("button", { name: "Save" });

    fireEvent.pointerDown(button, { pointerType: "touch" });
    act(() => button.focus());

    expect(tooltip()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("does not open when the pointer leaves before the wake render commits", () => {
    render(<Tip delay={0} />);
    const button = screen.getByRole("button", { name: "Save" });

    act(() => {
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.pointerLeave(button, { pointerType: "mouse" });
    });
    act(() => vi.advanceTimersByTime(500));

    expect(tooltip()).toBeNull();
  });

  it("still opens on keyboard focus under StrictMode", () => {
    render(
      <React.StrictMode>
        <Tip />
      </React.StrictMode>,
    );
    const button = screen.getByRole("button", { name: "Save" });

    act(() => button.focus());

    expect(tooltip()?.textContent).toBe("Save the file");
  });

  it("opens on the first mouse hover under StrictMode", () => {
    render(
      <React.StrictMode>
        <Tip />
      </React.StrictMode>,
    );
    const button = screen.getByRole("button", { name: "Save" });

    fireEvent.pointerMove(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(tooltip()?.textContent).toBe("Save the file");
  });

  it("keeps the trigger's own handlers and describedby", () => {
    const onFocus = vi.fn();
    render(
      <TooltipProvider>
        <p id="hint">Hint</p>
        <Tooltip>
          <TooltipTrigger asChild aria-describedby="hint">
            <button type="button" onFocus={onFocus}>
              Save
            </button>
          </TooltipTrigger>
          <TooltipContent>Save the file</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    act(() => button.focus());

    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-describedby")).toBe(`hint ${tooltip()?.id}`);
  });

  it("opens right away when it is controlled open, without a provider", () => {
    render(
      <Tooltip open>
        <TooltipTrigger asChild>
          <span>Link</span>
        </TooltipTrigger>
        <TooltipContent>example.org</TooltipContent>
      </Tooltip>,
    );
    expect(tooltip()?.textContent).toBe("example.org");
  });
});

describe("TruncatedLabel", () => {
  function setWidths(element: HTMLElement, scrollWidth: number, clientWidth: number) {
    Object.defineProperty(element, "scrollWidth", { configurable: true, value: scrollWidth });
    Object.defineProperty(element, "clientWidth", { configurable: true, value: clientWidth });
  }

  it("shows the full text after its own delay only while the label is cut off", () => {
    render(
      <TooltipProvider delayDuration={100}>
        <TruncatedLabel>A very long folder name</TruncatedLabel>
      </TooltipProvider>,
    );
    const label = screen.getByText("A very long folder name");

    setWidths(label, 100, 100);
    fireEvent.pointerEnter(label, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(600));
    expect(tooltip()).toBeNull();
    fireEvent.pointerLeave(label, { pointerType: "mouse" });

    setWidths(label, 300, 100);
    fireEvent.pointerEnter(label, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(450));
    expect(tooltip()).toBeNull();
    act(() => vi.advanceTimersByTime(100));
    expect(tooltip()?.textContent).toBe("A very long folder name");
  });

  it("does not cut the delay of other tooltips when it fits", () => {
    render(
      <TooltipProvider delayDuration={300}>
        <TruncatedLabel>Short</TruncatedLabel>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button">Save</button>
          </TooltipTrigger>
          <TooltipContent>Save the file</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const label = screen.getByText("Short");
    setWidths(label, 50, 100);
    fireEvent.pointerEnter(label, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(600));
    fireEvent.pointerLeave(label, { pointerType: "mouse" });

    const button = screen.getByRole("button", { name: "Save" });
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(100));
    expect(tooltip()).toBeNull();
    act(() => vi.advanceTimersByTime(250));
    expect(tooltip()?.textContent).toBe("Save the file");
  });
});
