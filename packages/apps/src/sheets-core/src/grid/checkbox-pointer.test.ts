import { describe, expect, it, vi } from "vitest";
import { checkClick, isCheckCell, isCheckRaw } from "./checkbox-pointer";

describe("checkbox cells", () => {
  it("treats only empty, true and false as checkboxes", () => {
    expect(["", "true", "false"].every(isCheckRaw)).toBe(true);
    expect(["maybe", "Done", "=A1"].some(isCheckRaw)).toBe(false);
  });

  const cellTarget = (id: string, hasBox: boolean) => ({
    closest: (sel: string) =>
      sel === '[role="gridcell"]' ? { id, querySelector: () => (hasBox ? {} : null) } : null,
  });

  it("toggles on an assistive-tech click that targets the gridcell itself", () => {
    const toggleChecks = vi.fn();
    const target = cellTarget("g-cell-2-3", true) as unknown as EventTarget;
    expect(checkClick({ toggleChecks } as never, { target }, 5000)).toBe(true);
    expect(toggleChecks).toHaveBeenCalledWith({ r: 2, c: 3 });
  });

  it("leaves a text cell to the edit path", () => {
    const toggleChecks = vi.fn();
    const target = cellTarget("g-cell-2-3", false) as unknown as EventTarget;
    expect(checkClick({ toggleChecks } as never, { target }, 5000)).toBe(false);
    expect(toggleChecks).not.toHaveBeenCalled();
  });

  it("follows a cell's own type over its column's", () => {
    const cols = [
      { colId: "a", type: "string" },
      { colId: "b", type: "boolean" },
    ];
    const meta = { "r1:a": { type: "boolean" }, "r1:b": { type: "string" } } as never;
    expect(isCheckCell(cols, meta, "r1", 0)).toBe(true);
    expect(isCheckCell(cols, meta, "r1", 1)).toBe(false);
    expect(isCheckCell(cols, meta, "r2", 0)).toBe(false);
    expect(isCheckCell(cols, meta, "r2", 1)).toBe(true);
  });
});
