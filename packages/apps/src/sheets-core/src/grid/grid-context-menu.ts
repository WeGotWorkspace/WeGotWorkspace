// The right-click handler of the grid: select what was hit, then open the menu for it.
import type { MouseEvent as ReactMouseEvent } from "react";
import { isSelected, isWholeCols, isWholeRows, selectCols, selectRows, single } from "./selection";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridMenu } from "./use-grid-menu";

export function contextMenuHandler(
  g: Pick<GridCore, "bounds" | "editRef" | "hitTest" | "lastPointer" | "selRef" | "setSel"> &
    Pick<GridEditing, "commit"> &
    Pick<GridMenu, "openMenuAt">,
) {
  const { bounds, commit, editRef, hitTest, lastPointer, openMenuAt, selRef, setSel } = g;
  return (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    // Android fires contextmenu on a long-press too; the touch timer already handled it.
    if (lastPointer.current === "touch") return;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) return;
    if (editRef.current) commit(null);
    const s = selRef.current;
    let kind: "cell" | "row" | "col" = "cell";
    const col = hit.zone === "colhead" || hit.zone === "cell" ? hit.c : undefined;
    if (hit.zone === "colhead") {
      kind = "col";
      // Right-click inside any selected run of columns keeps the whole selection.
      if (!s.ranges.some((x) => isWholeCols(x, bounds) && hit.c >= x.c1 && hit.c <= x.c2))
        setSel(selectCols(hit.c, hit.c, bounds));
    } else if (hit.zone === "rowhead") {
      kind = "row";
      if (!s.ranges.some((x) => isWholeRows(x, bounds) && hit.r >= x.r1 && hit.r <= x.r2))
        setSel(selectRows(hit.r, hit.r, bounds));
    } else if (hit.zone === "cell" && !isSelected(s, hit.r, hit.c))
      setSel(single({ r: hit.r, c: hit.c }));
    openMenuAt(e.clientX, e.clientY, kind, col);
  };
}
