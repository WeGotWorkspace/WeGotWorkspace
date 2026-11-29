import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ArrowDown, ArrowUp, ChevronDown, Plus } from "lucide-react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { isCellError, type Value } from "../formula/eval";
import { errorText, formatValue } from "./format-value";
import type { ValueSource } from "../engine/host";
import type { CellStyle, Workbook } from "../model/view";
import {
  CELL_STYLES,
  columnLetters,
  readCellStyles,
  readFreeze,
  type CellStyleMap,
  type Freeze,
} from "../model/ops";
import { readPeerSheetPresence, setLocalSheetPresence, type RangeRef } from "../collab/presence";
import { useSheetData, type SheetRow, type ValueLookup } from "./use-sheet-data";
import { readIncoming, toHtml, toTsv, type Incoming, type YcsvClip } from "./clipboard";
import { NameBox, WidthDialog } from "./a11y-parts";
import { GridScrollbars } from "./grid-scrollbars";
import { listValues, validationProblem } from "../model/validate";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";
import { ContextMenu, type MenuItem } from "./context-menu";
import { fillSeries } from "./fill";
import {
  hereText,
  insertAt,
  refHighlights,
  refText,
  REF_COLORS,
  type Suggestion,
  segments,
  signatureAt,
  suggest,
  valueSuggestions,
  wantsRef,
  wholeColumnWhereValue,
  type RefResolver,
  type Segment,
} from "./formula-assist";
import {
  deleteColumns,
  deleteRows,
  insertColumns,
  insertRows,
  LOCAL,
  guardedUndo,
  moveColumns,
  moveRows,
  setColumnWidth,
  compareCellValues,
  readSorted,
  setFrozenRows,
  trailingSummaryRows,
  sortRows,
  type SortedBy,
  writeCells,
  type CellWrite,
} from "./grid-ops";
import { planPaste } from "./paste";
import {
  addRange,
  clampSelection,
  cycleWithin,
  dataEdge,
  extend,
  extendTo,
  extendToEdge,
  inRange,
  isSelected,
  isWholeCols,
  isWholeRows,
  lastRange,
  move,
  rangeOf,
  selectAll,
  selectCols,
  selectRows,
  single,
  step,
  type Cell,
  type Dir,
  type Range,
  type Selection,
} from "./selection";
import { shiftFormula } from "./shift";
import {
  cellDetails,
  cellName,
  cellPlace,
  headerLabel,
  presenceSpeech,
  readableOn,
  RemoteDigest,
  selectionSpeech,
} from "./a11y";
import { readSnap } from "./snapshot";
import {
  clampZoom,
  edgeSpeed,
  FORMULA_KEYS,
  loadZoom,
  saveZoom,
  useCoarsePointer,
  useVisualViewport,
  type TouchVariant,
} from "./touch";
import "./sheet-grid.css";

type User = { id: string; name: string; color: string };
type Props = {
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
};

/** What the footer sums up about the selection: filled cells, and the numbers among them. */
export type SelectionStatus = {
  count: number;
  nums: number;
  sum: number;
  min: number;
  max: number;
};

type EditState = {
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

type Drag =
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

type Hit = {
  zone: "cell" | "colhead" | "rowhead" | "corner";
  r: number;
  c: number;
  x: number;
  y: number;
};

const DEFAULT_W = 120;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const modKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);
const MOD = isMac ? "⌘" : "Ctrl+";

const ERROR_HELP: Record<string, string> = {
  "#REF": "Points at a row or column that no longer exists.",
  "#CYCLE": "The formula depends on itself.",
  "#NAME": "Unknown function or name.",
  "#VALUE": "A value has the wrong type for this operation.",
  "#DIV/0": "Division by zero.",
  "#N/A": "No value: a lookup found nothing, or NA().",
  "#NUM": "A number is out of range.",
  "#SYNTAX": "The formula cannot be read.",
};

const VIEW_ONLY = "You can view this spreadsheet, not edit it.";

const BARE = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
const fileRef = (ref: string) => (BARE.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`);

let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(
  text: string,
  font = "14px system-ui, -apple-system, 'Segoe UI', sans-serif",
): number {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

function rangeLabel(range: Range, colRef: (c: number) => string): string {
  const a = `${colRef(range.c1)}${range.r1 + 1}`;
  if (range.r1 === range.r2 && range.c1 === range.c2) return a;
  return `${a}:${colRef(range.c2)}${range.r2 + 1}`;
}

/** Excel's "General": a computed number in an untyped column shows at most 12 significant digits. */
function showValue(value: Value, col: Parameters<typeof formatValue>[1]): string {
  if (typeof value === "number" && (!col.type || col.type === "string"))
    return String(Number(value.toPrecision(12)));
  return formatValue(value, col);
}

function valueToString(value: Value | undefined): string {
  if (value === undefined) return "";
  if (isCellError(value)) return errorText(value);
  return String(value);
}

type SheetCol = ReturnType<typeof useSheetData>["columns"][number];

/** Cell focus model (spike 8): what the active cell needs to be the focus target and editing host. */
type HostProps = {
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

/** Tooltip for the Add column / Add row buttons (own provider: the grid also runs alone). */
function AddTip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

type GridRowProps = {
  row: SheetRow;
  r: number;
  top: number;
  rowH: number;
  rowHeadW: number;
  totalW: number;
  columns: SheetCol[];
  values: ValueLookup;
  lefts: number[];
  widths: number[];
  gridId: string;
  /** Spike 8: the column window. Same set for every row; compared through `visKey`. */
  visCols: number[];
  visKey: string;
  /** Selected column spans in this row: "c1-c2,c1-c2,". */
  cover: string;
  activeC: number;
  editing: boolean;
  /** aria-describedby of the active cell (details of an error, a note). */
  activeDescribedBy: string | undefined;
  /** Cell focus model, active row only: the active cell is the focus target (fresh object → row re-renders). */
  host: HostProps | null;
  head: "" | "sel" | "whole";
  /** Variant B row-header handles: 1 = start, 2 = end. */
  headHandle: number;
  /** Cell style overrides keyed `rowId:colId` (one object per change, so rows compare by reference). */
  cellStyles: CellStyleMap;
  /** Columns frozen at the left: drawn in a sticky strip that stays while the row scrolls. */
  frozenCols: number;
  /** Definitions, for validation lists that name a def. */
  defs: Record<string, unknown>;
};

function sameRowProps(a: GridRowProps, b: GridRowProps): boolean {
  for (const key of Object.keys(a) as (keyof GridRowProps)[]) {
    if (key === "visCols") continue;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * One rendered row (spike 7 memo + spike 8 semantics). While scrolling, only rows that enter
 * the window render; rows that stay are skipped unless their data, selection or the column
 * window changed. Every row renders the same column set (spike 8 windowing rule).
 */
const GridRow = memo(function GridRow(props: GridRowProps) {
  const {
    row,
    r,
    top,
    rowH,
    rowHeadW,
    totalW,
    columns,
    values,
    lefts,
    widths,
    gridId,
    visCols,
    cover,
    activeC,
    editing,
    activeDescribedBy,
    host,
    head,
    headHandle,
    cellStyles,
    frozenCols,
    defs,
  } = props;
  const spans = cover
    ? cover
        .slice(0, -1)
        .split(",")
        .map((x) => x.split("-").map(Number) as [number, number])
    : [];
  const knob = (end: boolean) => (
    <div
      className={`sx-handle is-${end ? "end" : "start"} is-row`}
      data-handle={end ? "end" : "start"}
      data-axis="row"
      data-testid={`handle-${end ? "end" : "start"}`}
      aria-hidden="true"
      style={{ left: "50%", top: end ? "100%" : 0 }}
    />
  );
  const cell = (c: number, left: number) => {
    const col = columns[c]!;
    const value = values.get(`${col.ref}@${row.rowId}`);
    const err = isCellError(value);
    // Spec §3.3.2: a value that breaks the column's rules is marked, not blocked.
    const invalid = err ? null : validationProblem(value, col.validate, defs);
    const selected = spans.some(([a, b]) => c >= a && c <= b);
    const isActive = c === activeC;
    const text = value === undefined || value === "" ? "" : showValue(value, col);
    const shown = isActive && editing ? "" : text;
    const name = cellName(shown, err ? (value as string) : null);
    // Cell focus model: the active cell is the focus target and a plain-text editing host.
    // Its text is drawn by CSS (data-text) so the editable content starts empty.
    const h = isActive && !editing ? host : null;
    const own = cellStyles[`${row.rowId}:${col.colId}`] as CellStyle | undefined;
    const look = own ? { ...col.style, ...own } : col.style;
    return (
      <div
        key={col.colId}
        id={`${gridId}-cell-${r}-${c}`}
        role="gridcell"
        aria-colindex={c + 2}
        aria-selected={selected}
        aria-label={h || err ? name : undefined}
        aria-describedby={isActive ? activeDescribedBy : undefined}
        title={err ? ERROR_HELP[value as string] : (invalid ?? undefined)}
        aria-invalid={invalid ? true : undefined}
        className={`sx-cell${typeof value === "number" ? " is-num" : ""}${err ? " is-error" : ""}${invalid ? " is-invalid" : ""}${isActive ? " is-active" : ""}${h ? " is-host" : ""}${h?.composing ? " is-composing" : ""}${look?.bold ? " is-bold" : ""}${look?.italic ? " is-italic" : ""}${look?.underline ? " is-underline" : ""}${look?.border ? " is-border" : ""}${look?.align ? ` is-align-${look.align}` : ""}`}
        style={
          {
            left,
            width: widths[c],
            // Vars, not inline colours: the selected-cell wash in CSS still wins.
            ...(look?.fill ? { "--sx-cell-fill": look.fill } : null),
            ...(look?.color ? { "--sx-cell-color": look.color } : null),
          } as CSSProperties
        }
        {...(h
          ? {
              tabIndex: 0,
              contentEditable: "plaintext-only" as const,
              suppressContentEditableWarning: true,
              spellCheck: false,
              inputMode: "none" as const,
              "data-text": shown,
              "data-testid": "focus-cell",
              onKeyDown: h.onKeyDown,
              onInput: h.onInput,
              onCompositionStart: h.onCompositionStart,
              onCompositionEnd: h.onCompositionEnd,
              onCopy: h.onCopy,
              onCut: h.onCut,
              onPaste: h.onPaste,
            }
          : {})}
      >
        {h ? null : shown}
      </div>
    );
  };
  return (
    <div
      role="row"
      aria-rowindex={r + 2}
      className="sx-row"
      style={{ top, height: rowH, width: totalW + rowHeadW }}
    >
      <div
        role="rowheader"
        aria-colindex={1}
        className={`sx-rowhead${head === "whole" ? " is-whole" : head === "sel" ? " is-sel" : ""}`}
        style={{
          position: "sticky",
          left: 0,
          width: rowHeadW,
          height: rowH,
          zIndex: headHandle ? 3 : 2,
          // Background in CSS (.sx-rowhead): inline it would beat the selected state.
          borderRight: "1px solid var(--sx-line-strong)",
        }}
      >
        {r + 1}
        {headHandle & 1 ? knob(false) : null}
        {headHandle & 2 ? knob(true) : null}
      </div>
      {frozenCols > 0 ? (
        <div
          role="presentation"
          className="sx-frozen-cols"
          style={{ left: rowHeadW, width: lefts[frozenCols] ?? 0, height: rowH }}
        >
          {visCols.filter((c) => c < frozenCols).map((c) => cell(c, lefts[c] ?? 0))}
        </div>
      ) : null}
      {visCols.filter((c) => c >= frozenCols).map((c) => cell(c, rowHeadW + (lefts[c] ?? 0)))}
    </div>
  );
}, sameRowProps);

export function SheetGrid({
  book,
  sheetId,
  values: valueSource,
  undo,
  onStepElsewhere,
  initialSel,
  height = "100%",
  onSelectionChange,
  onStatusChange,
  showStatus = true,
  awareness,
  user,
  focusModel = "descendant",
  announceRemoteEdits = true,
  remoteWindowMs = 10_000,
  autoFocus = false,
  touchVariant = "a",
  topInset: chromeInset = 0,
  overscan,
  onRendered,
  readOnly = false,
  onAction,
}: Props) {
  // Read through refs: the write paths are callbacks with their own dependency lists.
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  // The band over which the formula bar floats (when the app asks for one) and the header.
  const [barH, setBarH] = useState(0);
  const topInset = chromeInset > 0 ? chromeInset + barH : 0;
  const coarse = useCoarsePointer();
  /** Column header: a step taller than a row (32 / 40), so it follows the row size. */
  const HEADER_H = coarse ? 42 : 38;
  /** Scroller top to the bottom of the column header. */
  const HEAD = topInset + HEADER_H;
  const headRef = useRef(HEAD);
  headRef.current = HEAD;
  const barSlotRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = barSlotRef.current;
    if (!el || chromeInset <= 0) return;
    const measure = () => setBarH(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [chromeInset]);
  const cellFocus = focusModel === "cell";
  const doc = book.doc;
  const sheet = useMemo(() => ({ doc, id: sheetId }), [doc, sheetId]);
  const { columns, rows, values, view } = useSheetData(book, sheetId, valueSource);
  useLayoutEffect(() => onRendered?.());
  const gridId = useId().replaceAll(":", "");
  const rowCount = rows.length;
  const colCount = columns.length;
  const bounds = useMemo(() => ({ rows: rowCount, cols: colCount }), [rowCount, colCount]);

  const [freezeRaw, setFreezeRaw] = useState<Freeze>(() => readFreeze(view.meta));
  useEffect(() => {
    const meta = view.meta;
    const read = () =>
      setFreezeRaw((prev) => {
        const next = readFreeze(meta);
        return prev.rows === next.rows && prev.columns === next.columns ? prev : next;
      });
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view]);
  /** The column the rows were last sorted by (spec §3.8 `sorted`), shared through the file. */
  const [sorted, setSorted] = useState<SortedBy | null>(() => readSorted(view.meta));
  useEffect(() => {
    const meta = view.meta;
    const read = () =>
      setSorted((prev) => {
        const next = readSorted(meta);
        return prev?.by === next?.by && prev?.order === next?.order ? prev : next;
      });
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view]);
  const frozen = Math.max(0, Math.min(freezeRaw.rows, rowCount));
  /** Frozen columns; at least one column keeps scrolling. */
  const frozenCols = Math.max(0, Math.min(freezeRaw.columns, colCount - 1));

  const [cellStyles, setCellStyleMap] = useState<CellStyleMap>(() => readCellStyles(sheet));
  useEffect(() => {
    const meta = view.meta;
    const read = (event: Y.YMapEvent<unknown>) => {
      if (event.keysChanged.has(CELL_STYLES)) setCellStyleMap(readCellStyles(sheet));
    };
    setCellStyleMap(readCellStyles(sheet));
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view, sheet]);

  const vv = useVisualViewport();
  /** Grid zoom (pinch on touch). Per person and device, not in the document. */
  const [zoom, setZoom] = useState(() => (typeof window === "undefined" ? 1 : loadZoom()));
  const rowH = Math.round((coarse ? 40 : 36) * zoom);
  const frozenH = frozen * rowH;

  const [selRaw, setSel] = useState<Selection>(() => initialSel ?? single({ r: 0, c: 0 }));
  const sel = useMemo(() => clampSelection(selRaw, bounds), [selRaw, bounds]);
  const selRef = useRef(sel);
  selRef.current = sel;

  const [edit, setEdit] = useState<EditState | null>(null);
  const editRef = useRef<EditState | null>(null);
  editRef.current = edit;

  const [scroll, setScroll] = useState({ top: 0, left: 0, w: 800, h: 400 });
  /** Phone-sized: the editor docks above the keyboard instead of sitting in the cell. */
  const compact = coarse && (scroll.w < 600 || vv.height + vv.keyboard < 500);
  const rowHeadW = compact ? 40 : 52;
  /** Variant B: the range "Fill" was chosen for; the fill handle shows only while the selection is still that range. */
  const [fillFor, setFillFor] = useState<Range | null>(null);
  /** Variant B: the range the callout belongs to (shown after a handle drag). */
  const [callout, setCallout] = useState<Range | null>(null);
  const lastHandleRange = useRef<Range | null>(null);
  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({});
  const [fillPreview, setFillPreview] = useState<Range | null>(null);
  const [ants, setAnts] = useState<Range | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; kind: "cell" | "row" | "col" } | null>(
    null,
  );
  const [acIndex, setAcIndex] = useState(0);
  /** An item was chosen with the arrows (a passive list then takes Enter / Tab). */
  const [acPicked, setAcPicked] = useState(false);
  const [acDismissed, setAcDismissed] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ axis: "row" | "col"; index: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [peers, setPeers] = useState<
    { clientId: number; user: User; ranges: Range[]; active: Cell; editing?: boolean }[]
  >([]);
  /** Polite live region. Two slots, alternated, so the same text twice is still spoken. */
  const [live, setLive] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  const say = useCallback((text: string) => {
    if (text) setLive((l) => ({ text, n: l.n + 1 }));
  }, []);
  /** A key action: the app's toast (with Undo, it is also announced) or the live region. */
  const act = useCallback(
    (text: string) => {
      if (onActionRef.current) onActionRef.current(text);
      else say(text);
    },
    [say],
  );
  /** View or comment rights: refuse a write and say why. */
  function blockedWrite(): boolean {
    if (!readOnlyRef.current) return false;
    flash(VIEW_ONLY);
    say(VIEW_ONLY);
    return true;
  }
  const [widthDialog, setWidthDialog] = useState<{ cols: number[] } | null>(null);
  /** Composition (IME / dead key) running in the focused cell (cell focus model). */
  const [composing, setComposing] = useState(false);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const barRef = useRef<HTMLInputElement | null>(null);
  const barMirrorRef = useRef<HTMLDivElement | null>(null);
  const nameBoxRef = useRef<HTMLInputElement | null>(null);
  const barPointer = useRef(false);
  const drag = useRef<Drag | null>(null);
  const lastPointer = useRef<string>("mouse");
  const clipRef = useRef<YcsvClip | null>(null);
  const valuesOnlyNext = useRef(false);
  const caretSync = useRef(false);
  const lastTap = useRef<{ t: number; r: number; c: number } | null>(null);
  /** A double-tap opened the editor: swallow the browser's compat mouse events (they would select a word in it). */
  const suppressCompat = useRef(false);
  /** What the last pointerdown hit. With pointer capture, dblclick targets the scroller. */
  const lastDown = useRef<{ kind: "handle" } | { kind: "resize"; col: number } | null>(null);

  // ---- geometry ---------------------------------------------------------------
  const widths = useMemo(
    () =>
      columns.map((col) => Math.round((liveWidths[col.colId] ?? col.width ?? DEFAULT_W) * zoom)),
    [columns, liveWidths, zoom],
  );
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = 0;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    out.push(x);
    return out;
  }, [widths]);
  const totalW = lefts[lefts.length - 1] ?? 0;
  /** Width of the frozen columns (they stay left while the rest scrolls). */
  const frozenW = lefts[frozenCols] ?? 0;
  const colAt = useCallback(
    (x: number) => {
      if (x < 0) return 0;
      for (let c = 0; c < widths.length; c += 1) if (x < (lefts[c + 1] ?? 0)) return c;
      return Math.max(0, widths.length - 1);
    },
    [lefts, widths],
  );

  /** Row top in viewport coordinates (below the column header). */
  const liveTop = () => scrollerRef.current?.scrollTop ?? scroll.top;
  const liveLeft = () => scrollerRef.current?.scrollLeft ?? scroll.left;
  /** Left edge of column c in viewport coordinates (frozen columns do not scroll). */
  const colLeftInView = (c: number, left = liveLeft()) =>
    rowHeadW + (lefts[c] ?? 0) - (c < frozenCols ? 0 : left);
  const rowTopInView = (r: number, top = liveTop()) =>
    r < frozen ? HEAD + r * rowH : HEAD + frozenH + (r - frozen) * rowH - top;

  const hitTest = useCallback(
    (clientX: number, clientY: number): Hit | null => {
      const el = scrollerRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const vx = clientX - rect.left;
      const vy = clientY - rect.top;
      // Over the frozen strip the content does not scroll.
      const inFrozen = vx >= rowHeadW && vx < rowHeadW + frozenW;
      const contentX = vx - rowHeadW + (inFrozen ? 0 : el.scrollLeft);
      const c = colAt(contentX);
      let r: number;
      if (vy < HEAD) r = -1;
      else if (vy < HEAD + frozenH) r = Math.floor((vy - HEAD) / rowH);
      else r = frozen + Math.floor((vy - HEAD - frozenH + el.scrollTop) / rowH);
      r = Math.max(-1, Math.min(rowCount - 1, r));
      const inRowHead = vx < rowHeadW;
      const zone =
        r < 0 && inRowHead ? "corner" : r < 0 ? "colhead" : inRowHead ? "rowhead" : "cell";
      return { zone, r: Math.max(0, r), c, x: contentX, y: vy };
    },
    [HEAD, colAt, frozen, frozenH, frozenW, rowCount, rowH, rowHeadW],
  );

  const scrollIntoView = useCallback(
    (cell: Cell) => {
      const el = scrollerRef.current;
      if (!el) return;
      const x = lefts[cell.c] ?? 0;
      const w = widths[cell.c] ?? DEFAULT_W;
      const viewW = el.clientWidth - rowHeadW;
      // A frozen column is always in view; the others must clear the frozen strip.
      if (cell.c >= frozenCols) {
        if (x - frozenW < el.scrollLeft) el.scrollLeft = x - frozenW;
        else if (x + w > el.scrollLeft + viewW) el.scrollLeft = x + w - viewW;
      }
      if (cell.r >= frozen) {
        const y = (cell.r - frozen) * rowH;
        const viewH = el.clientHeight - HEAD - frozenH;
        if (y < el.scrollTop) el.scrollTop = y;
        else if (y + rowH > el.scrollTop + viewH) el.scrollTop = y + rowH - viewH;
      }
      // Render the new window in the same pass as the selection, not a frame later on the scroll event.
      readScroll.current();
    },
    [HEAD, frozen, frozenCols, frozenH, frozenW, lefts, rowH, widths, rowHeadW],
  );

  /**
   * Scroll position as React state. While nothing is positioned in viewport
   * coordinates (no editor, menu or callout), it moves in steps of half the
   * overscan, so a fling re-renders every few rows instead of every frame.
   * Positions read the live scrollTop/scrollLeft instead (liveTop/liveLeft).
   */
  const exactScroll = useRef(true);
  const scrollStep = useRef({ y: 32, x: 96 });
  const readScroll = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const read = () => {
      const exact = exactScroll.current;
      const { y, x } = scrollStep.current;
      const top = exact ? el.scrollTop : Math.floor(el.scrollTop / y) * y;
      const left = exact ? el.scrollLeft : Math.floor(el.scrollLeft / x) * x;
      const w = el.clientWidth;
      const h = el.clientHeight;
      setScroll((prev) =>
        prev.top === top && prev.left === left && prev.w === w && prev.h === h
          ? prev
          : { top, left, w, h },
      );
    };
    readScroll.current = read;
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
    };
  }, []);

  // ---- derived ---------------------------------------------------------------
  const colRef = useCallback(
    (c: number) => fileRef(columns[c]?.ref ?? columnLetters(c + 1)),
    [columns],
  );
  /** Column name as a screen reader user hears it in announcements. */
  const headerName = useCallback(
    (c: number) => columns[c]?.name ?? columns[c]?.ref ?? `column ${c + 1}`,
    [columns],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const rawAt = useCallback(
    (r: number, c: number) => view.rawById(rows[r]?.rowId ?? "", columns[c]?.colId ?? ""),
    [view, rows, columns],
  );
  const valueAt = useCallback(
    (r: number, c: number) => values.get(`${columns[c]?.ref ?? ""}@${rows[r]?.rowId ?? ""}`),
    [values, rows, columns],
  );
  const isEmpty = useCallback((r: number, c: number) => rawAt(r, c) === "", [rawAt]);
  // Top-level defs merged with the sheet's own; `values` changes whenever the doc does.
  const defs = useMemo(() => book.defs(sheetId), [book, sheetId, values]);

  // ---- undo ------------------------------------------------------------------
  // One manager per person for the workbook (props). A step remembers its tab and selection;
  // undoing a step of another tab switches to it (Google Sheets does the same).
  useEffect(() => {
    const added = (event: { stackItem: { meta: Map<string, unknown> } }) => {
      if (event.stackItem.meta.has("sheet")) return;
      event.stackItem.meta.set("sel", selRef.current);
      event.stackItem.meta.set("sheet", sheetId);
    };
    const popped = (event: { stackItem: { meta: Map<string, unknown> } }) => {
      const s = event.stackItem.meta.get("sel") as Selection | undefined;
      const at = event.stackItem.meta.get("sheet") as string | undefined;
      if (at && at !== sheetId) onStepElsewhere?.(at, s);
      else if (s) setSel(s);
    };
    undo.on("stack-item-added", added);
    undo.on("stack-item-popped", popped);
    return () => {
      undo.off("stack-item-added", added);
      undo.off("stack-item-popped", popped);
    };
  }, [undo, sheetId, onStepElsewhere]);
  const undoStep = useCallback(() => {
    if (!undo.canUndo()) return;
    const result = guardedUndo(doc, undo);
    if (result === "dropped")
      say("Can't undo: someone else moved or deleted that row or column since");
    else say("Undone");
  }, [doc, undo]);

  // ---- awareness (peers) -----------------------------------------------------
  // Spike 5's presence payload on the real collab session, with spike 6's ranges and the tab.
  useEffect(() => {
    if (!awareness || !user) return;
    const active = rows[sel.active.r];
    const col = columns[sel.active.c];
    if (awareness.getLocalState()?.user === undefined) awareness.setLocalStateField("user", user);
    const ranges: RangeRef[] = [];
    for (const range of sel.ranges) {
      const a = rows[range.r1]?.rowId;
      const b = rows[range.r2]?.rowId;
      const ca = columns[range.c1]?.colId;
      const cb = columns[range.c2]?.colId;
      if (a && b && ca && cb && (a !== b || ca !== cb))
        ranges.push({ anchor: { rowId: a, colId: ca }, head: { rowId: b, colId: cb } });
    }
    setLocalSheetPresence(awareness, {
      sheetId,
      active: active && col ? { rowId: active.rowId, colId: col.colId } : null,
      ranges,
      editing: !!edit,
    });
  }, [awareness, user, sel, rows, columns, sheetId, !!edit]);
  useEffect(() => {
    if (!awareness) return;
    const read = () => {
      const rowIdx = new Map(rows.map((row, i) => [row.rowId, i]));
      const colIdx = new Map(columns.map((col, i) => [col.colId, i]));
      const next: typeof peers = [];
      for (const peer of readPeerSheetPresence(awareness)) {
        if (peer.sheetId !== sheetId || !peer.active) continue;
        const r = rowIdx.get(peer.active.rowId);
        const c = colIdx.get(peer.active.colId);
        if (r === undefined || c === undefined) continue;
        const ranges: Range[] = [];
        for (const x of peer.ranges) {
          const a = rowIdx.get(x.anchor.rowId);
          const b = rowIdx.get(x.head.rowId);
          const ca = colIdx.get(x.anchor.colId);
          const cb = colIdx.get(x.head.colId);
          if (a !== undefined && b !== undefined && ca !== undefined && cb !== undefined)
            ranges.push(rangeOf({ r: a, c: ca }, { r: b, c: cb }));
        }
        next.push({
          clientId: peer.clientId,
          user: { id: String(peer.clientId), name: peer.name, color: peer.color },
          ranges,
          active: { r, c },
          editing: peer.editing,
        });
      }
      setPeers(next);
    };
    awareness.on("change", read);
    read();
    return () => awareness.off("change", read);
  }, [awareness, rows, columns, sheetId]);

  // ---- remote changes → screen reader digest (spike 8) ---------------------------
  const digestRef = useRef<RemoteDigest | null>(null);
  useEffect(() => {
    const d = new RemoteDigest(say, { windowMs: remoteWindowMs, cellEdits: announceRemoteEdits });
    digestRef.current = d;
    return () => d.dispose();
  }, [say, remoteWindowMs, announceRemoteEdits]);
  const peerNames = useRef(new Map<number, string>());
  useEffect(() => {
    if (!awareness) return;
    const seen = peerNames.current;
    awareness.getStates().forEach((st, id) => {
      const name = (st as { user?: User }).user?.name;
      if (name && id !== awareness.clientID) seen.set(id, name);
    });
    const onChange = ({
      added,
      updated,
      removed,
    }: {
      added: number[];
      updated: number[];
      removed: number[];
    }) => {
      for (const id of [...added, ...updated]) {
        if (id === awareness.clientID) continue;
        const name = (awareness.getStates().get(id) as { user?: User } | undefined)?.user?.name;
        if (name && !seen.has(id)) {
          seen.set(id, name);
          digestRef.current?.push({ kind: "join", who: name });
        }
      }
      for (const id of removed) {
        const name = seen.get(id);
        if (name) digestRef.current?.push({ kind: "leave", who: name });
        seen.delete(id);
      }
    };
    awareness.on("change", onChange);
    return () => awareness.off("change", onChange);
  }, [awareness]);
  // Spike 8's digest on spike 9's layout: this sheet's order arrays and row data.
  useEffect(() => {
    const p = view.parts;
    const author = (tr: Y.Transaction) => {
      for (const [client, clock] of tr.afterState) {
        if ((tr.beforeState.get(client) ?? 0) < clock)
          return peerNames.current.get(client) ?? "Someone";
      }
      return "Someone";
    };
    const onRows = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => {
      if (tr.local) return;
      const who = author(tr);
      const act = selRef.current.active;
      const activeRowId = rowsRef.current[act.r]?.rowId;
      const activeColId = columnsRef.current[act.c]?.colId;
      let cells = 0;
      let inserted = 0;
      let deleted = 0;
      for (const ev of events) {
        if (ev.target === p.rowData) {
          // Rows by id: an added key is an inserted row, a removed key a deleted row.
          for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) {
            if (p.rowData.has(key)) inserted += 1;
            else deleted += 1;
          }
        } else if (ev.target instanceof Y.Map && ev.target.parent === p.rowData) {
          const rowId = ev.path[0] as string;
          for (const key of (ev as Y.YMapEvent<unknown>).keysChanged) {
            if (rowId === activeRowId && key === activeColId && !editRef.current) {
              const raw = String(ev.target.get(key) ?? "");
              digestRef.current?.push({
                kind: "here",
                who,
                place: "this cell",
                value: raw.startsWith("=") ? "a formula" : raw,
              });
            } else cells += 1;
          }
        }
      }
      if (inserted || deleted) digestRef.current?.push({ kind: "rows", who, inserted, deleted });
      if (cells) digestRef.current?.push({ kind: "cells", who, count: cells });
    };
    const onCols = (ev: Y.YMapEvent<Y.Map<unknown>>, tr: Y.Transaction) => {
      if (tr.local) return;
      let inserted = 0;
      let deleted = 0;
      for (const key of ev.keysChanged) {
        if (p.colData.has(key)) inserted += 1;
        else deleted += 1;
      }
      if (inserted || deleted)
        digestRef.current?.push({ kind: "cols", who: author(tr), inserted, deleted });
    };
    p.rowData.observeDeep(onRows);
    p.colData.observe(onCols);
    return () => {
      p.rowData.unobserveDeep(onRows);
      p.colData.unobserve(onCols);
    };
  }, [view]);

  // ---- focus helpers -----------------------------------------------------------
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** The grid (not the formula bar or name box) owns focus, or should get it back after a re-render. */
  const gridOwnsFocus = useRef(false);
  /** focusGrid() was called; the next render must put focus on the active cell. */
  const wantFocus = useRef(false);
  const activeCellEl = () =>
    document.getElementById(`${gridId}-cell-${selRef.current.active.r}-${selRef.current.active.c}`);
  const focusGrid = useCallback(() => {
    gridOwnsFocus.current = true;
    if (!cellFocus) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    // Cell focus: focus the active gridcell now; the layout effect below repeats it after the render.
    wantFocus.current = true;
    const el = activeCellEl();
    el?.focus({ preventScroll: true });
    if (el && document.activeElement === el) wantFocus.current = false;
    // gridId and selRef are stable.
  }, [cellFocus]);
  /** The latest focusGrid, for timers set at mount (the rows may have loaded since). */
  const focusGridRef = useRef(focusGrid);
  focusGridRef.current = focusGrid;
  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2200);
  }, []);

  const select = useCallback(
    (next: Selection, reveal: Cell | null = next.active) => {
      setSel(next);
      if (reveal) scrollIntoView(reveal);
    },
    [scrollIntoView],
  );

  // ---- editing ---------------------------------------------------------------
  const fileFormAt = useCallback(
    (r: number, c: number) => readSnap(book, sheetId).toFile(rawAt(r, c)),
    [doc, rawAt],
  );

  const startEdit = useCallback(
    (
      mode: EditState["mode"],
      initial?: string,
      source: EditState["source"] = "cell",
      listAll = false,
    ) => {
      if (blockedWrite()) return;
      const { r, c } = selRef.current.active;
      if (!rows[r] || !columns[c]) return;
      const draft = initial ?? fileFormAt(r, c);
      const values = listAll ? listValues(columns[c]?.validate?.list, defs) : null;
      scrollIntoView({ r, c });
      setEdit({
        r,
        c,
        mode,
        draft,
        caret: draft.length,
        picked: 0,
        pickAnchor: null,
        pickCursor: null,
        source,
        listFrom: values ? draft : null,
      });
      setAcDismissed(null);
      // The dropdown opens on the cell's own value.
      setAcIndex(values ? Math.max(0, values.indexOf(draft)) : 0);
      caretSync.current = true;
    },
    [rows, columns, defs, fileFormAt, scrollIntoView],
  );

  const commit = useCallback(
    (moveDir: Dir | null) => {
      if (readOnlyRef.current) return void setEdit(null);
      const e = editRef.current;
      if (!e) return;
      // Focus moves below; a blur handler must not commit this edit a second time.
      editRef.current = null;
      const snap = readSnap(book, sheetId);
      const rowId = snap.rowIds[e.r];
      const colId = snap.colIds[e.c];
      if (rowId && colId) {
        const value = e.draft.startsWith("=") ? snap.toId(e.draft) : e.draft;
        if (value !== snap.raw(e.r, e.c)) writeCells(sheet, [{ rowId, colId, value }]);
      }
      setEdit(null);
      setAnts(null);
      if (moveDir) {
        const s = selRef.current;
        select(cycleWithin(s, moveDir, bounds));
      }
      focusGrid();
    },
    [doc, bounds, select, focusGrid],
  );

  const cancel = useCallback(() => {
    setEdit(null);
    say("Edit cancelled");
    focusGrid();
  }, [focusGrid, say]);

  /** Keep the editor's draft pointing at the same rows when peers insert or delete rows. */
  const idDraft = useRef<string | null>(null);
  useEffect(() => {
    idDraft.current =
      edit && edit.draft.startsWith("=") ? readSnap(book, sheetId).toId(edit.draft) : null;
    // Only the draft text matters here.
  }, [edit?.draft, doc]);
  const rowKey = useMemo(() => rows.map((row) => row.rowId).join(","), [rows]);
  const colKey = useMemo(() => columns.map((col) => col.colId).join(","), [columns]);
  const prevShape = useRef({ rowKey, colKey, rows, columns });
  useEffect(() => {
    const before = prevShape.current;
    if (before.rowKey === rowKey && before.colKey === colKey) return;
    prevShape.current = { rowKey, colKey, rows, columns };
    const e = editRef.current;
    if (!e) return;
    // Integration (spike 5's EditBase case): the open editor belongs to a cell by id, not by
    // position. When a peer inserts, deletes or moves rows/columns, follow the cell, so Enter
    // writes where the person started typing. The selection is still positional otherwise.
    const rowId = before.rows[e.r]?.rowId;
    const colId = before.columns[e.c]?.colId;
    const r = rowId === undefined ? -1 : rows.findIndex((row) => row.rowId === rowId);
    const c = colId === undefined ? -1 : columns.findIndex((col) => col.colId === colId);
    if (r < 0 || c < 0) {
      // The cell is gone (a peer deleted its row or column): drop the edit, say so.
      editRef.current = null;
      setEdit(null);
      say("Edit cancelled: someone else deleted this row or column");
      return;
    }
    const draft = idDraft.current ? readSnap(book, sheetId).toFile(idDraft.current) : e.draft;
    if (r === e.r && c === e.c && draft === e.draft) return;
    const next = { ...e, r, c, draft, caret: Math.min(e.caret, draft.length) };
    editRef.current = next;
    setEdit(next);
    if (r !== e.r || c !== e.c) {
      const moved = single({ r, c });
      selRef.current = moved;
      setSel(moved);
    }
  }, [rowKey, colKey, doc]);

  // Put the caret where the model says after programmatic changes.
  useLayoutEffect(() => {
    if (!edit || !caretSync.current) return;
    caretSync.current = false;
    const el = edit.source === "bar" ? barRef.current : inputRef.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    el.setSelectionRange(edit.caret, edit.caret);
  }, [edit]);

  const resolver: RefResolver = useCallback(
    (ident: string) => {
      // `@prijs` is this row; a bare column (`prijs`) the whole column.
      const here = ident.startsWith("@");
      const plain = (here ? ident.slice(1) : ident).replaceAll("$", "");
      const unq = plain.startsWith("'")
        ? plain.replace(
            /^'((?:[^']|'')*)'?(\d*)$/,
            (_m, a: string, d: string) => `${a.replaceAll("''", "'")}${d}`,
          )
        : plain;
      const colIdx = columns.findIndex((col) => col.ref === unq || col.ref === plain);
      if (here)
        return colIdx < 0 ? null : { r: editRef.current?.r ?? selRef.current.active.r, c: colIdx };
      const snap = readSnap(book, sheetId);
      if (colIdx >= 0)
        return snap.rowIndex.size === 0 ? null : { r: 0, c: colIdx, r2: snap.rowIndex.size - 1 };
      const id = snap.toId(`=${ident}`);
      const at = id.lastIndexOf("@");
      if (at < 0) return null;
      let col = id.slice(1, at).replace(/^\$/, "");
      if (col.startsWith("'")) col = col.slice(1, -1).replaceAll("''", "'");
      const rowId = id.slice(at + 1).replace(/^\$/, "");
      const r = snap.rowIndex.get(rowId);
      const c = snap.colRefs.indexOf(col);
      return r === undefined || c < 0 ? null : { r, c };
    },
    [columns, doc],
  );

  const segs: Segment[] = useMemo(
    () => (edit ? segments(edit.draft, resolver) : []),
    [edit, resolver],
  );
  const highlights = useMemo(() => refHighlights(segs), [segs]);
  const suggestions = useMemo(() => {
    if (!edit || edit.draft === acDismissed) return null;
    // A column with allowed values completes plain values from that list.
    const values = edit.draft.startsWith("=")
      ? null
      : listValues(columns[edit.c]?.validate?.list, defs);
    if (values) return valueSuggestions(edit.draft, values, edit.listFrom === edit.draft);
    return suggest(edit.draft, edit.caret, columns, defs);
  }, [edit, acDismissed, columns, defs]);
  const sigHelp = useMemo(() => (edit ? signatureAt(edit.draft, edit.caret) : null), [edit]);
  // `=prijs*2`: a whole column where one value is expected; most likely `@prijs` was meant.
  const isColumnRef = useCallback(
    (ref: string) => columns.some((col) => col.ref === ref),
    [columns],
  );
  const columnHint = useMemo(
    () => (edit ? wholeColumnWhereValue(edit.draft, isColumnRef) : null),
    [edit, isColumnRef],
  );
  useEffect(() => {
    setAcPicked(false);
  }, [suggestions?.token, suggestions?.passive]);

  const pick = useCallback(
    (range: Range, cursor: Cell, anchor: Cell | null) => {
      const e = editRef.current;
      if (!e) return;
      const text = refText(range, e.r, colRef);
      const next = insertAt(e.draft, e.caret, e.picked, text);
      caretSync.current = true;
      setEdit({
        ...e,
        draft: next.draft,
        caret: next.caret,
        picked: text.length,
        pickCursor: cursor,
        pickAnchor: anchor,
      });
      // The input's value changed under the caret; screen readers do not reliably read that.
      say(
        `${text}, ${range.r1 === range.r2 && range.c1 === range.c2 ? cellPlace(headerName(cursor.c), cursor.r) : "range"}`,
      );
    },
    [colRef, headerName, say],
  );

  const acceptSuggestion = useCallback(
    (index: number, moveDir: Dir | null = null) => {
      const e = editRef.current;
      const s = suggestions;
      const item = s?.items[index];
      if (!e || !s || !item) return;
      if (item.kind === "value") {
        // An allowed value is the whole cell: choosing it saves, as a dropdown does.
        editRef.current = { ...e, draft: item.insert };
        setAcIndex(0);
        commit(moveDir);
        return;
      }
      const next = insertAt(e.draft, e.caret, s.token.length, item.insert);
      caretSync.current = true;
      setEdit({ ...e, draft: next.draft, caret: next.caret, picked: 0 });
      setAcIndex(0);
    },
    [suggestions, commit],
  );

  // ---- mutations -------------------------------------------------------------
  const clearRanges = useCallback(
    (ranges: Range[]) => {
      if (blockedWrite()) return;
      const snap = readSnap(book, sheetId);
      const writes: CellWrite[] = [];
      for (const range of ranges) {
        for (let r = range.r1; r <= range.r2; r += 1) {
          for (let c = range.c1; c <= range.c2; c += 1) {
            if (snap.raw(r, c) !== "")
              writes.push({ rowId: snap.rowIds[r] ?? "", colId: snap.colIds[c] ?? "", value: "" });
          }
        }
      }
      writeCells(sheet, writes);
      (writes.length > 1 ? act : say)(
        writes.length
          ? `Cleared ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to clear",
      );
    },
    [doc, say],
  );

  const applyFill = useCallback(
    (src: Range, target: Range, increment: boolean) => {
      if (blockedWrite()) return;
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const writes: CellWrite[] = [];
      const put = (r: number, c: number, value: string) => {
        const rowId = snap.rowIds[r];
        const colId = snap.colIds[c];
        if (rowId && colId) writes.push({ rowId, colId, value });
      };
      const n = src.r2 - src.r1 + 1;
      const m = src.c2 - src.c1 + 1;
      if (target.r2 > src.r2 || target.r1 < src.r1) {
        const down = target.r2 > src.r2;
        const k = down ? target.r2 - src.r2 : src.r1 - target.r1;
        const positions = Array.from({ length: k }, (_, i) => (down ? n + i : -1 - i));
        for (let c = src.c1; c <= src.c2; c += 1) {
          const source = Array.from({ length: n }, (_, i) => snap.raw(src.r1 + i, c));
          const out = fillSeries(source, positions, (f, steps) => shiftFormula(f, steps, 0, ctx), {
            increment,
          });
          out.forEach((v, i) => put(src.r1 + (positions[i] ?? 0), c, v));
        }
      } else if (target.c2 > src.c2 || target.c1 < src.c1) {
        const right = target.c2 > src.c2;
        const k = right ? target.c2 - src.c2 : src.c1 - target.c1;
        const positions = Array.from({ length: k }, (_, i) => (right ? m + i : -1 - i));
        for (let r = src.r1; r <= src.r2; r += 1) {
          const source = Array.from({ length: m }, (_, j) => snap.raw(r, src.c1 + j));
          const out = fillSeries(source, positions, (f, steps) => shiftFormula(f, 0, steps, ctx), {
            increment,
          });
          out.forEach((v, i) => put(r, src.c1 + (positions[i] ?? 0), v));
        }
      }
      writeCells(sheet, writes);
      setSel((s) => ({ ...s, anchor: { r: target.r1, c: target.c1 }, ranges: [target] }));
      act(`Filled ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`);
    },
    [doc, say],
  );

  /** Double-click on the fill handle: fill down as far as the neighbouring column has data. */
  const fillDownToNeighbour = useCallback(() => {
    if (blockedWrite()) return;
    const src = lastRange(selRef.current);
    const snap = readSnap(book, sheetId);
    const filled = (r: number, c: number) =>
      c >= 0 && c < snap.colIds.length && snap.raw(r, c) !== "";
    const neighbour = filled(src.r2 + 1, src.c1 - 1)
      ? src.c1 - 1
      : filled(src.r2 + 1, src.c2 + 1)
        ? src.c2 + 1
        : -1;
    if (neighbour < 0) return;
    let end = src.r2;
    while (end + 1 < snap.rowIds.length && filled(end + 1, neighbour)) end += 1;
    if (end > src.r2) applyFill(src, { ...src, r2: end }, false);
  }, [doc, applyFill]);

  /** Cmd/Ctrl+D and +R: copy the first row/column of the range into the rest (Excel). */
  const fillCopy = useCallback(
    (axis: "down" | "right") => {
      if (blockedWrite()) return;
      const range = lastRange(selRef.current);
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const writes: CellWrite[] = [];
      if (axis === "down") {
        const srcRow = range.r1 === range.r2 ? range.r1 - 1 : range.r1;
        if (srcRow < 0) return;
        for (let r = srcRow + 1; r <= range.r2; r += 1)
          for (let c = range.c1; c <= range.c2; c += 1) {
            const v = snap.raw(srcRow, c);
            writes.push({
              rowId: snap.rowIds[r] ?? "",
              colId: snap.colIds[c] ?? "",
              value: shiftFormula(v, r - srcRow, 0, ctx),
            });
          }
      } else {
        const srcCol = range.c1 === range.c2 ? range.c1 - 1 : range.c1;
        if (srcCol < 0) return;
        for (let r = range.r1; r <= range.r2; r += 1)
          for (let c = srcCol + 1; c <= range.c2; c += 1) {
            const v = snap.raw(r, srcCol);
            writes.push({
              rowId: snap.rowIds[r] ?? "",
              colId: snap.colIds[c] ?? "",
              value: shiftFormula(v, 0, c - srcCol, ctx),
            });
          }
      }
      writeCells(sheet, writes);
      (writes.length ? act : say)(
        writes.length
          ? `Filled ${axis} ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to fill",
      );
    },
    [doc, say],
  );

  // ---- clipboard -------------------------------------------------------------
  const buildClip = useCallback(
    (cut: boolean): { clip: YcsvClip; display: string[][] } | null => {
      const s = selRef.current;
      if (s.ranges.length > 1) {
        flash("Copy works on one range at a time.");
        return null;
      }
      const range = lastRange(s);
      const snap = readSnap(book, sheetId);
      const cells: string[][] = [];
      const vals: string[][] = [];
      const display: string[][] = [];
      for (let r = range.r1; r <= range.r2; r += 1) {
        const rc: string[] = [];
        const rv: string[] = [];
        const rd: string[] = [];
        for (let c = range.c1; c <= range.c2; c += 1) {
          rc.push(snap.raw(r, c));
          const v = valueAt(r, c);
          rv.push(valueToString(v));
          const col = columns[c];
          rd.push(v === undefined || !col ? "" : showValue(v, col));
        }
        cells.push(rc);
        vals.push(rv);
        display.push(rd);
      }
      const clip: YcsvClip = {
        v: 1,
        cells,
        values: vals,
        origin: { r: range.r1, c: range.c1 },
        doc: doc.guid,
        wholeRows: isWholeRows(range, bounds),
        wholeCols: isWholeCols(range, bounds),
        cut,
      };
      return { clip, display };
    },
    [doc, valueAt, columns, bounds, flash],
  );

  const onCopyOrCut = useCallback(
    (event: ClipboardEvent<HTMLInputElement>, cut: boolean) => {
      if (editRef.current) return;
      event.preventDefault();
      if (cut && blockedWrite()) return;
      const built = buildClip(cut);
      if (!built) return;
      event.clipboardData.setData("text/plain", toTsv(built.display));
      event.clipboardData.setData("text/html", toHtml(built.display, built.clip));
      clipRef.current = built.clip;
      setAnts(lastRange(selRef.current));
      say(cut ? "Cut" : "Copied");
    },
    [buildClip],
  );

  const doPaste = useCallback(
    (incoming: Incoming | null, valuesOnly: boolean, insert: "rows" | "cols" | null = null) => {
      if (blockedWrite()) return;
      if (!incoming) return;
      const target = lastRange(selRef.current);
      const commaDecimal = (columns[target.c1]?.locale ?? navigator.language).startsWith("nl");
      let pasted: Range | null = null;
      doc.transact(() => {
        if (insert) {
          const h = incoming.kind === "ycsv" ? incoming.clip.cells.length : incoming.rows.length;
          const w =
            incoming.kind === "ycsv"
              ? (incoming.clip.cells[0]?.length ?? 0)
              : Math.max(...incoming.rows.map((r) => r.length));
          if (insert === "rows") insertRows(sheet, target.r1, h);
          else insertColumns(sheet, target.c1, w);
        }
        let snap = readSnap(book, sheetId);
        const ctx = {
          colRefs: snap.colRefs,
          rowIds: snap.rowIds,
          rowIndex: snap.rowIndex,
          docId: doc.guid,
          toId: snap.toId,
          refAt: (r: number, c: number, absRow: boolean, absCol: boolean) => {
            const ref = snap.colRefs[c];
            const rowId = snap.rowIds[r];
            if (!ref || !rowId) return null;
            return `${absCol ? "$" : ""}${fileRef(ref)}@${absRow ? "$" : ""}${rowId}`;
          },
        };
        const effectiveTarget =
          insert === "rows" || insert === "cols"
            ? { ...target, r2: target.r1, c2: target.c1 }
            : target;
        const plan = planPaste(incoming, effectiveTarget, ctx, { valuesOnly, commaDecimal });
        if (!plan) return;
        const h = plan.block.length;
        const w = plan.block[0]?.length ?? 0;
        // Grow the sheet when the block runs past the edge.
        const needRows = plan.at.r + h - snap.rowIds.length;
        const needCols = plan.at.c + w - snap.colIds.length;
        if (needRows > 0) insertRows(sheet, snap.rowIds.length, needRows);
        if (needCols > 0) insertColumns(sheet, snap.colIds.length, needCols);
        if (needRows > 0 || needCols > 0) snap = readSnap(book, sheetId);
        const writes: CellWrite[] = [];
        const dest = { r1: plan.at.r, c1: plan.at.c, r2: plan.at.r + h - 1, c2: plan.at.c + w - 1 };
        if (plan.clearSource) {
          const src = plan.clearSource;
          for (let r = src.r1; r <= src.r2; r += 1)
            for (let c = src.c1; c <= src.c2; c += 1)
              if (!inRange(dest, r, c))
                writes.push({
                  rowId: snap.rowIds[r] ?? "",
                  colId: snap.colIds[c] ?? "",
                  value: "",
                });
        }
        plan.block.forEach((row, i) =>
          row.forEach((value, j) =>
            writes.push({
              rowId: snap.rowIds[plan.at.r + i] ?? "",
              colId: snap.colIds[plan.at.c + j] ?? "",
              value,
            }),
          ),
        );
        writeCells(sheet, writes);
        pasted = dest;
      }, LOCAL);
      if (pasted) {
        const p = pasted as Range;
        setSel({ active: { r: p.r1, c: p.c1 }, anchor: { r: p.r1, c: p.c1 }, ranges: [p] });
        if (clipRef.current?.cut) {
          clipRef.current = null;
          setAnts(null);
        }
        act(`Pasted ${p.r2 - p.r1 + 1} by ${p.c2 - p.c1 + 1}`);
      }
    },
    [doc, columns],
  );

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLInputElement>) => {
      if (editRef.current) return;
      event.preventDefault();
      const html = event.clipboardData.getData("text/html");
      const text = event.clipboardData.getData("text/plain");
      doPaste(readIncoming(html, text), valuesOnlyNext.current);
      valuesOnlyNext.current = false;
    },
    [doPaste],
  );

  /** Menu paste: the async Clipboard API (asks permission; Firefox/Safari show their own Paste button). */
  const pasteFromMenu = useCallback(
    async (valuesOnly: boolean, insert: "rows" | "cols" | null = null) => {
      try {
        let html = "";
        let text = "";
        if (navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (item.types.includes("text/html"))
              html = await (await item.getType("text/html")).text();
            if (item.types.includes("text/plain"))
              text = await (await item.getType("text/plain")).text();
          }
        } else text = await navigator.clipboard.readText();
        doPaste(readIncoming(html, text), valuesOnly, insert);
      } catch {
        // No system clipboard access (no permission, or Safari's Paste callout was
        // dismissed). A copy made in this sheet can still be pasted from memory.
        const clip = clipRef.current;
        if (clip) doPaste({ kind: "ycsv", clip, grid: clip.values }, valuesOnly, insert);
        else
          flash(
            coarse
              ? "Paste is blocked. Allow clipboard access and try again."
              : `Use ${MOD}V to paste. This browser blocks paste from the menu.`,
          );
      }
      focusGrid();
    },
    [doPaste, flash, focusGrid, coarse],
  );

  const copyFromMenu = useCallback(
    async (cut: boolean) => {
      const built = buildClip(cut);
      if (!built) return;
      clipRef.current = built.clip;
      setAnts(lastRange(selRef.current));
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([toTsv(built.display)], { type: "text/plain" }),
            "text/html": new Blob([toHtml(built.display, built.clip)], { type: "text/html" }),
          }),
        ]);
        say(cut ? "Cut" : "Copied");
      } catch {
        // The copy still works inside this sheet (clipRef); only other apps miss it.
        flash(
          coarse
            ? "Copied in this sheet only. The browser blocked the system clipboard."
            : `Use ${MOD}C to copy. This browser blocks copy from the menu.`,
        );
      }
      focusGrid();
    },
    [buildClip, flash, focusGrid, coarse],
  );

  // ---- row / column ops ------------------------------------------------------
  const autoFit = useCallback(
    (cs: number[]) => {
      if (blockedWrite()) return;
      doc.transact(() => {
        for (const c of cs) {
          const col = columns[c];
          if (!col) continue;
          let w =
            textWidth(col.name ?? col.ref, "500 14px system-ui") +
            textWidth(col.name && col.name !== col.ref ? col.ref : "", "11px system-ui") +
            32;
          for (let r = 0; r < rows.length; r += 1) {
            const v = valueAt(r, c);
            if (v === undefined || v === "") continue;
            w = Math.max(w, textWidth(showValue(v, col)) + 18);
          }
          setColumnWidth(sheet, col.colId, Math.max(48, Math.min(600, Math.ceil(w))));
        }
      }, LOCAL);
    },
    [doc, columns, rows, valueAt],
  );

  const insertRowsAt = (at: number, count: number) => {
    if (blockedWrite()) return;
    insertRows(sheet, at, count);
    select(selectRows(at, at + count - 1, { rows: rowCount + count, cols: colCount }), null);
    say(`Inserted ${count === 1 ? "1 row" : `${count} rows`} at row ${at + 1}`);
  };
  /** After Add row: once the new row is drawn, scroll to the end so the button stays in view. */
  const revealEnd = useRef(false);
  useLayoutEffect(() => {
    if (!revealEnd.current) return;
    revealEnd.current = false;
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rowCount]);
  /** The add buttons sit inside the scroller: keep their press away from cell selection. */
  const stopGrid = (e: ReactPointerEvent) => e.stopPropagation();
  const insertColsAt = (at: number, count: number) => {
    if (blockedWrite()) return;
    insertColumns(sheet, at, count);
    select(selectCols(at, at + count - 1, { rows: rowCount, cols: colCount + count }), null);
    say(`Inserted ${count === 1 ? "1 column" : `${count} columns`}`);
  };
  /** Keyboard route for what header drag does with the mouse. */
  const moveSelected = (axis: "row" | "col", delta: -1 | 1) => {
    if (blockedWrite()) return;
    const range = lastRange(selRef.current);
    const from = axis === "row" ? range.r1 : range.c1;
    const count = axis === "row" ? range.r2 - range.r1 + 1 : range.c2 - range.c1 + 1;
    const max = axis === "row" ? rowCount : colCount;
    const start = from + delta;
    if (start < 0 || start + count > max) {
      say(`Cannot move ${axis === "row" ? "rows" : "columns"} further`);
      return;
    }
    const to = delta < 0 ? from - 1 : from + count + 1;
    if (axis === "row") {
      moveRows(sheet, from, count, to);
      // Integration: spike 8's keyboard route and spike 7's menu route were two copies; one now.
      select(selectRows(start, start + count - 1, bounds, selRef.current.active.c), {
        r: start,
        c: selRef.current.active.c,
      });
      say(`Moved to row ${start + 1}`);
    } else {
      moveColumns(sheet, from, count, to);
      select(selectCols(start, start + count - 1, bounds, selRef.current.active.r), {
        r: selRef.current.active.r,
        c: start,
      });
      say(`Moved to column ${start + 1}`);
    }
  };
  /** Keyboard route for fill-handle drags: extend the series at the top of the range into the rest. */
  const fillSeriesDown = () => {
    if (blockedWrite()) return;
    const range = lastRange(selRef.current);
    let end = range.r1;
    while (end + 1 < range.r2 && rawAt(end + 1, range.c1) !== "") end += 1;
    if (end >= range.r2) {
      say("Select the series and the empty cells to fill");
      return;
    }
    applyFill({ ...range, r2: end }, range, false);
  };
  const deleteSelectedRows = () => {
    if (blockedWrite()) return;
    const idx = new Set<number>();
    for (const range of selRef.current.ranges)
      for (let r = range.r1; r <= range.r2; r += 1) idx.add(r);
    deleteRows(sheet, [...idx]);
    setSel(single({ r: Math.min(...idx), c: selRef.current.active.c }));
    act(`Deleted ${idx.size === 1 ? "1 row" : `${idx.size} rows`}`);
  };
  const deleteSelectedCols = () => {
    if (blockedWrite()) return;
    const idx = new Set<number>();
    for (const range of selRef.current.ranges)
      for (let c = range.c1; c <= range.c2; c += 1) idx.add(c);
    deleteColumns(sheet, [...idx]);
    setSel(single({ r: selRef.current.active.r, c: Math.min(...idx) }));
    act(`Deleted ${idx.size === 1 ? "1 column" : `${idx.size} columns`}`);
  };

  // ---- menu ------------------------------------------------------------------
  /**
   * Sort the sheet's rows by one column, on the values people see (a formula by its result).
   * Frozen rows stay on top. The order is the file's: everyone sees it, Undo takes it back.
   */
  const sortBy = (c: number, descending: boolean) => {
    if (blockedWrite()) return;
    const col = columns[c];
    if (!col) return;
    const snap = readSnap(book, sheetId);
    const byRow = new Map(snap.rowIds.map((rowId, r) => [rowId, valueAt(r, c)]));
    const changed = sortRows(sheet, col.colId, descending, {
      keep: frozen,
      valueFor: (rowId) => byRow.get(rowId),
    });
    const how = `${headerName(c)}, ${descending ? "Z to A" : "A to Z"}`;
    if (changed) act(`Sorted by ${how}`);
    else say(`Already sorted by ${how}`);
  };

  const openMenuAt = (x: number, y: number, kind: "cell" | "row" | "col") =>
    // Under a finger, open below the contact point so the lifting finger does not land on an item.
    setMenu({ x, y: lastPointer.current === "touch" ? y + 28 : y, kind });

  const menuItems = (kind: "cell" | "row" | "col"): MenuItem[] => {
    if (readOnly)
      return [
        {
          id: "copy",
          label: "Copy",
          shortcut: `${MOD}C`,
          onSelect: () => void copyFromMenu(false),
        },
      ];
    const range = lastRange(sel);
    const rowsN = range.r2 - range.r1 + 1;
    const colsN = range.c2 - range.c1 + 1;
    const plural = (n: number, one: string, many: string) =>
      n === 1 ? `1 ${one}` : `${n} ${many}`;
    const clip = clipRef.current;
    const items: MenuItem[] = [
      { id: "cut", label: "Cut", shortcut: `${MOD}X`, onSelect: () => void copyFromMenu(true) },
      { id: "copy", label: "Copy", shortcut: `${MOD}C`, onSelect: () => void copyFromMenu(false) },
      {
        id: "paste",
        label: "Paste",
        shortcut: `${MOD}V`,
        onSelect: () => void pasteFromMenu(false),
      },
      {
        id: "paste-values",
        label: "Paste values only",
        shortcut: `${isMac ? "⇧⌘" : "Ctrl+Shift+"}V`,
        onSelect: () => void pasteFromMenu(true),
      },
      "sep",
    ];
    if (coarse && kind === "cell") {
      // No ⌘D / ⌘R on a phone keyboard; variant B also has no always-on fill handle.
      if (touchVariant === "b")
        items.push({
          id: "fill-drag",
          label: "Fill…",
          onSelect: () => setFillFor(lastRange(selRef.current)),
        });
      items.push(
        {
          id: "fill-down",
          label: "Fill down",
          disabled: range.r1 === range.r2 && range.r1 === 0,
          onSelect: () => fillCopy("down"),
        },
        {
          id: "fill-right",
          label: "Fill right",
          disabled: range.c1 === range.c2 && range.c1 === 0,
          onSelect: () => fillCopy("right"),
        },
        "sep",
      );
    }
    if (coarse && kind === "row") {
      items.push(
        {
          id: "move-rows-up",
          label: rowsN === 1 ? "Move row up" : "Move rows up",
          disabled: range.r1 === 0,
          onSelect: () => moveSelected("row", -1),
        },
        {
          id: "move-rows-down",
          label: rowsN === 1 ? "Move row down" : "Move rows down",
          disabled: range.r2 >= rowCount - 1,
          onSelect: () => moveSelected("row", 1),
        },
      );
    }
    if (coarse && kind === "col") {
      items.push(
        {
          id: "move-cols-left",
          label: colsN === 1 ? "Move column left" : "Move columns left",
          disabled: range.c1 === 0,
          onSelect: () => moveSelected("col", -1),
        },
        {
          id: "move-cols-right",
          label: colsN === 1 ? "Move column right" : "Move columns right",
          disabled: range.c2 >= colCount - 1,
          onSelect: () => moveSelected("col", 1),
        },
      );
    }
    if (kind !== "col") {
      items.push(
        {
          id: "insert-rows-above",
          label: `Insert ${plural(rowsN, "row", "rows")} above`,
          // ⌥⌘= / ⌥⌘− act on rows unless whole columns are selected (onKeyDown).
          shortcut: `${isMac ? "⌥⌘" : "Ctrl+Alt+"}=`,
          onSelect: () => insertRowsAt(range.r1, rowsN),
        },
        {
          id: "insert-rows-below",
          label: `Insert ${plural(rowsN, "row", "rows")} below`,
          onSelect: () => insertRowsAt(range.r2 + 1, rowsN),
        },
      );
      if (clip?.wholeRows)
        items.push({
          id: "insert-copied-rows",
          label: "Insert copied rows above",
          onSelect: () => void pasteFromMenu(false, "rows"),
        });
      items.push({
        id: "delete-rows",
        label: `Delete ${plural(rowsN, "row", "rows")}`,
        shortcut: `${isMac ? "⌥⌘" : "Ctrl+Alt+"}−`,
        onSelect: deleteSelectedRows,
      });
    }
    if (kind !== "row") {
      items.push(
        {
          id: "insert-cols-left",
          label: `Insert ${plural(colsN, "column", "columns")} left`,
          shortcut: kind === "col" ? `${isMac ? "⌥⌘" : "Ctrl+Alt+"}=` : undefined,
          onSelect: () => insertColsAt(range.c1, colsN),
        },
        {
          id: "insert-cols-right",
          label: `Insert ${plural(colsN, "column", "columns")} right`,
          onSelect: () => insertColsAt(range.c2 + 1, colsN),
        },
      );
      if (clip?.wholeCols)
        items.push({
          id: "insert-copied-cols",
          label: "Insert copied columns left",
          onSelect: () => void pasteFromMenu(false, "cols"),
        });
      items.push({
        id: "delete-cols",
        label: `Delete ${plural(colsN, "column", "columns")}`,
        shortcut: kind === "col" ? `${isMac ? "⌥⌘" : "Ctrl+Alt+"}−` : undefined,
        onSelect: deleteSelectedCols,
      });
    }
    items.push("sep", {
      id: "clear",
      label: "Clear contents",
      shortcut: "Delete",
      onSelect: () => clearRanges(sel.ranges),
    });
    // Spike 8: keyboard routes for what is otherwise mouse-only (fill handle, header drag, resize).
    if (kind === "cell") {
      items.push(
        {
          id: "fill-down",
          label: "Fill down",
          shortcut: `${MOD}D`,
          onSelect: () => fillCopy("down"),
        },
        {
          id: "fill-right",
          label: "Fill right",
          shortcut: `${MOD}R`,
          onSelect: () => fillCopy("right"),
        },
        {
          id: "fill-series",
          label: "Fill series down",
          disabled: rowsN < 2,
          onSelect: fillSeriesDown,
        },
        { id: "fill-to-data", label: "Fill down to end of data", onSelect: fillDownToNeighbour },
      );
    }
    // Integration: spike 7 already put the move items at the top of a header menu on touch.
    if (kind !== "col" && !(coarse && kind === "row")) {
      items.push(
        {
          id: "move-rows-up",
          label: rowsN === 1 ? "Move row up" : "Move rows up",
          shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}↑`,
          disabled: range.r1 === 0,
          onSelect: () => moveSelected("row", -1),
        },
        {
          id: "move-rows-down",
          label: rowsN === 1 ? "Move row down" : "Move rows down",
          shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}↓`,
          disabled: range.r2 >= rowCount - 1,
          onSelect: () => moveSelected("row", 1),
        },
      );
    }
    if (kind !== "row") {
      if (!(coarse && kind === "col"))
        items.push(
          {
            id: "move-cols-left",
            label: colsN === 1 ? "Move column left" : "Move columns left",
            shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}←`,
            disabled: range.c1 === 0,
            onSelect: () => moveSelected("col", -1),
          },
          {
            id: "move-cols-right",
            label: colsN === 1 ? "Move column right" : "Move columns right",
            shortcut: `${isMac ? "⌥⇧" : "Alt+Shift+"}→`,
            disabled: range.c2 >= colCount - 1,
            onSelect: () => moveSelected("col", 1),
          },
        );
      items.push({
        id: "col-width",
        label: "Column width…",
        onSelect: () =>
          setWidthDialog({ cols: Array.from({ length: colsN }, (_, i) => range.c1 + i) }),
      });
    }
    if (kind !== "row" && colsN === 1)
      items.push(
        "sep",
        {
          id: "sort-asc",
          label: "Sort sheet A → Z",
          disabled: rowCount - frozen < 2,
          onSelect: () => sortBy(range.c1, false),
        },
        {
          id: "sort-desc",
          label: "Sort sheet Z → A",
          disabled: rowCount - frozen < 2,
          onSelect: () => sortBy(range.c1, true),
        },
        "sep",
      );
    if (kind === "col")
      items.push({
        id: "autofit",
        label: "Fit column width to content",
        onSelect: () => autoFit(Array.from({ length: colsN }, (_, i) => range.c1 + i)),
      });
    if (kind !== "col") {
      items.push(
        frozen === range.r2 + 1
          ? { id: "unfreeze", label: "Unfreeze rows", onSelect: () => setFrozenRows(sheet, 0) }
          : {
              id: "freeze",
              label: `Freeze up to row ${range.r2 + 1}`,
              onSelect: () => setFrozenRows(sheet, range.r2 + 1),
            },
      );
    }
    return items;
  };

  // ---- keyboard --------------------------------------------------------------
  const pageRows = Math.max(1, Math.floor((scroll.h - HEAD - frozenH) / rowH) - 1);

  const navKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const s = selRef.current;
    const mod = modKey(e);
    const arrow: Record<string, Dir> = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
    };
    const dir = arrow[e.key];
    if (dir && e.altKey && e.shiftKey && !mod) {
      e.preventDefault();
      if (dir === "up" || dir === "down") moveSelected("row", dir === "up" ? -1 : 1);
      else moveSelected("col", dir === "left" ? -1 : 1);
      return;
    }
    if (dir) {
      e.preventDefault();
      if (e.altKey && dir === "down" && !mod && !e.shiftKey) {
        // ⌥↓ opens the cell's allowed values, as the dropdown does.
        if (listValues(columns[s.active.c]?.validate?.list, defs))
          startEdit("edit", undefined, "cell", true);
        return;
      }
      if (e.altKey) return;
      let next: Selection;
      if (mod && e.shiftKey) next = extendToEdge(s, dir, bounds, isEmpty);
      else if (mod) next = single(dataEdge(s.active, dir, bounds, isEmpty));
      else if (e.shiftKey) next = extend(s, dir, bounds);
      else next = move(s, dir, bounds);
      const range = lastRange(next);
      const corner = e.shiftKey
        ? {
            r: next.anchor.r === range.r1 ? range.r2 : range.r1,
            c: next.anchor.c === range.c1 ? range.c2 : range.c1,
          }
        : next.active;
      select(next, corner);
      return;
    }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.altKey && e.shiftKey && e.code === "KeyP") {
      // "Where is everyone?" Peer carets are never announced as they move; this asks.
      e.preventDefault();
      say(
        presenceSpeech(
          peers.map((p) => ({
            name: p.user.name,
            place: cellPlace(headerName(p.active.c), p.active.r),
          })),
        ),
      );
      return;
    }
    if (e.key === "F6") {
      // Leave the sheet without a pointer: Tab moves between cells, so F6 moves between regions.
      e.preventDefault();
      gridOwnsFocus.current = false;
      nameBoxRef.current?.focus();
      nameBoxRef.current?.select();
      return;
    }
    if (e.ctrlKey && !e.metaKey && k === "g") {
      e.preventDefault();
      gridOwnsFocus.current = false;
      nameBoxRef.current?.focus();
      nameBoxRef.current?.select();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      select(cycleWithin(s, e.shiftKey ? "left" : "right", bounds));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) select(cycleWithin(s, "up", bounds));
      else startEdit("edit");
    } else if (e.key === "F2") {
      e.preventDefault();
      startEdit("edit");
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      clearRanges(s.ranges);
    } else if (e.key === "Escape") {
      if (ants) {
        e.preventDefault();
        setAnts(null);
        clipRef.current = null;
      }
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const target = mod
        ? e.key === "Home"
          ? { r: 0, c: 0 }
          : { r: rowCount - 1, c: colCount - 1 }
        : { r: s.active.r, c: e.key === "Home" ? 0 : colCount - 1 };
      select(e.shiftKey ? extendTo(s, target) : single(target), target);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      const delta = e.key === "PageDown" ? pageRows : -pageRows;
      const target = { r: Math.max(0, Math.min(rowCount - 1, s.active.r + delta)), c: s.active.c };
      select(e.shiftKey ? extendTo(s, target) : single(target), target);
    } else if (mod && k === "a") {
      e.preventDefault();
      select(selectAll(bounds, s.active), null);
    } else if (mod && k === "z") {
      e.preventDefault();
      if (e.shiftKey) {
        if (undo.canRedo()) say("Redone");
        undo.redo();
      } else undoStep();
    } else if (mod && k === "y" && !isMac) {
      e.preventDefault();
      if (undo.canRedo()) say("Redone");
      undo.redo();
    } else if (mod && k === "d") {
      e.preventDefault();
      fillCopy("down");
    } else if (mod && k === "r") {
      e.preventDefault();
      fillCopy("right");
    } else if (e.shiftKey && e.key === " ") {
      e.preventDefault();
      const range = lastRange(s);
      select(selectRows(range.r1, range.r2, bounds, s.active.c), null);
    } else if (e.ctrlKey && e.key === " ") {
      e.preventDefault();
      const range = lastRange(s);
      select(selectCols(range.c1, range.c2, bounds, s.active.r), null);
    } else if (mod && e.shiftKey && k === "v") {
      // The paste event that follows carries the data; remember the flavour. Some
      // browsers send no paste event for this chord: then read the clipboard ourselves.
      valuesOnlyNext.current = true;
      window.setTimeout(() => {
        if (!valuesOnlyNext.current) return;
        valuesOnlyNext.current = false;
        void pasteFromMenu(true);
      }, 60);
    } else if (mod && e.altKey && (e.key === "=" || e.code === "Equal")) {
      e.preventDefault();
      const range = lastRange(s);
      if (isWholeCols(range, bounds) && !isWholeRows(range, bounds))
        insertColsAt(range.c1, range.c2 - range.c1 + 1);
      else insertRowsAt(range.r1, range.r2 - range.r1 + 1);
    } else if (mod && e.altKey && (e.key === "-" || e.code === "Minus")) {
      e.preventDefault();
      const range = lastRange(s);
      if (isWholeCols(range, bounds) && !isWholeRows(range, bounds)) deleteSelectedCols();
      else deleteSelectedRows();
    } else if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
      e.preventDefault();
      const rect = scrollerRef.current?.getBoundingClientRect();
      const x = (rect?.left ?? 0) + colLeftInView(s.active.c) + 8;
      const y = (rect?.top ?? 0) + rowTopInView(s.active.r) + rowH;
      const range = lastRange(s);
      openMenuAt(
        x,
        y,
        isWholeRows(range, bounds) ? "row" : isWholeCols(range, bounds) ? "col" : "cell",
      );
    }
  };

  const editKey = (e: KeyboardEvent<HTMLInputElement>, cur: EditState) => {
    if (
      e.key === "ArrowDown" &&
      e.altKey &&
      !e.shiftKey &&
      !modKey(e) &&
      !cur.draft.startsWith("=") &&
      listValues(columns[cur.c]?.validate?.list, defs)
    ) {
      e.preventDefault();
      setAcDismissed(null);
      setEdit({ ...cur, listFrom: cur.draft });
      return;
    }
    const ac = suggestions;
    if (ac && ac.items.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = ac.items.length;
        // The first arrow on an unasked-for list picks its first item.
        if (ac.passive && !acPicked) setAcIndex(e.key === "ArrowDown" ? 0 : n - 1);
        else setAcIndex((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
        setAcPicked(true);
        return;
      }
      if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && (!ac.passive || acPicked)) {
        e.preventDefault();
        acceptSuggestion(
          Math.min(acIndex, ac.items.length - 1),
          e.key === "Tab" ? (e.shiftKey ? "left" : "right") : "down",
        );
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setAcDismissed(cur.draft);
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.altKey) return;
      commit(e.shiftKey ? "up" : "down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      commit(e.shiftKey ? "left" : "right");
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (e.key === "F2") {
      e.preventDefault();
      setEdit({ ...cur, mode: cur.mode === "enter" ? "edit" : "enter" });
      say(
        cur.mode === "enter" ? "Edit mode: arrows move the caret" : "Point mode: arrows pick cells",
      );
    } else if (e.key.startsWith("Arrow")) {
      const dir = (
        { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" } as const
      )[e.key as "ArrowUp"];
      const pointing =
        wantsRef(cur.draft, cur.caret, cur.picked) && (cur.mode === "enter" || cur.picked > 0);
      if (pointing) {
        e.preventDefault();
        const from = cur.pickCursor ?? { r: cur.r, c: cur.c };
        if (e.shiftKey) {
          const anchor = cur.pickAnchor ?? from;
          const to = step(from, dir, bounds);
          pick(rangeOf(anchor, to), to, anchor);
        } else {
          const to = step(from, dir, bounds);
          pick(rangeOf(to, to), to, to);
        }
        return;
      }
      if (cur.mode === "enter") {
        e.preventDefault();
        commit(dir);
      }
    }
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>, source: "cell" | "bar") => {
    if (e.nativeEvent.isComposing) return;
    const cur = editRef.current;
    if (cur) editKey(e, cur);
    else if (source === "cell") navKey(e);
    else if (e.key === "Escape" || e.key === "F6") {
      e.preventDefault();
      focusGrid();
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit("edit", undefined, "bar");
    }
  };

  /** Cell focus model: keys on the focused gridcell go through the same navigation map. */
  const onCellKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.key === "Dead" || e.key === "Process") return;
    navKey(e as unknown as KeyboardEvent<HTMLInputElement>);
  };

  /**
   * Cell focus model: text arrived in the focused cell (typing, IME, dead key, dictation).
   * Move it into the real editor. During a composition wait for compositionend, so the IME
   * finishes in the cell and its result becomes the draft.
   */
  const onCellInput = (el: HTMLDivElement, compositionEnded = false) => {
    if (composing && !compositionEnded) return;
    const text = el.textContent ?? "";
    if (!text) return;
    el.textContent = "";
    if (blockedWrite()) return;
    const { r, c } = selRef.current.active;
    if (!rows[r] || !columns[c]) return;
    scrollIntoView({ r, c });
    setEdit({
      r,
      c,
      mode: "enter",
      draft: text,
      caret: text.length,
      picked: 0,
      pickAnchor: null,
      pickCursor: null,
      source: "cell",
    });
    setAcDismissed(null);
    setAcIndex(0);
    caretSync.current = true;
  };

  const goTo = (text: string) => {
    const parts = text.trim().split(":");
    const a = parts[0] ? resolver(parts[0]) : null;
    const b = parts[1] ? resolver(parts[1]) : a;
    if (!a || !b) {
      say(`${text} not found`);
      return;
    }
    select({ active: a, anchor: a, ranges: [rangeOf(a, b)] }, a);
    focusGrid();
  };

  const onInputChange = (value: string, caret: number, source: "cell" | "bar") => {
    const cur = editRef.current;
    if (!cur) {
      if (blockedWrite()) return;
      // First keystroke over a cell replaces it (type-to-replace).
      const { r, c } = selRef.current.active;
      if (!rows[r] || !columns[c]) return;
      scrollIntoView({ r, c });
      setEdit({
        r,
        c,
        mode: source === "bar" ? "edit" : "enter",
        draft: value,
        caret,
        picked: 0,
        pickAnchor: null,
        pickCursor: null,
        source,
      });
      setAcDismissed(null);
      setAcIndex(0);
      return;
    }
    setEdit({ ...cur, draft: value, caret, picked: 0, pickAnchor: null, pickCursor: null, source });
    setAcIndex(0);
  };

  // ---- docked editor (phone) --------------------------------------------------
  /** On a phone the formula bar docks above the keyboard while editing. */
  const docked = compact && !!edit && edit.source === "bar";
  const DOCK_ROW = 48;
  const DOCK_KEYS = 48;
  const DOCK_SIG = 26;
  const dockH = docked ? DOCK_ROW + DOCK_KEYS + (sigHelp ? DOCK_SIG : 0) : 0;
  /** Client y of the docked bar's top edge (just above the keyboard). */
  const dockTop = vv.top + vv.height - dockH;

  /** The symbol strip above a phone keyboard: `=`, `(`, `:` … are a layer deep there. */
  const insertSymbol = (text: string) => {
    const cur = editRef.current;
    if (!cur) return;
    const next = insertAt(cur.draft, cur.caret, 0, text);
    caretSync.current = true;
    setEdit({
      ...cur,
      draft: next.draft,
      caret: next.caret,
      picked: 0,
      pickAnchor: null,
      pickCursor: null,
    });
  };

  // ---- pointer ---------------------------------------------------------------
  /** Last pointer position of a drag; the edge loop re-applies it after each scroll step. */
  const dragPos = useRef<{ x: number; y: number; alt: boolean } | null>(null);
  const edgeFrame = useRef(0);
  const edgeTick = useRef<() => void>(() => {});

  /** Client-space position of a range handle's knob (the corner it sits on). */
  const knobPos = (range: Range, end: boolean, axis: "cell" | "row" | "col") => {
    const rect = scrollerRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const top = rect?.top ?? 0;
    const x =
      axis === "row" ? left + rowHeadW / 2 : left + colLeftInView(end ? range.c2 + 1 : range.c1);
    const y =
      axis === "col"
        ? top + topInset + HEADER_H / 2
        : top + (end ? rowTopInView(range.r2) + rowH : rowTopInView(range.r1));
    return { x, y };
  };

  /** Apply a drag at a client position. Called from pointer moves and from the edge auto-scroll loop. */
  const moveDrag = (clientX: number, clientY: number) => {
    const d = drag.current;
    if (!d || d.kind === "touch" || d.kind === "resize") return;
    if (d.kind === "handle") {
      // The corner goes to the cell the knob is over (not the finger, which sits beside it).
      const nudge = d.end ? -2 : 2;
      const hit = hitTest(clientX - d.dx + nudge, clientY - d.dy + nudge);
      if (!hit) return;
      const s = selRef.current;
      const range: Range =
        d.axis === "row"
          ? {
              r1: Math.min(d.fixed.r, hit.r),
              r2: Math.max(d.fixed.r, hit.r),
              c1: 0,
              c2: colCount - 1,
            }
          : d.axis === "col"
            ? {
                r1: 0,
                r2: rowCount - 1,
                c1: Math.min(d.fixed.c, hit.c),
                c2: Math.max(d.fixed.c, hit.c),
              }
            : rangeOf(d.fixed, { r: hit.r, c: hit.c });
      const cur = lastRange(s);
      if (
        s.ranges.length === 1 &&
        cur.r1 === range.r1 &&
        cur.r2 === range.r2 &&
        cur.c1 === range.c1 &&
        cur.c2 === range.c2
      )
        return;
      const active = inRange(range, s.active.r, s.active.c) ? s.active : d.fixed;
      lastHandleRange.current = range;
      setSel({ active, anchor: d.fixed, ranges: [range] });
      return;
    }
    const hit = hitTest(clientX, clientY);
    if (!hit) return;
    const cell = { r: hit.r, c: hit.c };
    if (d.kind === "select") {
      const s = selRef.current;
      const range = lastRange(s);
      const corner = {
        r: s.anchor.r === range.r1 ? range.r2 : range.r1,
        c: s.anchor.c === range.c1 ? range.c2 : range.c1,
      };
      if (corner.r !== cell.r || corner.c !== cell.c) setSel(extendTo(s, cell));
    } else if (d.kind === "pick") {
      pick(rangeOf(d.start, cell), cell, d.start);
    } else if (d.kind === "headers") {
      const s = selRef.current;
      const idx = d.axis === "col" ? hit.c : hit.r;
      const next =
        d.axis === "col"
          ? selectCols(d.anchor, idx, bounds, s.active.r)
          : selectRows(d.anchor, idx, bounds, s.active.c);
      setSel(
        d.add
          ? { ...next, active: s.active, ranges: [...s.ranges.slice(0, -1), ...next.ranges] }
          : { ...next, active: s.active },
      );
    } else if (d.kind === "fill") {
      const R = d.range;
      const dv = cell.r > R.r2 ? cell.r - R.r2 : cell.r < R.r1 ? R.r1 - cell.r : 0;
      const dh = cell.c > R.c2 ? cell.c - R.c2 : cell.c < R.c1 ? R.c1 - cell.c : 0;
      if (dv === 0 && dh === 0) setFillPreview(null);
      else if (dv >= dh)
        setFillPreview({ ...R, r1: Math.min(R.r1, cell.r), r2: Math.max(R.r2, cell.r) });
      else setFillPreview({ ...R, c1: Math.min(R.c1, cell.c), c2: Math.max(R.c2, cell.c) });
    } else if (d.kind === "move") {
      if (d.axis === "col") {
        const x = hit.x;
        const c = colAt(x);
        const mid = (lefts[c] ?? 0) + (widths[c] ?? 0) / 2;
        setDrop({ axis: "col", index: x < mid ? c : c + 1 });
      } else {
        const rel = hit.y - HEAD;
        const r = hit.r;
        const top = rowTopInView(r) - HEAD;
        setDrop({ axis: "row", index: rel < top + rowH / 2 ? r : r + 1 });
      }
    }
  };
  const moveDragRef = useRef(moveDrag);
  moveDragRef.current = moveDrag;

  /**
   * Edge auto-scroll that keeps going while the pointer is still (a finger
   * resting at the bottom edge must keep extending the fill or the range).
   * The bottom edge is the top of the keyboard / docked editor when they cover the grid.
   */
  edgeTick.current = () => {
    edgeFrame.current = 0;
    const d = drag.current;
    const p = dragPos.current;
    const el = scrollerRef.current;
    if (!d || !p || !el || d.kind === "touch" || d.kind === "resize") return;
    if (d.kind === "move" && !d.moved) return;
    const rect = el.getBoundingClientRect();
    const band = lastPointer.current === "touch" ? 40 : 24;
    const bottom = Math.min(rect.top + el.clientHeight, vv.top + vv.height - dockH);
    const lockY =
      (d.kind === "headers" && d.axis === "col") ||
      (d.kind === "handle" && d.axis === "col") ||
      (d.kind === "move" && d.axis === "col");
    const lockX =
      (d.kind === "headers" && d.axis === "row") ||
      (d.kind === "handle" && d.axis === "row") ||
      (d.kind === "move" && d.axis === "row");
    const dy = lockY ? 0 : edgeSpeed(p.y, rect.top + HEAD + frozenH, bottom, band);
    const dx = lockX ? 0 : edgeSpeed(p.x, rect.left + rowHeadW, rect.left + el.clientWidth, band);
    if (!dx && !dy) return;
    const before = el.scrollTop + el.scrollLeft * 1e7;
    if (dy) el.scrollTop += dy;
    if (dx) el.scrollLeft += dx;
    if (el.scrollTop + el.scrollLeft * 1e7 !== before) moveDragRef.current(p.x, p.y);
    edgeFrame.current = requestAnimationFrame(() => edgeTick.current());
  };
  const kickEdgeLoop = () => {
    if (!edgeFrame.current) edgeFrame.current = requestAnimationFrame(() => edgeTick.current());
  };
  useEffect(() => () => cancelAnimationFrame(edgeFrame.current), []);

  /**
   * Start editing from a touch. The focus() must happen synchronously inside the
   * touch handler: iOS only raises the keyboard for a focus made during the gesture.
   */
  const beginTouchEdit = () => {
    if (compact) {
      // Phone: edit in the formula bar, docked above the keyboard. Its onFocus starts the edit.
      // Integration: spike 8's bar only starts an edit on a pointer focus (tabbing must not), so
      // mark this programmatic focus as one; without it the double-tap selected but never edited.
      barPointer.current = true;
      barRef.current?.focus({ preventScroll: true });
      return;
    }
    const el = inputRef.current;
    if (el) {
      // The nav input is focused with inputmode=none; re-focus it as a text field.
      el.blur();
      el.inputMode = "text";
      el.focus({ preventScroll: true });
    }
    startEdit("edit");
  };

  /**
   * Spike 8: assistive tech "activate" (VoiceOver double-tap on iOS, VO+Space, NVDA/JAWS default
   * action in browse mode) fires a bare click with no pointer or mouse events before it. Treat
   * it like a tap: select the cell, header or row; activating the active cell again edits it.
   */
  const lastPointerDownAt = useRef(0);
  const onAtClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (performance.now() - lastPointerDownAt.current < 1000) return;
    const t = (e.target as HTMLElement).closest<HTMLElement>(
      '[role="gridcell"], [role="columnheader"], [role="rowheader"]',
    );
    if (!t) return;
    const role = t.getAttribute("role");
    if (role === "gridcell") {
      const m = /-cell-(\d+)-(\d+)$/.exec(t.id);
      if (!m) return;
      const cell = { r: Number(m[1]), c: Number(m[2]) };
      const s = selRef.current;
      if (
        s.active.r === cell.r &&
        s.active.c === cell.c &&
        s.ranges.length === 1 &&
        !editRef.current
      )
        startEdit("edit");
      else {
        select(single(cell));
        focusGrid();
      }
    } else if (role === "columnheader") {
      const c = Number(t.getAttribute("aria-colindex")) - 2;
      if (c >= 0) select(selectCols(c, c, bounds, selRef.current.active.r), null);
      focusGrid();
    } else {
      const r = Number(t.closest('[role="row"]')?.getAttribute("aria-rowindex")) - 2;
      if (r >= 0) select(selectRows(r, r, bounds, selRef.current.active.c), null);
      focusGrid();
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    lastPointerDownAt.current = performance.now();
    const el = scrollerRef.current;
    if (!el) return;
    lastPointer.current = e.pointerType;
    const rect = el.getBoundingClientRect();
    if (e.clientX - rect.left > el.clientWidth || e.clientY - rect.top > el.clientHeight) return; // scrollbars
    const target = e.target as HTMLElement;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit || rowCount === 0 || colCount === 0) return;
    if (e.button === 2) return; // contextmenu handles it
    setMenu(null);
    const cur = editRef.current;
    const handleEl = target.closest("[data-handle]") as HTMLElement | null;

    // Touch on a cell or header: a tap selects, a double-tap edits, a long-press
    // opens the menu. Any movement is left to the browser, which pans with momentum.
    if (e.pointerType === "touch" && !handleEl && !target.closest(".sx-fill-handle, .sx-resize")) {
      const prev = drag.current;
      if (prev?.kind === "touch") {
        // A second finger: a pinch, not a tap.
        window.clearTimeout(prev.timer);
        drag.current = null;
        return;
      }
      const zone = hit.zone;
      const timer = window.setTimeout(() => {
        const d = drag.current;
        if (d?.kind !== "touch" || d.moved) return;
        drag.current = null;
        if (editRef.current) commit(null);
        setCallout(null);
        const s = selRef.current;
        const range = lastRange(s);
        if (d.zone === "colhead") {
          if (!(isWholeCols(range, bounds) && d.cell.c >= range.c1 && d.cell.c <= range.c2))
            setSel(selectCols(d.cell.c, d.cell.c, bounds));
          openMenuAt(d.startX, d.startY, "col");
        } else if (d.zone === "rowhead") {
          if (!(isWholeRows(range, bounds) && d.cell.r >= range.r1 && d.cell.r <= range.r2))
            setSel(selectRows(d.cell.r, d.cell.r, bounds));
          openMenuAt(d.startX, d.startY, "row");
        } else if (d.zone === "cell") {
          if (!isSelected(s, d.cell.r, d.cell.c)) setSel(single(d.cell));
          openMenuAt(d.startX, d.startY, "cell");
        }
      }, 500);
      drag.current = {
        kind: "touch",
        startX: e.clientX,
        startY: e.clientY,
        cell: { r: hit.r, c: hit.c },
        zone,
        moved: false,
        timer,
      };
      return;
    }

    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers (tests) have no capturable id.
    }
    const resizeEl = target.closest(".sx-resize") as HTMLElement | null;
    lastDown.current = target.closest(".sx-fill-handle")
      ? { kind: "handle" }
      : resizeEl
        ? { kind: "resize", col: Number(resizeEl.dataset.col) }
        : null;

    if (handleEl) {
      if (cur) commit(null);
      setCallout(null);
      const axis = (handleEl.dataset.axis ?? "cell") as "cell" | "row" | "col";
      const end = handleEl.dataset.handle === "end";
      const range = lastRange(selRef.current);
      const fixed = end ? { r: range.r1, c: range.c1 } : { r: range.r2, c: range.c2 };
      const knob = knobPos(range, end, axis);
      drag.current = {
        kind: "handle",
        axis,
        end,
        fixed,
        dx: e.clientX - knob.x,
        dy: e.clientY - knob.y,
      };
      lastHandleRange.current = range;
      dragPos.current = { x: e.clientX, y: e.clientY, alt: false };
      return;
    }
    if (resizeEl) {
      const c = Number(resizeEl.dataset.col);
      const range = lastRange(selRef.current);
      const cs =
        isWholeCols(range, bounds) && c >= range.c1 && c <= range.c2
          ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i)
          : [c];
      drag.current = {
        kind: "resize",
        col: c,
        colIds: cs.map((i) => columns[i]?.colId ?? ""),
        startX: e.clientX,
        startW: (widths[c] ?? DEFAULT_W) / zoom,
      };
      return;
    }
    if (target.closest(".sx-fill-handle")) {
      if (cur) commit(null);
      setCallout(null);
      drag.current = { kind: "fill", range: lastRange(selRef.current) };
      dragPos.current = { x: e.clientX, y: e.clientY, alt: e.altKey };
      return;
    }

    // Pointing at cells while a formula waits for an operand.
    if (cur && hit.zone === "cell" && wantsRef(cur.draft, cur.caret, cur.picked)) {
      const cell = { r: hit.r, c: hit.c };
      if (e.shiftKey && cur.pickAnchor) pick(rangeOf(cur.pickAnchor, cell), cell, cur.pickAnchor);
      else pick(rangeOf(cell, cell), cell, cell);
      drag.current = { kind: "pick", start: e.shiftKey && cur.pickAnchor ? cur.pickAnchor : cell };
      return;
    }
    if (cur) commit(null);

    const s = selRef.current;
    const mod = modKey(e);
    if (hit.zone === "corner") {
      select(selectAll(bounds, s.active), null);
      focusGrid();
      return;
    }
    if (hit.zone === "colhead" || hit.zone === "rowhead") {
      const axis = hit.zone === "colhead" ? "col" : "row";
      const idx = axis === "col" ? hit.c : hit.r;
      const range = lastRange(s);
      const whole = axis === "col" ? isWholeCols(range, bounds) : isWholeRows(range, bounds);
      const inside =
        axis === "col" ? idx >= range.c1 && idx <= range.c2 : idx >= range.r1 && idx <= range.r2;
      if (whole && inside && !e.shiftKey && !mod && s.ranges.length === 1) {
        const from = axis === "col" ? range.c1 : range.r1;
        const count = axis === "col" ? range.c2 - range.c1 + 1 : range.r2 - range.r1 + 1;
        drag.current = {
          kind: "move",
          axis,
          from,
          count,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          hit: idx,
        };
        focusGrid();
        return;
      }
      if (e.shiftKey) {
        const anchor = axis === "col" ? s.anchor.c : s.anchor.r;
        select(
          axis === "col"
            ? selectCols(anchor, idx, bounds, s.active.r)
            : selectRows(anchor, idx, bounds, s.active.c),
          null,
        );
        drag.current = { kind: "headers", axis, anchor, add: false };
      } else if (mod) {
        const add = axis === "col" ? selectCols(idx, idx, bounds) : selectRows(idx, idx, bounds);
        setSel({ ...add, ranges: [...s.ranges, ...add.ranges] });
        drag.current = { kind: "headers", axis, anchor: idx, add: true };
      } else {
        select(
          axis === "col" ? selectCols(idx, idx, bounds, 0) : selectRows(idx, idx, bounds, 0),
          null,
        );
        drag.current = { kind: "headers", axis, anchor: idx, add: false };
      }
      focusGrid();
      return;
    }
    const cell = { r: hit.r, c: hit.c };
    if (e.shiftKey) select(extendTo(s, cell), null);
    else if (mod) select(addRange(s, cell), null);
    else select(single(cell), null);
    drag.current = { kind: "select" };
    focusGrid();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "touch") {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 8) {
        d.moved = true;
        window.clearTimeout(d.timer);
      }
      return;
    }
    if ((d.kind === "resize" || d.kind === "move") && readOnlyRef.current) {
      setLiveWidths({});
      setDrop(null);
      if (d.kind === "move" && d.moved) blockedWrite();
      if (d.kind === "resize") blockedWrite();
      return;
    }
    if (d.kind === "resize") {
      const w = Math.round(Math.max(32, d.startW + (e.clientX - d.startX) / zoom));
      setLiveWidths(Object.fromEntries(d.colIds.map((id) => [id, w])));
      return;
    }
    if (d.kind === "move" && !d.moved) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      d.moved = true;
    }
    dragPos.current = { x: e.clientX, y: e.clientY, alt: e.altKey };
    moveDrag(e.clientX, e.clientY);
    kickEdgeLoop();
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    dragPos.current = null;
    if (!d) return;
    if (d.kind === "touch") {
      window.clearTimeout(d.timer);
      if (d.moved) return;
      const cur = editRef.current;
      const cell = d.cell;
      if (d.zone === "cell" && cur && wantsRef(cur.draft, cur.caret, cur.picked)) {
        pick(rangeOf(cell, cell), cell, cell);
        return;
      }
      if (cur) commit(null);
      setCallout(null);
      setFillFor(null);
      const s = selRef.current;
      if (d.zone === "corner") {
        select(selectAll(bounds, s.active), null);
        focusGrid();
        return;
      }
      if (d.zone === "colhead" || d.zone === "rowhead") {
        const axis = d.zone === "colhead" ? "col" : "row";
        const idx = axis === "col" ? cell.c : cell.r;
        const range = lastRange(s);
        const whole =
          axis === "col"
            ? isWholeCols(range, bounds) && !isWholeRows(range, bounds)
            : isWholeRows(range, bounds) && !isWholeCols(range, bounds);
        const inside =
          axis === "col" ? idx >= range.c1 && idx <= range.c2 : idx >= range.r1 && idx <= range.r2;
        // A tap on a selected header opens its actions (Numbers does the same).
        if (whole && inside && s.ranges.length === 1) openMenuAt(e.clientX, e.clientY, axis);
        else
          select(
            axis === "col" ? selectCols(idx, idx, bounds, 0) : selectRows(idx, idx, bounds, 0),
            null,
          );
        focusGrid();
        return;
      }
      const now = performance.now();
      const prev = lastTap.current;
      lastTap.current = { t: now, r: cell.r, c: cell.c };
      setSel(single(cell));
      if (prev && now - prev.t < 350 && prev.r === cell.r && prev.c === cell.c) {
        lastTap.current = null;
        suppressCompat.current = true;
        selRef.current = single(cell);
        beginTouchEdit();
      } else focusGrid();
      return;
    }
    if (d.kind === "handle") {
      // Variant B: offer the common actions right where the finger lifted.
      setCallout(lastHandleRange.current);
      focusGrid();
      return;
    }
    if (d.kind === "resize") {
      const w = Math.round(Math.max(32, d.startW + (e.clientX - d.startX) / zoom));
      doc.transact(() => d.colIds.forEach((id) => setColumnWidth(sheet, id, w)), LOCAL);
      setLiveWidths({});
      return;
    }
    if (d.kind === "fill") {
      const preview = fillPreview;
      setFillPreview(null);
      setFillFor(null);
      if (preview) applyFill(d.range, preview, e.altKey);
      focusGrid();
      return;
    }
    if (d.kind === "move") {
      const target = drop;
      setDrop(null);
      if (!d.moved) {
        // A plain click inside the selected headers selects just that one.
        select(
          d.axis === "col"
            ? selectCols(d.hit, d.hit, bounds, 0)
            : selectRows(d.hit, d.hit, bounds, 0),
          null,
        );
        return;
      }
      if (!target || (target.index >= d.from && target.index <= d.from + d.count)) return;
      const to = target.index;
      const start = to > d.from ? to - d.count : to;
      if (d.axis === "col") {
        moveColumns(sheet, d.from, d.count, to);
        setSel(selectCols(start, start + d.count - 1, bounds, 0));
      } else {
        moveRows(sheet, d.from, d.count, to);
        setSel(selectRows(start, start + d.count - 1, bounds, 0));
      }
    }
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const down = lastDown.current;
    if (down?.kind === "handle") {
      fillDownToNeighbour();
      return;
    }
    if (down?.kind === "resize") {
      const c = down.col;
      const range = lastRange(selRef.current);
      autoFit(
        isWholeCols(range, bounds) && c >= range.c1 && c <= range.c2
          ? Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i)
          : [c],
      );
      return;
    }
    const hit = hitTest(e.clientX, e.clientY);
    if (hit?.zone === "cell" && !editRef.current) {
      setSel(single({ r: hit.r, c: hit.c }));
      selRef.current = single({ r: hit.r, c: hit.c });
      startEdit("edit");
    }
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    // Android fires contextmenu on a long-press too; the touch timer already handled it.
    if (lastPointer.current === "touch") return;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) return;
    if (editRef.current) commit(null);
    const s = selRef.current;
    let kind: "cell" | "row" | "col" = "cell";
    if (hit.zone === "colhead") {
      kind = "col";
      const range = lastRange(s);
      if (!(isWholeCols(range, bounds) && hit.c >= range.c1 && hit.c <= range.c2))
        setSel(selectCols(hit.c, hit.c, bounds));
    } else if (hit.zone === "rowhead") {
      kind = "row";
      const range = lastRange(s);
      if (!(isWholeRows(range, bounds) && hit.r >= range.r1 && hit.r <= range.r2))
        setSel(selectRows(hit.r, hit.r, bounds));
    } else if (hit.zone === "cell" && !isSelected(s, hit.r, hit.c))
      setSel(single({ r: hit.r, c: hit.c }));
    openMenuAt(e.clientX, e.clientY, kind);
  };

  // A sheet without rows (a new spreadsheet) has no cell to type in: it opens with one empty
  // row. The file does not keep an empty last row (§7.2), so nothing is saved until someone
  // types. Read from the document, not this render: a second mount adds no second row.
  useEffect(() => {
    if (readOnly || columns.length === 0) return;
    if (readSnap(book, sheetId).rowIds.length === 0) insertRows(sheet, 0, 1);
  }, [book, sheetId, sheet, readOnly, columns.length]);

  useEffect(() => {
    // Not on a phone: focus there would bring up a keyboard nobody asked for.
    if (!autoFocus || coarse) return undefined;
    // Opened from a dialog (New spreadsheet), the page is inert until it closes and focus
    // then goes back to a button that unmounts. Try again while focus is nowhere.
    const timers = [50, 250, 600, 1200].map((ms) =>
      window.setTimeout(() => {
        const at = document.activeElement;
        if (at && at !== document.body && !scrollerRef.current?.contains(at)) return;
        if (!scrollerRef.current?.contains(at)) focusGridRef.current();
      }, ms),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
    // Mount only.
  }, []);

  // Keep focus in the grid input when it remounts or selection changes.
  useEffect(() => {
    if (!edit && !menu && document.activeElement === document.body) focusGrid();
  }, [edit, menu, focusGrid]);

  // Cell focus model: DOM focus follows the active cell. Runs after every render because the
  // active cell's element can change without the selection changing (a row moved, a peer
  // inserted rows above, the window scrolled it out and back in).
  useLayoutEffect(() => {
    if (!cellFocus || edit || menu || !gridOwnsFocus.current) return;
    const el = activeCellEl();
    if (!el || document.activeElement === el) return;
    const current = document.activeElement;
    const inRoot = !!current && !!rootRef.current?.contains(current);
    const elsewhereInBar =
      current === barRef.current || (current as HTMLElement | null)?.dataset?.testid === "namebox";
    if (
      wantFocus.current ||
      current === document.body ||
      current === null ||
      (inRoot && !elsewhereInBar)
    )
      el.focus({ preventScroll: true });
    if (document.activeElement === el) wantFocus.current = false;
  });

  // ---- keyboard: keep the edited cell above it ---------------------------------
  useEffect(() => {
    if (!edit || !coarse) return;
    const el = scrollerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const visibleTop = Math.max(rect.top + HEAD + frozenH, vv.top);
    const visibleBottom = Math.min(rect.top + el.clientHeight, vv.top + vv.height - dockH);
    if (edit.r < frozen) return;
    const cellTop = rect.top + rowTopInView(edit.r, el.scrollTop);
    const cellBottom = cellTop + rowH;
    if (cellBottom > visibleBottom - 8) el.scrollTop += cellBottom - (visibleBottom - 8);
    else if (cellTop < visibleTop) el.scrollTop -= visibleTop - cellTop;
    // Only when the edited cell, the keyboard or the dock changes.
  }, [edit?.r, edit?.c, edit?.source, coarse, vv.top, vv.height, dockH, HEAD]);

  // ---- pinch: grid zoom, not page zoom -------------------------------------------
  const geom = useRef({ zoom, rowH, rowHeadW, frozenH });
  geom.current = { zoom, rowH, rowHeadW, frozenH };
  const pinch = useRef<{ d0: number; z0: number; rowH0: number; ax: number; ay: number } | null>(
    null,
  );
  const zoomAnchor = useRef<{
    z0: number;
    rowH0: number;
    ax: number;
    ay: number;
    cx: number;
    cy: number;
  } | null>(null);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const dist = (t: TouchList) =>
      Math.hypot(
        (t[0]?.clientX ?? 0) - (t[1]?.clientX ?? 0),
        (t[0]?.clientY ?? 0) - (t[1]?.clientY ?? 0),
      );
    const mid = (t: TouchList) => ({
      x: ((t[0]?.clientX ?? 0) + (t[1]?.clientX ?? 0)) / 2,
      y: ((t[0]?.clientY ?? 0) + (t[1]?.clientY ?? 0)) / 2,
    });
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const d = drag.current;
      if (d?.kind === "touch") window.clearTimeout(d.timer);
      if (d && d.kind !== "fill" && d.kind !== "handle") drag.current = null;
      const m = mid(e.touches);
      const rect = el.getBoundingClientRect();
      const L = geom.current;
      pinch.current = {
        d0: Math.max(1, dist(e.touches)),
        z0: L.zoom,
        rowH0: L.rowH,
        ax: el.scrollLeft + m.x - rect.left - L.rowHeadW,
        ay: el.scrollTop + m.y - rect.top - headRef.current - L.frozenH,
      };
    };
    const move = (e: TouchEvent) => {
      const p = pinch.current;
      if (!p || e.touches.length !== 2) return;
      e.preventDefault();
      const z = clampZoom((p.z0 * dist(e.touches)) / p.d0);
      const m = mid(e.touches);
      zoomAnchor.current = { z0: p.z0, rowH0: p.rowH0, ax: p.ax, ay: p.ay, cx: m.x, cy: m.y };
      setZoom(z);
    };
    const end = (e: TouchEvent) => {
      if (!pinch.current || e.touches.length >= 2) return;
      pinch.current = null;
      saveZoom(geom.current.zoom);
    };
    // Safari's own pinch events: stop the page from zooming while the grid zooms.
    const gesture = (e: Event) => e.preventDefault();
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    el.addEventListener("gesturestart", gesture);
    el.addEventListener("gesturechange", gesture);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
      el.removeEventListener("gesturestart", gesture);
      el.removeEventListener("gesturechange", gesture);
    };
  }, []);
  // Keep the content under the pinch centre where it was.
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = scrollerRef.current;
    if (!a || !el) return;
    zoomAnchor.current = null;
    const rect = el.getBoundingClientRect();
    el.scrollLeft = (a.ax * zoom) / a.z0 - (a.cx - rect.left - rowHeadW);
    el.scrollTop = (a.ay * rowH) / a.rowH0 - (a.cy - rect.top - headRef.current - frozenH);
  }, [zoom]);

  // ---- render ----------------------------------------------------------------
  const bodyRows = Math.max(0, rowCount - frozen);
  // While a finger edits, leave room below the last row so it can scroll above the keyboard.
  const kbPad = edit && coarse ? vv.keyboard + dockH : 0;
  // One row of room under the last row for the Add row button.
  const bodyH = (bodyRows + 1) * rowH + kbPad;
  const viewH = Math.max(0, scroll.h - HEAD - frozenH);
  // Fingers fling: render more rows ahead so momentum scrolling does not show blank rows.
  const os = overscan ?? (coarse ? 12 : 4);
  scrollStep.current = { y: Math.max(1, Math.floor(os / 2)) * rowH, x: 96 };
  const first = frozen + Math.max(0, Math.floor(scroll.top / rowH) - os);
  const last = Math.min(rowCount - 1, frozen + Math.ceil((scroll.top + viewH) / rowH) + os);
  const active = sel.active;

  // Spike 8: columns are windowed too. Every rendered row (header row included) renders the
  // SAME column set in the same DOM order. Browsers build the table model from DOM position,
  // not from aria-colindex, so a row with an extra or missing cell would pair cells with the
  // wrong column header. The active (and edited) cell's column and row are always rendered,
  // even when scrolled out of view, so focus / aria-activedescendant never points at nothing.
  // Frozen columns always render; the window covers what shows right of them.
  const firstCol = Math.max(frozenCols, colAt(scroll.left + frozenW) - 2);
  const lastCol = Math.min(colCount - 1, colAt(scroll.left + Math.max(0, scroll.w - rowHeadW)) + 2);
  const visCols: number[] = [];
  for (let c = 0; c < frozenCols; c += 1) visCols.push(c);
  for (let c = firstCol; c <= lastCol; c += 1) visCols.push(c);
  for (const extra of [active.c, edit?.c])
    if (extra !== undefined && extra < colCount && !visCols.includes(extra)) visCols.push(extra);
  visCols.sort((a, b) => a - b);
  const bodyRowIdx: number[] = [];
  for (let r = first; r <= last; r += 1) bodyRowIdx.push(r);
  for (const extra of [active.r, edit?.r])
    if (extra !== undefined && extra >= frozen && extra < rowCount && !bodyRowIdx.includes(extra))
      bodyRowIdx.push(extra);
  bodyRowIdx.sort((a, b) => a - b);
  const visKey = visCols.join(",");

  // Variant B range handles (finger only). Whole rows/columns get them on the headers.
  const hRange = lastRange(sel);
  const hWholeRows = isWholeRows(hRange, bounds);
  const hWholeCols = isWholeCols(hRange, bounds);
  const sameRange = (a: Range | null, b: Range) =>
    !!a && a.r1 === b.r1 && a.r2 === b.r2 && a.c1 === b.c1 && a.c2 === b.c2;
  const fillMode = sameRange(fillFor, hRange) && sel.ranges.length === 1;
  const showCallout = sameRange(callout, hRange) && sel.ranges.length === 1;
  const needExact = !!edit || !!menu || showCallout;
  exactScroll.current = needExact;
  useLayoutEffect(() => {
    if (needExact) readScroll.current();
  }, [needExact]);
  const showHandles =
    coarse &&
    touchVariant === "b" &&
    !edit &&
    !fillMode &&
    sel.ranges.length === 1 &&
    !(hWholeRows && hWholeCols);
  const showFillHandle = !readOnly && (!coarse || touchVariant === "a" || fillMode);
  const handle = (end: boolean, axis: "cell" | "row" | "col", style: CSSProperties) => (
    <div
      key={`handle-${end ? "end" : "start"}`}
      className={`sx-handle is-${end ? "end" : "start"} is-${axis}`}
      data-handle={end ? "end" : "start"}
      data-axis={axis}
      data-testid={`handle-${end ? "end" : "start"}`}
      aria-hidden="true"
      style={style}
    />
  );

  const selCols = new Set<number>();
  const selRows = new Set<number>();
  const wholeColSet = new Set<number>();
  const wholeRowSet = new Set<number>();
  for (const range of sel.ranges) {
    for (let c = range.c1; c <= range.c2; c += 1) {
      selCols.add(c);
      if (isWholeCols(range, bounds)) wholeColSet.add(c);
    }
    if (range.r2 - range.r1 < 5000)
      for (let r = range.r1; r <= range.r2; r += 1) {
        selRows.add(r);
        if (isWholeRows(range, bounds)) wholeRowSet.add(r);
      }
  }

  const renderRow = (r: number, top: number) => {
    const row = rows[r];
    if (!row) return null;
    // Everything selection-related this row needs, as one string, so memo can skip unchanged rows.
    let cover = "";
    for (const range of sel.ranges)
      if (r >= range.r1 && r <= range.r2) cover += `${range.c1}-${range.c2},`;
    const headHandle =
      showHandles && hWholeRows ? (r === hRange.r1 ? 1 : 0) | (r === hRange.r2 ? 2 : 0) : 0;
    return (
      <GridRow
        key={row.rowId}
        row={row}
        r={r}
        top={top}
        rowH={rowH}
        rowHeadW={rowHeadW}
        totalW={totalW}
        columns={columns}
        values={values}
        lefts={lefts}
        widths={widths}
        gridId={gridId}
        visCols={visCols}
        visKey={visKey}
        cover={cover}
        activeC={r === active.r ? active.c : -1}
        editing={!!edit && r === active.r}
        activeDescribedBy={r === active.r && activeDetails ? `${gridId}-desc` : undefined}
        host={cellFocus && r === active.r ? hostProps : null}
        head={wholeRowSet.has(r) ? "whole" : selRows.has(r) ? "sel" : ""}
        headHandle={headHandle}
        cellStyles={cellStyles}
        frozenCols={frozenCols}
        defs={defs}
      />
    );
  };

  /**
   * Overlay rectangles for rows [r0, r1] of one layer; yOf maps a row to its top in that
   * layer. `part` picks the columns: "scroll" draws the scrolling columns (x from the row
   * header), "frozen" the frozen strip (x from the strip's left, in its sticky container).
   */
  const overlayFor = (
    r0: number,
    r1: number,
    yOf: (r: number) => number,
    part: "scroll" | "frozen" = "scroll",
  ) => {
    const items: ReactNode[] = [];
    if (r1 < r0) return items;
    const cMin = part === "frozen" ? 0 : frozenCols;
    const cMax = part === "frozen" ? frozenCols - 1 : colCount - 1;
    const x0 = part === "frozen" ? 0 : rowHeadW;
    const box = (range: Range) => {
      const a = Math.max(range.r1, r0);
      const b = Math.min(range.r2, r1);
      const c1 = Math.max(range.c1, cMin);
      const c2 = Math.min(range.c2, cMax);
      if (b < a || c2 < c1) return null;
      return {
        left: x0 + (lefts[c1] ?? 0),
        top: yOf(a),
        width: (lefts[c2 + 1] ?? 0) - (lefts[c1] ?? 0),
        height: (b - a + 1) * rowH,
      };
    };
    sel.ranges.forEach((range, i) => {
      const b = box(range);
      if (b && !(range.r1 === range.r2 && range.c1 === range.c2))
        items.push(<div key={`r${i}`} className="sx-o sx-o-range" style={b} />);
    });
    highlights.forEach((h, i) => {
      const b = box(h.range);
      if (b)
        items.push(
          <div
            key={`h${i}`}
            className="sx-o sx-o-ref"
            data-ref-color={h.color}
            style={{ ...b, color: REF_COLORS[h.color] }}
          />,
        );
    });
    peers.forEach((p) => {
      p.ranges.forEach((range, i) => {
        if (range.r1 === range.r2 && range.c1 === range.c2) return;
        const rb = box(range);
        if (rb)
          items.push(
            <div
              key={`p${p.clientId}r${i}`}
              className="sx-o sx-o-peer-range"
              data-testid="peer-range"
              data-peer={p.user.name}
              data-range={`${range.r1}-${range.c1}:${range.r2}-${range.c2}`}
              style={{ ...rb, color: p.user.color }}
            />,
          );
      });
      const b = box(rangeOf(p.active, p.active));
      if (b)
        items.push(
          <div
            key={`p${p.clientId}`}
            className="sx-o sx-o-peer"
            data-testid="peer-cursor"
            data-peer={p.user.name}
            data-editing={p.editing ? "true" : undefined}
            data-cell={`${p.active.r}-${p.active.c}`}
            style={{ ...b, color: p.user.color }}
          >
            <span
              className="sx-o-peer-label"
              style={{ background: p.user.color, color: readableOn(p.user.color) }}
            >
              {p.user.name}
              {p.editing ? " · editing" : ""}
            </span>
          </div>,
        );
    });
    const a = box(rangeOf(active, active));
    if (a)
      items.push(
        <div key="active" className="sx-o sx-o-active" data-testid="active-outline" style={a} />,
      );
    // A column with allowed values: a dropdown on the active cell lists them.
    if (
      a &&
      !edit &&
      !readOnly &&
      a.width >= 48 &&
      listValues(columns[active.c]?.validate?.list, defs)
    )
      items.push(
        <button
          key="list"
          type="button"
          tabIndex={-1}
          className="sx-cell-list"
          data-testid="cell-list-button"
          aria-label="Show allowed values"
          title={`Show allowed values (${isMac ? "⌥↓" : "Alt+↓"})`}
          style={{
            left: a.left + a.width - 22,
            top: a.top,
            height: a.height,
          }}
          onPointerDown={stopGrid}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => startEdit("edit", undefined, "cell", true)}
        >
          <ChevronDown aria-hidden />
        </button>,
      );
    if (ants) {
      const b = box(ants);
      if (b)
        items.push(<div key="ants" className="sx-o sx-o-ants" data-testid="copy-ants" style={b} />);
    }
    if (fillPreview) {
      const b = box(fillPreview);
      if (b)
        items.push(
          <div
            key="fill"
            className="sx-o sx-o-fill-preview"
            data-testid="fill-preview"
            style={b}
          />,
        );
    }
    const lr = lastRange(sel);
    if (
      showFillHandle &&
      !edit &&
      sel.ranges.length === 1 &&
      lr.r2 >= r0 &&
      lr.r2 <= r1 &&
      lr.c2 >= cMin &&
      lr.c2 <= cMax
    ) {
      const size = coarse ? 14 : 8;
      items.push(
        <div
          key="handle"
          className={`sx-fill-handle${fillMode ? " is-fill-mode" : ""}`}
          data-testid="fill-handle"
          aria-hidden="true"
          style={{
            left: x0 + (lefts[lr.c2 + 1] ?? 0) - size / 2 - 1,
            top: yOf(lr.r2) + rowH - size / 2 - 1,
          }}
        />,
      );
    }
    if (part === "scroll" && drop?.axis === "row" && drop.index >= r0 && drop.index <= r1 + 1) {
      const y = drop.index <= r1 ? yOf(drop.index) : yOf(r1) + rowH;
      items.push(
        <div
          key="drop"
          className="sx-o sx-o-drop"
          data-testid="drop-indicator"
          style={{ left: 0, top: y - 1, width: totalW + rowHeadW, height: 3 }}
        />,
      );
    }
    return items;
  };

  /** Variant B handles for a cell range, in their own layer above the sticky row headers. */
  const handlesFor = (r0: number, r1: number, yOf: (r: number) => number) => {
    const items: ReactNode[] = [];
    if (!showHandles || hWholeRows || hWholeCols) return items;
    if (hRange.r1 >= r0 && hRange.r1 <= r1)
      items.push(
        handle(false, "cell", { left: rowHeadW + (lefts[hRange.c1] ?? 0), top: yOf(hRange.r1) }),
      );
    if (hRange.r2 >= r0 && hRange.r2 <= r1)
      items.push(
        handle(true, "cell", {
          left: rowHeadW + (lefts[hRange.c2 + 1] ?? 0),
          top: yOf(hRange.r2) + rowH,
        }),
      );
    return items;
  };

  // The sorted column, and whether the rows still are in that order (a row added or a value
  // changed since makes it out of date: the arrow dims and a click sorts again).
  const sortState = useMemo(() => {
    if (!sorted) return null;
    const c = columns.findIndex((col) => col.ref === sorted.by);
    if (c < 0) return null;
    const text = (r: number) => {
      const v = valueAt(r, c);
      return v === undefined || v === null ? "" : String(v);
    };
    let inOrder = true;
    const end = rowCount - trailingSummaryRows(sheet, frozen);
    for (let r = frozen + 1; r < end && inOrder; r += 1) {
      const a = text(r - 1);
      const b = text(r);
      let cmp = compareCellValues(a, b);
      if (sorted.order === "desc" && a !== "" && b !== "") cmp = -cmp;
      if (cmp > 0) inOrder = false;
    }
    return { c, desc: sorted.order === "desc", inOrder };
  }, [sorted, columns, valueAt, frozen, rowCount, sheet]);

  const colHead = (c: number, left: number) => {
    const col = columns[c]!;
    const sort = sortState?.c === c ? sortState : null;
    // The suite list's arrow (Drive, Docs): up for A to Z, down for Z to A.
    const SortIcon = sort?.desc ? ArrowDown : ArrowUp;
    const sortTitle = sort
      ? sort.inOrder
        ? `Sorted ${sort.desc ? "Z to A" : "A to Z"}`
        : `Sorted ${sort.desc ? "Z to A" : "A to Z"} before; the rows are out of that order now`
      : "";
    return (
      <div
        key={col.colId}
        role="columnheader"
        aria-colindex={c + 2}
        aria-label={headerLabel(col)}
        aria-sort={sort?.inOrder ? (sort.desc ? "descending" : "ascending") : undefined}
        data-testid={`colhead-${c}`}
        className={`sx-colhead${wholeColSet.has(c) ? " is-whole" : selCols.has(c) ? " is-sel" : ""}`}
        style={{ left, width: widths[c], height: HEADER_H - 1 }}
      >
        {/* A name stands alone; a bare ref (no name yet) is the dimmed label. */}
        {col.name ? <span>{col.name}</span> : <span className="sx-colhead-ref">{col.ref}</span>}
        {sort ? (
          <SortIcon
            className={`sx-sort${sort.inOrder ? "" : " is-stale"}`}
            data-testid="sort-indicator"
            data-state={sort.inOrder ? (sort.desc ? "desc" : "asc") : "stale"}
            aria-hidden
          >
            <title>{sortTitle}</title>
          </SortIcon>
        ) : null}
      </div>
    );
  };
  const resizer = (c: number, left: number) => (
    <div
      key={`rs${columns[c]!.colId}`}
      aria-hidden="true"
      className={`sx-resize${coarse && wholeColSet.has(c) && !wholeRowSet.size ? " is-grip" : ""}`}
      data-col={c}
      data-testid={`resize-${c}`}
      style={{ left }}
    />
  );
  /** The frozen strip's overlay: sticky at the left like the strip itself. */
  const frozenOverlay = (
    r0: number,
    r1: number,
    yOf: (r: number) => number,
    top: number,
    h: number,
  ) =>
    frozenCols > 0 ? (
      <div
        className="sx-overlay sx-overlay--frozen-host"
        aria-hidden="true"
        style={{ top, height: h, bottom: "auto", zIndex: 3 }}
      >
        <div
          className="sx-overlay--frozen-cols"
          style={{ left: rowHeadW, width: frozenW, height: h }}
        >
          {overlayFor(r0, r1, yOf, "frozen")}
        </div>
      </div>
    ) : null;

  // Editor geometry, in viewport coordinates.
  const edR = edit ? edit.r : active.r;
  const edC = edit ? edit.c : active.c;
  const cellX = colLeftInView(edC);
  const cellY = rowTopInView(edR);
  const cellW = widths[edC] ?? DEFAULT_W;
  const editorW = edit
    ? Math.min(Math.max(cellW, textWidth(edit.draft) + 24), Math.max(cellW, scroll.w - cellX - 4))
    : cellW;
  const navX = Math.max(rowHeadW, Math.min(cellX, scroll.w - cellW));
  const navY = Math.max(HEAD, Math.min(cellY, scroll.h - rowH));
  const inputBox = edit
    ? { left: cellX, top: cellY, width: editorW, height: rowH }
    : { left: navX, top: navY, width: cellW, height: rowH };
  // The active row and column are always rendered (see visCols / bodyRowIdx).
  const activeRendered = active.r < rowCount && active.c < colCount;
  const activeRaw = activeRendered ? fileFormAt(active.r, active.c) : "";
  const activeValue = activeRendered ? valueAt(active.r, active.c) : undefined;
  const activeDetails = edit
    ? ""
    : cellDetails({
        formula: activeRaw.startsWith("=") ? activeRaw : null,
        errorHelp: isCellError(activeValue) ? errorHelpFor(activeValue, activeRaw) : null,
        invalid: isCellError(activeValue)
          ? null
          : validationProblem(activeValue, columns[active.c]?.validate, defs),
        peers: peers
          .filter((p) => p.active.r === active.r && p.active.c === active.c)
          .map((p) => p.user.name),
      });
  function errorHelpFor(value: string, formula: string): string | null {
    const col = value === "#VALUE" ? wholeColumnWhereValue(formula, isColumnRef) : null;
    if (col) return `${col} is the whole column. Did you mean ${hereText(fileRef(col))}?`;
    return ERROR_HELP[value] ?? null;
  }
  const isFormula = !!edit && edit.draft.startsWith("=");
  const acId = `${gridId}-ac`;
  // A suggestion is coloured like its token in the cell; a column wears the colour its
  // ref gets once inserted.
  const acRefColor = (ref: string) => {
    const keys = new Map<string, number>();
    for (const seg of segs)
      if (seg.kind === "ref") keys.set(seg.text.replaceAll("$", "").toLowerCase(), seg.color);
    return keys.get(ref.toLowerCase()) ?? keys.size % REF_COLORS.length;
  };
  const optionLabel = (item: Suggestion) => (
    <span
      className={`sx-option-label ${
        item.kind === "fn"
          ? "sx-t-fn"
          : item.kind === "def"
            ? "sx-t-name"
            : item.kind === "value"
              ? ""
              : "sx-t-ref"
      }`}
      style={item.kind === "col" ? { color: REF_COLORS[acRefColor(item.insert)] } : undefined}
    >
      {item.label}
    </span>
  );
  // Arrowing through a long list keeps the chosen item in view.
  useEffect(() => {
    document.getElementById(`${acId}-${acIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [acId, acIndex, acPicked]);

  const segClass = (seg: Segment) => {
    if (seg.kind === "name") {
      // Still typing this one: not an error yet.
      if (edit && seg.end === edit.caret) return "sx-t-name";
      const known =
        seg.text
          .split(".")
          .reduce<unknown>(
            (o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
            defs,
          ) !== undefined;
      return known ? "sx-t-name" : "sx-t-name-unknown";
    }
    return `sx-t-${seg.kind}`;
  };

  const status = useMemo(() => {
    let sum = 0;
    let count = 0;
    let nums = 0;
    let min = Infinity;
    let max = -Infinity;
    let seen = 0;
    for (const range of sel.ranges) {
      for (let r = range.r1; r <= range.r2 && seen < 200_000; r += 1)
        for (let c = range.c1; c <= range.c2; c += 1) {
          seen += 1;
          const v = valueAt(r, c);
          if (v === undefined || v === "") continue;
          count += 1;
          if (typeof v === "number") {
            sum += v;
            nums += 1;
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
    }
    return { sum, count, nums, min, max };
  }, [sel, valueAt]);
  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);
  // Layout effect: the app's format bar must see the new selection before the next click
  // (a passive effect left one quick click acting on the previous cell).
  useLayoutEffect(() => {
    onSelectionChange?.(sel);
  }, [sel, onSelectionChange]);

  // Range size is not expressed by focus (focus stays on the active cell): say it, debounced so
  // holding Shift+arrow gives one line when the key is released, not one per step.
  const selKey = sel.ranges.map((x) => `${x.r1},${x.c1},${x.r2},${x.c2}`).join(";");
  const lastSaidSel = useRef("");
  useEffect(() => {
    if (edit || !gridOwnsFocus.current) return;
    const t = window.setTimeout(() => {
      const range = lastRange(sel);
      const all =
        sel.ranges.length === 1 && isWholeRows(range, bounds) && isWholeCols(range, bounds);
      const text = selectionSpeech(sel.ranges, headerName, {
        all,
        wholeRows: isWholeRows(range, bounds),
        wholeCols: isWholeCols(range, bounds),
        sum: status.nums > 0 ? status.sum : null,
      });
      if (text && text !== lastSaidSel.current) say(text);
      lastSaidSel.current = text;
    }, 250);
    return () => window.clearTimeout(t);
    // selKey covers sel.ranges; status follows sel.
  }, [selKey, edit]);

  // Popover placement. Phone: above the docked editor. Tablet: below the cell, or
  // above it when the keyboard leaves too little room below.
  const vpTop = scrollerRef.current?.getBoundingClientRect().top ?? 0;
  const roomBelow = vv.top + vv.height - vpTop - (inputBox.top + rowH + 4);
  const acPlacement: "dock" | "below" | "above" = docked
    ? "dock"
    : coarse && roomBelow < 220 && inputBox.top > roomBelow
      ? "above"
      : "below";
  const acStyle: CSSProperties =
    acPlacement === "dock"
      ? {
          position: "fixed",
          left: vv.left + 8,
          width: vv.width - 16,
          top: "auto",
          bottom: window.innerHeight - dockTop + 4,
          maxHeight: Math.min(4.5 * 44 + 8, Math.max(132, dockTop - vv.top - 16)),
        }
      : acPlacement === "above"
        ? {
            left: inputBox.left,
            top: "auto",
            bottom: scroll.h - inputBox.top + 4,
            maxHeight: Math.max(132, inputBox.top - 8),
          }
        : {
            left: inputBox.left,
            top: inputBox.top + rowH + 4,
            maxHeight: coarse ? Math.max(132, roomBelow - 8) : 288,
          };

  // Variant B callout after a handle drag: the iOS-style edit menu, at the selection.
  const calloutW = 300;
  const selTopY = rowTopInView(hRange.r1);
  const calloutTop =
    selTopY - 52 >= HEAD
      ? selTopY - 52
      : Math.min(scroll.h - 52, rowTopInView(hRange.r2) + rowH + 12);
  const calloutLeft = Math.max(4, Math.min(scroll.w - calloutW - 4, colLeftInView(hRange.c1)));

  // Fresh each render: the active row re-renders, the others stay memoised.
  const hostProps: HostProps | null = cellFocus
    ? {
        composing,
        describedBy: activeDetails ? `${gridId}-desc` : undefined,
        onKeyDown: (e) => onCellKeyDown(e),
        onInput: (e) => onCellInput(e.currentTarget),
        onCompositionStart: () => setComposing(true),
        onCompositionEnd: (e) => {
          setComposing(false);
          onCellInput(e.currentTarget, true);
        },
        onCopy: (e) => onCopyOrCut(e as unknown as ClipboardEvent<HTMLInputElement>, false),
        onCut: (e) => onCopyOrCut(e as unknown as ClipboardEvent<HTMLInputElement>, true),
        onPaste: (e) => onPaste(e as unknown as ClipboardEvent<HTMLInputElement>),
      }
    : null;
  const lr = lastRange(sel);
  const nameBox = sel.ranges.length > 1 ? `${sel.ranges.length} ranges` : rangeLabel(lr, colRef);
  const barValue = edit ? edit.draft : rowCount && colCount ? fileFormAt(active.r, active.c) : "";
  // The formula bar colours a formula the same way the cell editor does, editing or not.
  const barIsFormula = barValue.startsWith("=");
  const barSegs = !barIsFormula ? [] : edit ? segs : segments(barValue, resolver);
  const mirrorSpans = (list: Segment[]) =>
    list.map((seg, i) =>
      seg.kind === "ref" ? (
        <span
          key={i}
          className="sx-t-ref"
          data-ref-color={seg.color}
          style={{ color: REF_COLORS[seg.color] }}
        >
          {seg.text}
        </span>
      ) : (
        <span key={i} className={segClass(seg)}>
          {seg.text}
        </span>
      ),
    );
  const syncBarMirror = () => {
    const input = barRef.current;
    const mirror = barMirrorRef.current;
    if (input && mirror) mirror.scrollLeft = input.scrollLeft;
  };

  return (
    <div
      ref={rootRef}
      className="sx-root"
      style={{ height }}
      onFocusCapture={(e) => {
        const t = e.target as HTMLElement;
        gridOwnsFocus.current = t === inputRef.current || !!t.closest?.('[role="grid"]');
      }}
      onBlurCapture={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !rootRef.current?.contains(next)) gridOwnsFocus.current = false;
      }}
    >
      {/* The bar keeps its place in the layout; on a phone it docks above the keyboard while editing. */}
      <div
        ref={barSlotRef}
        className={`sx-bar-slot${chromeInset > 0 ? " is-overlay" : ""}`}
        style={{
          ...(docked ? { height: 41 } : null),
          ...(chromeInset > 0 ? { top: chromeInset } : null),
        }}
      >
        <div
          className={docked ? "sx-dock" : "sx-bar-host"}
          data-testid="dock"
          data-docked={docked ? "true" : undefined}
          style={
            docked ? { left: vv.left, width: vv.width, top: dockTop, height: dockH } : undefined
          }
        >
          {docked && sigHelp ? (
            <div className="sx-dock-sig" role="tooltip" data-testid="signature">
              {sigHelp.sig.name}(
              {sigHelp.sig.params.map((p, i) => (
                <span key={p + i}>
                  {i > 0 ? ", " : ""}
                  {i === Math.min(sigHelp.arg, sigHelp.sig.params.length - 1) ||
                  (p === "…" && sigHelp.arg >= i) ? (
                    <b>{p}</b>
                  ) : (
                    p
                  )}
                </span>
              ))}
              )
            </div>
          ) : null}
          {docked && suggestions && suggestions.items.length > 0 ? (
            // Phone: suggestions are chips in the dock, so no list covers the cell being edited.
            <div
              className="sx-dock-keys is-suggestions"
              role="listbox"
              aria-orientation="horizontal"
              id={acId}
              aria-label="Suggestions"
              data-testid="autocomplete"
              data-placement="dock"
            >
              {suggestions.items.map((item, i) => (
                <div
                  key={`${item.kind}${item.label}`}
                  id={`${acId}-${i}`}
                  role="option"
                  aria-selected={i === Math.min(acIndex, suggestions.items.length - 1)}
                  className="sx-chip"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => acceptSuggestion(i)}
                >
                  {optionLabel(item)}
                </div>
              ))}
            </div>
          ) : docked ? (
            <div className="sx-dock-keys" role="toolbar" aria-label="Formula symbols">
              {FORMULA_KEYS.map((k) => (
                <button
                  type="button"
                  tabIndex={-1}
                  key={k}
                  className="sx-dock-key"
                  data-testid={`key-${k}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertSymbol(k)}
                >
                  {k}
                </button>
              ))}
            </div>
          ) : null}
          <div className="sx-bar">
            <NameBox inputRef={nameBoxRef} value={nameBox} onGo={goTo} onLeave={focusGrid} />
            <span className="sx-fx" aria-hidden="true">
              fx
            </span>
            <div className="sx-bar-field">
              {barIsFormula ? (
                <div
                  ref={barMirrorRef}
                  className="sx-bar-mirror"
                  aria-hidden="true"
                  data-testid="bar-mirror"
                >
                  {mirrorSpans(barSegs)}
                </div>
              ) : null}
              <input
                ref={barRef}
                className={`sx-bar-input${barIsFormula ? " is-formula" : ""}`}
                onScroll={syncBarMirror}
                onKeyUp={syncBarMirror}
                data-testid="formula-bar"
                aria-label="Formula bar"
                value={barValue}
                onPointerDown={() => {
                  barPointer.current = true;
                }}
                onFocus={() => {
                  // Spike 8: only a click starts editing. Tabbing through the bar (screen reader users
                  // exploring the toolbar) must not open the cell editor; typing does (onChange).
                  if (editRef.current) setEdit({ ...editRef.current, source: "bar" });
                  else if (barPointer.current) startEdit("edit", undefined, "bar");
                  barPointer.current = false;
                }}
                onChange={(e) =>
                  onInputChange(
                    e.target.value,
                    e.target.selectionStart ?? e.target.value.length,
                    "bar",
                  )
                }
                onSelect={(e) => {
                  const cur = editRef.current;
                  const caret = (e.target as HTMLInputElement).selectionStart ?? 0;
                  if (cur && cur.source === "bar" && cur.caret !== caret)
                    setEdit({ ...cur, caret });
                }}
                onKeyDown={(e) => onInputKeyDown(e, "bar")}
                onBlur={(e) => {
                  // iOS "Done", or a tap that moves focus out of the sheet, ends the edit.
                  const next = e.relatedTarget as HTMLElement | null;
                  if (
                    editRef.current?.source === "bar" &&
                    next !== inputRef.current &&
                    !next?.closest?.(".sx-root")
                  )
                    commit(null);
                }}
                enterKeyHint={docked ? "enter" : undefined}
              />
            </div>
            {docked ? (
              <>
                <button
                  type="button"
                  tabIndex={-1}
                  className="sx-dock-btn"
                  aria-label="Cancel edit"
                  data-testid="dock-cancel"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={cancel}
                >
                  ✕
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  className="sx-dock-btn is-primary"
                  aria-label="Save cell"
                  data-testid="dock-commit"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commit(null)}
                >
                  ✓
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>
      <div
        className="sx-viewport"
        data-touch-variant={touchVariant}
        data-coarse={coarse ? "true" : undefined}
        style={{ ["--sx-row-h" as string]: `${rowH}px`, ["--sx-zoom" as string]: String(zoom) }}
      >
        <div
          ref={scrollerRef}
          className="sx-scroller"
          role="grid"
          aria-label={view.name ? `${view.name} sheet` : "Sheet"}
          aria-rowcount={rowCount + 1}
          aria-colcount={colCount + 1}
          aria-multiselectable="true"
          aria-describedby={`${gridId}-help`}
          data-testid="grid"
          style={{
            inset: 0,
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            const d = drag.current;
            if (d?.kind === "touch") window.clearTimeout(d.timer);
            drag.current = null;
            setFillPreview(null);
            setDrop(null);
          }}
          onMouseDown={(e) => e.preventDefault()}
          onTouchEnd={(e) => {
            if (!suppressCompat.current) return;
            suppressCompat.current = false;
            e.preventDefault();
          }}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
          onClick={onAtClick}
        >
          <div
            role="rowgroup"
            className="sx-layer sx-layer--sticky"
            data-frozen={frozen > 0 ? "true" : undefined}
            style={{
              position: "sticky",
              top: 0,
              zIndex: 3,
              width: totalW + rowHeadW,
              height: HEAD + frozenH,
            }}
          >
            {topInset > 0 ? (
              <div
                className="sx-topband"
                aria-hidden="true"
                style={{ height: topInset, width: Math.max(totalW + rowHeadW, scroll.w) }}
              />
            ) : null}
            <div
              role="row"
              aria-rowindex={1}
              className="sx-row"
              style={{
                top: topInset,
                height: HEADER_H,
                width: totalW + rowHeadW,
                background: "var(--sx-head-bg)",
                borderBottom: "1px solid var(--sx-line-strong)",
                boxSizing: "border-box",
              }}
            >
              <div
                className="sx-corner"
                data-testid="corner"
                role="columnheader"
                aria-colindex={1}
                style={{
                  position: "sticky",
                  left: 0,
                  width: rowHeadW,
                  height: HEADER_H,
                  zIndex: 4,
                }}
              >
                <span className="sx-sr">Row</span>
              </div>
              {frozenCols > 0 ? (
                <div
                  role="presentation"
                  className="sx-frozen-cols sx-frozen-cols--head"
                  style={{ left: rowHeadW, width: frozenW, height: HEADER_H }}
                >
                  {visCols.filter((c) => c < frozenCols).map((c) => colHead(c, lefts[c] ?? 0))}
                  {visCols.filter((c) => c < frozenCols).map((c) => resizer(c, lefts[c + 1] ?? 0))}
                </div>
              ) : null}
              {visCols
                .filter((c) => c >= frozenCols)
                .map((c) => colHead(c, rowHeadW + (lefts[c] ?? 0)))}
              {visCols
                .filter((c) => c >= frozenCols)
                .map((c) => resizer(c, rowHeadW + (lefts[c + 1] ?? 0)))}
              {showHandles && hWholeCols
                ? handle(false, "col", {
                    left: rowHeadW + (lefts[hRange.c1] ?? 0),
                    top: HEADER_H / 2,
                  })
                : null}
              {showHandles && hWholeCols
                ? handle(true, "col", {
                    left: rowHeadW + (lefts[hRange.c2 + 1] ?? 0),
                    top: HEADER_H / 2,
                  })
                : null}
              {readOnly ? null : (
                <AddTip label="Add column">
                  <button
                    type="button"
                    className="sx-add sx-add--col"
                    data-testid="add-column"
                    aria-label="Add column"
                    style={{ left: rowHeadW + totalW, height: HEADER_H }}
                    onPointerDown={stopGrid}
                    onClick={(e) => {
                      e.stopPropagation();
                      insertColsAt(colCount, 1);
                    }}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                </AddTip>
              )}
              {drop?.axis === "col" ? (
                <div
                  className="sx-o sx-o-drop"
                  data-testid="drop-indicator"
                  style={{
                    left: rowHeadW + (lefts[drop.index] ?? totalW) - 1,
                    top: 0,
                    width: 3,
                    height: HEADER_H,
                  }}
                />
              ) : null}
            </div>
            {Array.from({ length: frozen }, (_, r) => renderRow(r, HEAD + r * rowH))}
            {frozen > 0 ? (
              <div
                className="sx-overlay"
                aria-hidden="true"
                style={{ top: HEAD, height: frozenH, zIndex: 1 }}
              >
                {overlayFor(0, frozen - 1, (r) => r * rowH)}
              </div>
            ) : null}
            {frozen > 0 ? frozenOverlay(0, frozen - 1, (r) => r * rowH, HEAD, frozenH) : null}
            {frozen > 0 && showHandles ? (
              <div className="sx-overlay" style={{ top: HEAD, height: frozenH, zIndex: 2 }}>
                {handlesFor(0, frozen - 1, (r) => r * rowH)}
              </div>
            ) : null}
          </div>
          <div
            role="rowgroup"
            className="sx-layer"
            data-testid="body"
            data-rows={`${first}-${last}`}
            data-row-h={rowH}
            style={{ width: totalW + rowHeadW, height: bodyH }}
          >
            {bodyRowIdx.map((r) => renderRow(r, (r - frozen) * rowH))}
            <div
              hidden={readOnly}
              className="sx-add-row"
              style={{ top: bodyRows * rowH, width: totalW + rowHeadW, height: rowH }}
            >
              <AddTip label="Add a row at the end">
                <button
                  type="button"
                  className="sx-add sx-add--row"
                  data-testid="add-row"
                  onPointerDown={stopGrid}
                  onClick={(e) => {
                    e.stopPropagation();
                    revealEnd.current = true;
                    insertRowsAt(rowCount, 1);
                  }}
                >
                  <Plus aria-hidden="true" />
                  Add row
                </button>
              </AddTip>
            </div>
            <div className="sx-overlay" aria-hidden="true" style={{ zIndex: 1 }}>
              {overlayFor(Math.max(frozen, first), last, (r) => (r - frozen) * rowH)}
            </div>
            {frozenOverlay(Math.max(frozen, first), last, (r) => (r - frozen) * rowH, 0, bodyH)}
            {showHandles ? (
              <div className="sx-overlay" style={{ zIndex: 2 }}>
                {handlesFor(Math.max(frozen, first), last, (r) => (r - frozen) * rowH)}
              </div>
            ) : null}
          </div>
        </div>

        <div
          className={`sx-input-wrap ${edit ? "is-editing" : "is-nav"}${docked ? " is-bar-edit" : ""}`}
          style={inputBox}
          data-testid="editor-wrap"
        >
          {isFormula && edit?.source === "cell" ? (
            <div className="sx-mirror" aria-hidden="true" data-testid="mirror">
              {mirrorSpans(segs)}
            </div>
          ) : null}
          <input
            ref={inputRef}
            className={`sx-input${isFormula && edit?.source === "cell" ? " is-formula" : ""}`}
            data-testid="cell-input"
            aria-label={
              edit
                ? `Editing ${cellPlace(headerName(edit.c), edit.r)}${edit.mode === "enter" ? "" : ", edit mode"}`
                : cellFocus
                  ? "Cell editor"
                  : "Sheet"
            }
            aria-describedby={edit && (sigHelp || columnHint) ? `${gridId}-sig` : undefined}
            aria-activedescendant={
              edit && suggestions
                ? `${acId}-${Math.min(acIndex, suggestions.items.length - 1)}`
                : !edit && !cellFocus && activeRendered
                  ? `${gridId}-cell-${active.r}-${active.c}`
                  : undefined
            }
            // Cell focus model: the editor is only reachable while editing.
            inert={cellFocus && !edit ? true : undefined}
            tabIndex={cellFocus && !edit ? -1 : undefined}
            // While editing, the editor is an APG combobox (autocomplete list); aria-expanded is not valid on a textbox.
            role={edit ? "combobox" : undefined}
            aria-autocomplete={edit ? "list" : undefined}
            aria-controls={edit && suggestions ? acId : undefined}
            aria-expanded={edit ? !!suggestions : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            inputMode={edit ? "text" : "none"}
            value={edit && edit.source === "cell" ? edit.draft : edit ? edit.draft : ""}
            onChange={(e) =>
              onInputChange(
                e.target.value,
                e.target.selectionStart ?? e.target.value.length,
                "cell",
              )
            }
            onSelect={(e) => {
              const cur = editRef.current;
              const caret = (e.target as HTMLInputElement).selectionStart ?? 0;
              if (cur && cur.source === "cell" && cur.caret !== caret) setEdit({ ...cur, caret });
            }}
            onKeyDown={(e) => onInputKeyDown(e, "cell")}
            onCopy={(e) => onCopyOrCut(e, false)}
            onCut={(e) => onCopyOrCut(e, true)}
            onPaste={onPaste}
            onBlur={(e) => {
              // Leaving the sheet commits, like every spreadsheet; moving into the bar does not.
              const next = e.relatedTarget as HTMLElement | null;
              if (editRef.current && next !== barRef.current && !next?.closest?.(".sx-root"))
                commit(null);
            }}
          />
        </div>

        {edit && suggestions && !docked ? (
          <div
            className="sx-popover"
            role="listbox"
            id={acId}
            aria-label="Suggestions"
            data-testid="autocomplete"
            data-placement={acPlacement}
            style={acStyle}
            onMouseDown={(e) => e.preventDefault()}
            onTouchEnd={(e) => {
              if (!suppressCompat.current) return;
              suppressCompat.current = false;
              e.preventDefault();
            }}
          >
            {suggestions.items.map((item, i) => (
              <div
                key={`${item.kind}${item.label}`}
                id={`${acId}-${i}`}
                role="option"
                aria-selected={
                  (!suggestions.passive || acPicked) &&
                  i === Math.min(acIndex, suggestions.items.length - 1)
                }
                className="sx-option"
                onClick={() => acceptSuggestion(i)}
              >
                {item.kind === "value" ? null : (
                  <span className="sx-option-kind">
                    {item.kind === "fn" ? "fx" : item.kind === "col" ? "col" : "name"}
                  </span>
                )}
                {optionLabel(item)}
                <span className="sx-option-detail">{item.detail}</span>
              </div>
            ))}
          </div>
        ) : null}
        {edit && columnHint && !sigHelp && !docked ? (
          <div
            className="sx-popover sx-sig"
            role="tooltip"
            id={`${gridId}-sig`}
            data-testid="column-hint"
            style={
              acPlacement === "above"
                ? { left: inputBox.left, top: inputBox.top + rowH + 4 }
                : { left: inputBox.left, top: Math.max(0, inputBox.top - 58) }
            }
          >
            <div>
              Did you mean <b>{hereText(fileRef(columnHint))}</b>?
            </div>
            <div className="sx-sig-summary">{fileRef(columnHint)} is the whole column.</div>
          </div>
        ) : null}
        {edit && sigHelp && !docked ? (
          <div
            className="sx-popover sx-sig"
            role="tooltip"
            id={`${gridId}-sig`}
            data-testid="signature"
            style={
              acPlacement === "above"
                ? { left: inputBox.left, top: inputBox.top + rowH + 4 }
                : { left: inputBox.left, top: Math.max(0, inputBox.top - 58) }
            }
          >
            <div>
              {sigHelp.sig.name}(
              {sigHelp.sig.params.map((p, i) => (
                <span key={p + i}>
                  {i > 0 ? ", " : ""}
                  {i === Math.min(sigHelp.arg, sigHelp.sig.params.length - 1) ||
                  (p === "…" && sigHelp.arg >= i) ? (
                    <b>{p}</b>
                  ) : (
                    p
                  )}
                </span>
              ))}
              )
            </div>
            <div className="sx-sig-summary">{sigHelp.sig.summary}</div>
          </div>
        ) : null}
        {showCallout && coarse && touchVariant === "b" && !edit ? (
          <div
            className="sx-callout"
            role="toolbar"
            aria-label="Selection actions"
            data-testid="callout"
            style={{ left: calloutLeft, top: calloutTop }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {(
              [
                ["cut", "Cut", () => void copyFromMenu(true)],
                ["copy", "Copy", () => void copyFromMenu(false)],
                ["paste", "Paste", () => void pasteFromMenu(false)],
                ["fill", "Fill", () => setFillFor(lastRange(selRef.current))],
              ] as const
            ).map(([id, label, run]) => (
              <button
                key={id}
                type="button"
                tabIndex={-1}
                data-testid={`callout-${id}`}
                onClick={() => {
                  setCallout(null);
                  run();
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              tabIndex={-1}
              aria-label="More actions"
              data-testid="callout-more"
              onClick={(e) => {
                setCallout(null);
                const kind = hWholeRows ? "row" : hWholeCols ? "col" : "cell";
                openMenuAt(e.clientX, e.clientY, kind);
              }}
            >
              ⋯
            </button>
          </div>
        ) : null}
        {toast ? (
          <div className="sx-toast" role="status">
            {toast}
          </div>
        ) : null}
        <GridScrollbars
          scrollerRef={scrollerRef}
          top={HEAD + frozenH}
          start={rowHeadW + frozenW}
          contentKey={`${totalW}x${bodyH}`}
        />
      </div>
      <div className="sx-status" data-testid="status" hidden={!showStatus}>
        {status.count > 1 ? (
          <>
            {status.nums > 0 ? <span>Sum {Number(status.sum.toFixed(10))}</span> : null}
            {status.nums > 0 ? (
              <span>Average {Number((status.sum / status.nums).toFixed(10))}</span>
            ) : null}
            <span>Count {status.count}</span>
          </>
        ) : null}
        {edit ? (
          <span data-testid="edit-mode">{edit.mode === "enter" ? "Enter" : "Edit"}</span>
        ) : null}
      </div>
      {/* Two polite regions, alternated, so a repeated message is spoken again. */}
      <div className="sx-sr" aria-live="polite" data-testid="live-a">
        {live.n % 2 === 1 ? live.text : ""}
      </div>
      <div className="sx-sr" aria-live="polite" data-testid="live-b">
        {live.n % 2 === 0 && live.n > 0 ? live.text : ""}
      </div>
      <div id={`${gridId}-desc`} hidden>
        {activeDetails}
      </div>
      <div id={`${gridId}-help`} hidden>
        Arrow keys move. Enter or F2 edits, Escape cancels. Tab moves to the next cell. F6 leaves
        the sheet. Shift+F10 opens the cell menu.
      </div>
      {widthDialog ? (
        <WidthDialog
          title={
            widthDialog.cols.length === 1
              ? `Width of column ${headerName(widthDialog.cols[0]!)}`
              : `Width of ${widthDialog.cols.length} columns`
          }
          initial={Math.round(widths[widthDialog.cols[0] ?? 0] ?? DEFAULT_W)}
          onCancel={() => {
            setWidthDialog(null);
            focusGrid();
          }}
          onSave={(w) => {
            doc.transact(() => {
              for (const c of widthDialog.cols) {
                const col = columns[c];
                if (col) setColumnWidth(sheet, col.colId, w);
              }
            }, LOCAL);
            setWidthDialog(null);
            say(`Width set to ${w} pixels`);
            focusGrid();
          }}
        />
      ) : null}
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={
            menu.kind === "row"
              ? "Row actions"
              : menu.kind === "col"
                ? "Column actions"
                : "Cell actions"
          }
          items={menuItems(menu.kind)}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) focusGrid();
          }}
        />
      ) : null}
    </div>
  );
}
