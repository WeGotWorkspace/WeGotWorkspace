// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SheetsPrintDialog } from "./sheets-print-dialog";

const open = (hasHidden: boolean, hasFilter = false) =>
  render(
    <SheetsPrintDialog
      open
      onOpenChange={() => {}}
      rowCount={10}
      hasHidden={hasHidden}
      hasFilter={hasFilter}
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

describe("SheetsPrintDialog filter switch", () => {
  it("is offered, on, only while a filter is active", () => {
    open(false, true);
    expect(screen.getByRole("switch", { name: "Apply filter" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });
  it("is not offered without a filter", () => {
    open(true, false);
    expect(screen.queryByRole("switch", { name: "Apply filter" })).toBeNull();
  });
});
