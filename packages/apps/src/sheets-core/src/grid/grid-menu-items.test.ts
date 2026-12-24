import { describe, expect, it, vi } from "vitest";
import { gridMenuItems, type MenuDeps } from "./grid-menu-items";
import { single } from "./selection";

// The builder only asks the sheet whether it has a names row; no document is needed here.
vi.mock("./grid-ops", async (original) => ({
  ...(await original<typeof import("./grid-ops")>()),
  hasColumnNames: () => true,
}));

/** Only what the builder reads for these cases; the rest is never called. */
function deps(over: Partial<MenuDeps> = {}): MenuDeps {
  return {
    clipRef: { current: null },
    coarse: false,
    colCount: 5,
    rowCount: 10,
    frozen: 0,
    hiddenRows: new Set<number>(),
    manualHiddenRows: new Set<number>(),
    rowsRef: { current: [] },
    columnsRef: { current: [] },
    fileFormAt: () => "",
    readOnly: false,
    sel: single({ r: 2, c: 1 }),
    gridOwnsFocus: { current: true },
    wantFocus: { current: true },
    onOpenColumnSettings: vi.fn(),
    ...over,
  } as unknown as MenuDeps;
}

type Items = ReturnType<typeof gridMenuItems>;
const ids = (items: Items) => items.flatMap((item) => (item === "sep" ? [] : [item.id]));
const settingsItem = (items: Items) => {
  const item = items.find((i) => i !== "sep" && i.id === "column-settings");
  if (!item || item === "sep") throw new Error("Column settings… missing");
  return item;
};

describe("Column settings… in the context menu", () => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  it("is in the cell and column menus, not the row menu", () => {
    expect(ids(gridMenuItems(deps(), "cell"))).toContain("column-settings");
    expect(ids(gridMenuItems(deps(), "col"))).toContain("column-settings");
    expect(ids(gridMenuItems(deps(), "row"))).not.toContain("column-settings");
  });

  it("is missing for read-only users", () => {
    expect(ids(gridMenuItems(deps({ readOnly: true }), "cell"))).toEqual(["copy"]);
  });

  it("is missing when the app gives no panel", () => {
    const m = deps({ onOpenColumnSettings: undefined });
    expect(ids(gridMenuItems(m, "col"))).not.toContain("column-settings");
  });

  it("opens the column under the pointer, else the active cell's", () => {
    const open = vi.fn();
    settingsItem(gridMenuItems(deps({ onOpenColumnSettings: open }), "col", 3)).onSelect();
    expect(open).toHaveBeenLastCalledWith(3);
    settingsItem(gridMenuItems(deps({ onOpenColumnSettings: open }), "cell")).onSelect();
    expect(open).toHaveBeenLastCalledWith(1);
  });

  it("uses the ellipsis wording", () => {
    expect(settingsItem(gridMenuItems(deps(), "col")).label).toBe("Column settings…");
  });
});
