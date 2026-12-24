// Pointer and keyboard gestures for checkbox cells (yes/no columns, #2658).
import type { Selection } from "./selection";
import { single, type Cell } from "./selection";
import type { Hit } from "./grid-shared";
import { cellColumn, type CellMetaMap } from "../model/cell-meta";

/** What the last pointerdown hit; a checkbox press is ticked on release. */
export type LastDown = { kind: "handle" } | { kind: "resize"; col: number } | CheckDown | null;
type CheckDown = { kind: "check"; r: number; c: number };

type Ctl = {
  toggleChecks: (at: Cell) => void;
  hitTest: (x: number, y: number) => Hit | null;
  lastDown: { current: LastDown };
  selRef: { current: Selection };
  setSel: (sel: Selection) => void;
  focusGrid: () => void;
  readOnlyRef: { current: boolean };
};

/** Raw contents a checkbox cell can hold: unchecked (empty or false) or checked. Other text stays text. */
export const isCheckRaw = (raw: string) => raw === "" || raw === "true" || raw === "false";

/** Whether a cell is a yes/no cell: its own type (spec §3.7) wins over its column's, as in the renderer. */
export const isCheckCell = (
  columns: readonly { colId: string; type?: string }[],
  cellMeta: CellMetaMap,
  rowId: string | undefined,
  c: number,
) => {
  const col = columns[c];
  return !!col && cellColumn(col, cellMeta[`${rowId}:${col.colId}`]).type === "boolean";
};

type At = { target: EventTarget | null; clientX?: number; clientY?: number };

/**
 * The checkbox under a press. A merged cell is taller than its row, so the row below it can
 * be the event target: fall back to what lies at the pointer.
 */
const boxOf = (e: At) => {
  const hit = (e.target as HTMLElement | null)?.closest?.(".sx-check");
  if (hit || e.clientX === undefined || e.clientY === undefined) return hit;
  const doc = (e.target as HTMLElement | null)?.ownerDocument;
  return doc?.elementsFromPoint?.(e.clientX, e.clientY).find((x) => x.matches(".sx-check"));
};

/** Pointerdown on a checkbox with a mouse or pen (the click goes to the scroller, which holds capture). */
export function checkDown(
  e: At & { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
  hit: Hit,
): CheckDown | null {
  const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey;
  return boxOf(e) && hit.zone === "cell" && plain ? { kind: "check", r: hit.r, c: hit.c } : null;
}

/** Pointerup of a mouse or pen press that began on a checkbox: tick it when released on the same cell. */
export function checkUp(
  g: Ctl,
  e: { clientX: number; clientY: number; pointerType: string },
  dragKind: string,
): boolean {
  const down = g.lastDown.current;
  if (dragKind !== "select" || down?.kind !== "check" || e.pointerType === "touch") return false;
  const at = g.hitTest(e.clientX, e.clientY);
  if (at?.zone === "cell" && at.r === down.r && at.c === down.c) g.toggleChecks(down);
  return true;
}

/** A finger tap on a checkbox selects the cell and ticks it, without the double-tap edit. */
export function checkTap(g: Ctl, e: At, cell: Cell): boolean {
  if (!boxOf(e)) return false;
  g.setSel(single(cell));
  g.selRef.current = single(cell);
  g.toggleChecks(cell);
  g.focusGrid();
  return true;
}

/** A bare click (assistive-tech activation, no pointer before it) on a checkbox. */
export function checkClick(
  g: Ctl,
  e: { target: EventTarget | null },
  sinceDownMs: number,
): boolean {
  const t = e.target as HTMLElement | null;
  // A screen-reader activation clicks the gridcell itself; the box inside is aria-hidden.
  const cell = t?.closest?.<HTMLElement>('[role="gridcell"]');
  if (!cell || !cell.querySelector(".sx-check") || sinceDownMs < 1000) return false;
  const m = /-cell-(\d+)-(\d+)$/.exec(cell.id);
  if (m) g.toggleChecks({ r: Number(m[1]), c: Number(m[2]) });
  return true;
}

/** Space on a yes/no cell ticks it (typing text still edits). True when the key was used. */
export function checkKey(
  e: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    preventDefault: () => void;
  },
  isCheckCell: boolean,
  toggle: () => void,
): boolean {
  if (!isCheckCell || e.key !== " " || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey)
    return false;
  e.preventDefault();
  toggle();
  return true;
}
