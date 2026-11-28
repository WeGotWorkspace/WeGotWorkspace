import {
  type ClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { ValueSource } from "../engine/host";
import type { Workbook } from "../model/view";
import { useSheetData } from "./use-sheet-data";
import { type Cell, type Range, type Selection } from "./selection";
import { type TouchVariant } from "./touch";

export type User = { id: string; name: string; color: string };
export type SheetGridProps = {
  /** Integration slice: one sheet of a workbook. */
  book: Workbook;
  sheetId: string;
  /** Formula values (engine on the main thread or in a worker). */
  values: ValueSource;
  /** The person's undo manager for the whole workbook (shared by the sheet tabs). */
  undo: Y.UndoManager;
  /** An undo or redo step belongs to another tab: the workbook switches to it. */
  onStepElsewhere?: (sheetId: string, sel: Selection | undefined) => void;
  /** Selection to start with (after a tab switch by undo). */
  initialSel?: Selection;
  height?: number | string;
  /** The selection changed (the app shell's format bar and column settings follow it). */
  onSelectionChange?: (sel: Selection) => void;
  /** Sum / average / count of the selection, for a footer outside the grid. */
  onStatusChange?: (status: { count: number; nums: number; sum: number }) => void;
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

export type SheetCol = ReturnType<typeof useSheetData>["columns"][number];

/** Cell focus model (spike 8): what the active cell needs to be the focus target and editing host. */
export type HostProps = {
  composing: boolean;
  describedBy: string | undefined;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  onInput: (e: FormEvent<HTMLDivElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: (e: ReactCompositionEvent<HTMLDivElement>) => void;
  onCopy: (e: ClipboardEvent<HTMLDivElement>) => void;
  onCut: (e: ClipboardEvent<HTMLDivElement>) => void;
  onPaste: (e: ClipboardEvent<HTMLDivElement>) => void;
};
