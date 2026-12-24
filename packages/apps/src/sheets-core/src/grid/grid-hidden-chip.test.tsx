/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShowHiddenChip } from "./grid-hidden";

afterEach(cleanup);

/**
 * The grid's pointer handler sits above the chip in the React tree and takes the pointer on
 * pointerdown. The menu is portaled, but React still bubbles its events there: "Show all" got
 * its pointerdown swallowed and never its click. The menu must keep its events from the grid.
 */
describe("hidden chip menu inside the grid", () => {
  const menu = {
    heading: "Hidden columns",
    entries: [
      { id: "a", label: "prijs" },
      { id: "b", label: "aantal" },
    ],
  };

  it("keeps pointer, click and key events away from the grid", () => {
    const grid = {
      pointerdown: vi.fn(),
      click: vi.fn(),
      keydown: vi.fn(),
    };
    const onShow = vi.fn();
    render(
      <div onPointerDown={grid.pointerdown} onClick={grid.click} onKeyDown={grid.keydown}>
        <ShowHiddenChip
          label="Show prijs and aantal"
          axis="col"
          testId="chip"
          count={2}
          menu={menu}
          menuOpen
          onMenuOpenChange={() => {}}
          onShow={onShow}
        />
      </div>,
    );
    const all = screen.getByRole("menuitem", { name: "Show all" });
    fireEvent.pointerDown(all);
    fireEvent.click(all);
    fireEvent.keyDown(all, { key: "ArrowDown" });
    expect(onShow).toHaveBeenCalledWith();
    expect(grid.pointerdown).not.toHaveBeenCalled();
    expect(grid.click).not.toHaveBeenCalled();
    expect(grid.keydown).not.toHaveBeenCalled();
  });

  it("shows exactly one item and keeps the menu for the others", () => {
    const onShow = vi.fn();
    const onOpen = vi.fn();
    render(
      <ShowHiddenChip
        label="Show prijs and aantal"
        axis="col"
        testId="chip"
        count={2}
        menu={menu}
        menuOpen
        onMenuOpenChange={onOpen}
        onShow={onShow}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "aantal" }));
    expect(onShow).toHaveBeenCalledWith(["b"]);
    expect(onOpen).not.toHaveBeenCalledWith(false);
  });
});
