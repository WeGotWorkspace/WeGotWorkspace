import type { ReactElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { FindBar, type FindBarProps } from "./find-bar";

const show = (ui: ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);

// A consumer that has nothing to do with spreadsheets: a plain word list, rendered with no
// spreadsheet provider, model or label set around it. Everything the card shows comes in as props.
function props(over: Partial<FindBarProps> = {}): FindBarProps {
  return {
    title: "Search words",
    closeLabel: "Close",
    focus: { n: 1, target: "find" },
    onClose: vi.fn(),
    find: { value: "an", onChange: vi.fn(), label: "Word", count: "2 / 5" },
    nav: {
      previousLabel: "Before",
      nextLabel: "After",
      onPrevious: vi.fn(),
      onNext: vi.fn(),
      disabled: false,
    },
    replace: {
      open: true,
      onToggle: vi.fn(),
      showLabel: "Show",
      hideLabel: "Hide",
      value: "",
      onChange: vi.fn(),
      label: "Swap with",
      oneLabel: "Swap",
      allLabel: "All",
      onReplaceOne: vi.fn(),
      onReplaceAll: vi.fn(),
      disabled: false,
    },
    options: { label: "Choices", activeCount: 1, items: [] },
    ...over,
  };
}

describe("FindBar", () => {
  it("is named by its title and shows only what the consumer passes", () => {
    show(<FindBar {...props()} />);
    expect(screen.getByRole("region", { name: "Search words" })).toBeTruthy();
    expect(screen.getByText("2 / 5")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choices · 1" })).toBeTruthy();
  });

  it("calls the consumer's callbacks", () => {
    const p = props();
    show(<FindBar {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "After" }));
    fireEvent.click(screen.getByRole("button", { name: "Before" }));
    fireEvent.click(screen.getByRole("button", { name: "Swap" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Word" }), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Word" }), { key: "Escape" });
    expect(p.nav.onNext).toHaveBeenCalledTimes(2);
    expect(p.nav.onPrevious).toHaveBeenCalledTimes(1);
    expect(p.replace?.onReplaceOne).toHaveBeenCalledTimes(1);
    expect(p.replace?.onToggle).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves out Replace and Options when the consumer gives none", () => {
    show(<FindBar {...props({ replace: undefined, options: undefined })} />);
    expect(screen.queryByRole("textbox", { name: "Swap with" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Choices/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
  });

  it("puts the cursor in the replace field when asked", () => {
    show(<FindBar {...props({ focus: { n: 2, target: "replace" } })} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Swap with" }));
  });
});
