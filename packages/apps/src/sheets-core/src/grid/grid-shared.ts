// Types, constants and helpers shared by the SheetGrid hooks.

import type { MutableRefObject } from "react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { isCellError, type Value } from "../formula/eval";
import { errorText, formatValue } from "./format-value";
import type { ValueSource } from "../engine/host";
import type { Workbook } from "../model/view";
import { useSheetData } from "./use-sheet-data";
import { type Cell, type Range, type Selection } from "./selection";
import { type TouchVariant } from "./touch";

export type User = { id: string; name: string; color: string };
/** The other sheets of the workbook, for the name box's "jump to sheet". */
export type NameBoxSheets = {
  sheets: { id: string; name: string }[];
  onGoToSheet: (sheetId: string) => void;
};
export type Props = {
  /** Integration slice: one sheet of a workbook. */
  book: Workbook;
  sheetId: string;
  /** Formula values (engine on the main thread or in a worker). */
  values: ValueSource;
  /** The person's undo manager for the whole workbook (shared by the sheet tabs). */
  undo: Y.UndoManager;
  /** An undo or redo step belongs to another tab: the workbook switches to it. */
  onStepElsewhere?: (sheetId: string, sel: Selection | undefined) => void;
  /** Filled with a function that selects a cell and scrolls it into view, while mounted. */
  goToRef?: MutableRefObject<((cell: Cell) => void) | null>;
  /** The sheets the name box can jump to (omitted: it suggests cells and columns only). */
  nameBoxSheets?: NameBoxSheets;
  /** Selection to start with (after a tab switch by undo). */
  initialSel?: Selection;
  height?: number | string;
  /** The selection changed (the app shell's format bar and column settings follow it). */
  onSelectionChange?: (sel: Selection) => void;
  /** Sum / average / count of the selection, for a footer outside the grid. */
  onStatusChange?: (status: SelectionStatus) => void;
  /** Draw the grid's own status line (spike look). The app shell shows the numbers in its footer. */
  showStatus?: boolean;
  awareness?: Awareness;
  user?: User;
  /**
   * Spike 8. "descendant": one <input> keeps DOM focus and points at the active gridcell with
   * aria-activedescendant (spike 6). "cell": the active gridcell itself takes DOM focus (roving
   * focus) and is a plain-text editing host, so IME, dead keys and clipboard still land on it.
   */
  focusModel?: "descendant" | "cell";
  /** Announce collaborators' edits elsewhere in the sheet (digest, max one line per 10 s). */
  announceRemoteEdits?: boolean;
  /** Digest window for remote announcements (tests shorten it). */
  remoteWindowMs?: number;
  /** Put focus in the sheet on mount (stories, the VoiceOver script). */
  autoFocus?: boolean;
  /**
   * Spike 7. "a": tap, double-tap, long-press menu, finger fill handle.
   * "b": A plus draggable range handles (fill moves into the menu).
   */
  touchVariant?: TouchVariant;
  /**
   * Space at the top of the scroller, above the column header, that stays put while rows
   * scroll (the app floats its format pill there). The formula bar is laid over this band
   * too, so the scroller and its scrollbar run from the very top. Default 0: the bar sits
   * above the scroller as before.
   */
  topInset?: number;
  /** Rows rendered above and below the visible ones. Default: 4, or 12 with a finger. */
  overscan?: number;
  /** Measurement hook (spike 4 harness): called after every committed render. */
  onRendered?: () => void;
  /**
   * View or comment rights: select, copy, point and read; every write (typing, paste, cut,
   * fill, insert, delete, move, resize, freeze) is refused with a short notice.
   */
  readOnly?: boolean;
  /** A key action done (delete rows, clear, paste, …): the app shows it with an Undo. */
  onAction?: (message: string) => void;
  /** Rows the app adds at the end of the cell menu, after a separator (comments). */
  cellMenuExtras?: { id: string; label: string; disabled?: boolean; onSelect: () => void }[];
  /** "Column settings…" in the cell and column menus: opens the app's panel for that column (index). */
  onOpenColumnSettings?: (col: number) => void;
  /** A paste from outside into an empty sheet whose first row looks like column names (#2491). */
  onPasteHeader?: () => void;
  /**
   * Which document this is (its room) for the person's own view state, the filter (#2654).
   * Without it the filter lasts for this tab only.
   */
  filterKey?: string;
};

/** What the footer sums up about the selection: filled cells, and the numbers among them. */
export type SelectionStatus = {
  count: number;
  nums: number;
  /** Boolean (checkbox) cells, and how many of them are checked. */
  bools: number;
  checked: number;
  sum: number;
  min: number;
  max: number;
};

/** Nothing selected yet. */
export const EMPTY_SELECTION_STATUS: SelectionStatus = {
  count: 0,
  nums: 0,
  bools: 0,
  checked: 0,
  sum: 0,
  min: 0,
  max: 0,
};

export type EditState = {
  r: number;
  c: number;
  /** "enter": typed over the cell, arrows leave or point. "edit": F2/Enter, arrows move the caret. */
  mode: "enter" | "edit";
  draft: string;
  caret: number;
  /** Length of the reference pointing just inserted before the caret. */
  picked: number;
  pickAnchor: Cell | null;
  pickCursor: Cell | null;
  source: "cell" | "bar";
  /** The draft when the allowed-values list was asked for (dropdown, ⌥↓): all values show until it changes. */
  listFrom?: string | null;
};

export type Drag =
  | { kind: "select" }
  | { kind: "pick"; start: Cell }
  | { kind: "fill"; range: Range }
  | { kind: "headers"; axis: "row" | "col"; anchor: number; add: boolean }
  | {
      kind: "move";
      axis: "row" | "col";
      from: number;
      count: number;
      startX: number;
      startY: number;
      moved: boolean;
      hit: number;
    }
  | { kind: "resize"; col: number; colIds: string[]; startX: number; startW: number }
  | {
      kind: "touch";
      startX: number;
      startY: number;
      cell: Cell;
      zone: Hit["zone"];
      moved: boolean;
      timer: number;
    }
  /** Spike 7 variant B: a range handle. `fixed` is the opposite corner; `dx/dy` keep the handle under the finger's grab point. */
  | {
      kind: "handle";
      axis: "cell" | "row" | "col";
      end: boolean;
      fixed: Cell;
      dx: number;
      dy: number;
    };

export type Hit = {
  zone: "cell" | "colhead" | "rowhead" | "corner";
  r: number;
  c: number;
  x: number;
  y: number;
};

export const DEFAULT_W = 120;
export const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
export const modKey = (e: { metaKey: boolean; ctrlKey: boolean }) =>
  isMac ? e.metaKey : e.ctrlKey;
export const MOD = isMac ? "⌘" : "Ctrl+";

export const ERROR_HELP: Record<string, string> = {
  "#REF": "Points at a row or column that no longer exists.",
  "#CYCLE": "The formula depends on itself.",
  "#NAME": "Unknown function or name.",
  "#VALUE": "A value has the wrong type for this operation.",
  "#DIV/0": "Division by zero.",
  "#N/A": "No value: a lookup found nothing, or NA().",
  "#NUM": "A number is out of range.",
  "#SYNTAX": "The formula cannot be read.",
};

export const VIEW_ONLY = "You can view this spreadsheet, not edit it.";

export const BARE = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
export const fileRef = (ref: string) => (BARE.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`);

let measureCtx: CanvasRenderingContext2D | null = null;
export function textWidth(
  text: string,
  font = "14px system-ui, -apple-system, 'Segoe UI', sans-serif",
): number {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export function rangeLabel(range: Range, colRef: (c: number) => string): string {
  const a = `${colRef(range.c1)}${range.r1 + 1}`;
  if (range.r1 === range.r2 && range.c1 === range.c2) return a;
  return `${a}:${colRef(range.c2)}${range.r2 + 1}`;
}

/** Excel's "General": a computed number in an untyped column shows at most 12 significant digits. */
export function showValue(value: Value, col: Parameters<typeof formatValue>[1]): string {
  if (typeof value === "number" && (!col.type || col.type === "string"))
    return String(Number(value.toPrecision(12)));
  return formatValue(value, col);
}

export function valueToString(value: Value | undefined): string {
  if (value === undefined) return "";
  if (isCellError(value)) return errorText(value);
  return String(value);
}

export type SheetCol = ReturnType<typeof useSheetData>["columns"][number];

/** Cell focus model (spike 8): what the active cell needs to be the focus target and editing host. */
