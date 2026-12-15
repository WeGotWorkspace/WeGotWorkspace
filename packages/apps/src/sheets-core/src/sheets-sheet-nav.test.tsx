/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/ui/tooltip";
import { SheetsSheetNav } from "./sheets-sheet-nav";

afterEach(cleanup);

describe("hidden sheets in the sidebar (#2657)", () => {
  const renderNav = (readOnly: boolean, onShow: () => void) =>
    render(
      <TooltipProvider>
        <SheetsSheetNav
          sheets={[{ id: "a", name: "Open" }]}
          hiddenSheets={[{ id: "b", name: "Secret" }]}
          activeSheetId="a"
          onSelect={() => {}}
          onAdd={() => {}}
          onEdit={() => {}}
          onMove={() => {}}
          onDelete={() => {}}
          onShow={onShow}
          readOnly={readOnly}
          namedValuesOpen={false}
          onOpenNamedValues={() => {}}
        />
      </TooltipProvider>,
    );

  it("a click on a hidden sheet shows it with edit rights", () => {
    const onShow = vi.fn();
    renderNav(false, onShow);
    fireEvent.click(screen.getByText("Secret"));
    expect(onShow).toHaveBeenCalledWith("b");
  });

  it("a click with view or comment rights does not write", () => {
    const onShow = vi.fn();
    renderNav(true, onShow);
    fireEvent.click(screen.getByText("Secret"));
    expect(onShow).not.toHaveBeenCalled();
  });
});
