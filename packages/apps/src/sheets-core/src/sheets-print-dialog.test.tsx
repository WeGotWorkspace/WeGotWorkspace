// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SheetsPrintDialog } from "./sheets-print-dialog";

const open = (hasHidden: boolean) =>
  render(
    <SheetsPrintDialog
      open
      onOpenChange={() => {}}
      rowCount={10}
      hasHidden={hasHidden}
      onPrepare={vi.fn()}
      onDiscard={vi.fn()}
      onPrint={vi.fn()}
    />,
  );

describe("SheetsPrintDialog hidden switch", () => {
  it("is offered, on, when something is hidden", () => {
    open(true);
    expect(
      screen
        .getByRole("switch", { name: "Skip hidden columns and rows" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
  it("is absent when nothing is hidden", () => {
    open(false);
    expect(screen.queryByText("Skip hidden columns and rows")).toBeNull();
  });
});
