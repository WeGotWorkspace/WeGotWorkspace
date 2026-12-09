// One rendered grid row, and the add-row/column tip, for the SheetGrid.
import {
  memo,
  type ClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { isCellError } from "../formula/eval";
import type { CellStyle, ColumnValidation } from "../model/view";
import { cellColumn, type CellMetaMap } from "../model/cell-meta";
import { sheetsLabels } from "../sheets-labels";
import { type CellStyleMap } from "../model/ops";
import { type SheetRow, type ValueLookup } from "./use-sheet-data";
import { validationProblem } from "../model/validate";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";
import { ShowHiddenChip, type HiddenMenu } from "./grid-hidden";
import { cellName } from "./a11y";
import { conditionalLook, type StyleCtx } from "./style-formula";
import { cellLink } from "./links";
import { ERROR_HELP, showValue, SheetCol } from "./grid-shared";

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

/** Tooltip for the Add column / Add row buttons (own provider: the grid also runs alone). */
export function AddTip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export type GridRowProps = {
  row: SheetRow;
  r: number;
  top: number;
  /** 0 for a hidden row. */
  rowH: number;
  /** Bit 1: rows are hidden right above this one; bit 2: right below it, to the end of the sheet. */
  hiddenMark?: number;
  /** The chip that shows the hidden rows again (not for view or comment rights). */
  showHidden?: {
    label: string;
    count: number;
    edge?: "start" | "end";
    readOnly: boolean;
    menuOpen: boolean;
    onMenuOpenChange: (open: boolean) => void;
    menu: HiddenMenu;
    onShow: (ids?: string[]) => void;
  }[];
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
  /** Cell type, format and original-formula overrides keyed `rowId:colId`. */
  cellMeta: CellMetaMap;
  /** Columns frozen at the left: drawn in a sticky strip that stays while the row scrolls. */
  frozenCols: number;
  /** Definitions, for validation lists that name a def. */
  defs: Record<string, unknown>;
  ruleAt: (r: number, c: number) => ColumnValidation | undefined;
  /** What the conditional style formulas of the columns are evaluated in (one per change). */
  styleCtx: StyleCtx;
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
export const GridRow = memo(function GridRow(props: GridRowProps) {
  const {
    row,
    r,
    top,
    rowH,
    hiddenMark = 0,
    showHidden,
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
    cellMeta,
    cellStyles,
    frozenCols,
    defs,
    ruleAt,
    styleCtx,
  } = props;
  // One context per row: a rule's `@ref` is this row.
  const rowCtx = { ...styleCtx, currentRow: row.rowId };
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
    const base = columns[c]!;
    const key = `${row.rowId}:${base.colId}`;
    // A cell's own type and format replace the column's (spec §3.7).
    const own = cellMeta[key];
    const col = cellColumn(base, own);
    const lost = typeof own?.source_formula === "string" ? own.source_formula : null;
    const value = values.get(`${col.ref}@${row.rowId}`);
    const err = isCellError(value);
    // Spec §3.3.2: a value that breaks the column's rules is marked, not blocked.
    const invalid = err ? null : validationProblem(value, ruleAt(r, c), defs, col.type);
    const selected = spans.some(([a, b]) => c >= a && c <= b);
    const isActive = c === activeC;
    const text = value === undefined || value === "" ? "" : showValue(value, col);
    // A yes/no column draws a checkbox; the stored value stays true / false (§5). An empty cell
    // is unchecked; a text that is not yes/no stays text so nothing is hidden.
    const isCheck =
      col.type === "boolean" &&
      (value === true || value === false || value === undefined || value === "");
    const checked = value === true;
    const shown = (isActive && editing) || isCheck ? "" : text;
    const name = isCheck
      ? checked
        ? "Checked"
        : "Unchecked"
      : cellName(shown, err ? (value as string) : null);
    // Cell focus model: the active cell is the focus target and a plain-text editing host.
    // Its text is drawn by CSS (data-text) so the editable content starts empty.
    const h = isActive && !editing ? host : null;
    // A link is drawn when the cell is not being edited; the text in the file stays plain.
    const link =
      err || (isActive && editing) || typeof value !== "string" || value === ""
        ? null
        : cellLink(values.raw(`${col.ref}@${row.rowId}`));
    const ownStyle = cellStyles[key] as CellStyle | undefined;
    const look = conditionalLook(col, ownStyle ? { ...col.style, ...ownStyle } : col.style, rowCtx);
    return (
      <div
        key={col.colId}
        id={`${gridId}-cell-${r}-${c}`}
        role="gridcell"
        aria-colindex={c + 2}
        aria-selected={selected}
        aria-checked={isCheck ? checked : undefined}
        aria-label={h || err ? (link && !err ? `${name}, link` : name) : undefined}
        data-href={link?.href}
        aria-describedby={isActive ? activeDescribedBy : undefined}
        title={
          err
            ? ERROR_HELP[value as string]
            : (invalid ?? (lost ? sheetsLabels.lostFormula(lost) : undefined))
        }
        data-source-formula={lost ? "" : undefined}
        aria-invalid={invalid ? true : undefined}
        className={`sx-cell${typeof value === "number" ? " is-num" : ""}${err ? " is-error" : ""}${link ? " is-link" : ""}${invalid ? " is-invalid" : ""}${lost ? " is-lost-formula" : ""}${isActive ? " is-active" : ""}${h ? " is-host" : ""}${h?.composing ? " is-composing" : ""}${look?.bold ? " is-bold" : ""}${look?.italic ? " is-italic" : ""}${look?.underline ? " is-underline" : ""}${look?.strikethrough ? " is-strike" : ""}${look?.wrap ? " is-wrap" : ""}${look?.border ? " is-border" : ""}${look?.align ? ` is-align-${look.align}` : ""}${isCheck ? " has-check" : ""}`}
        style={
          {
            left,
            width: widths[c],
            display: widths[c] === 0 ? "none" : undefined,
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
        {h ? null : link ? (
          <a
            className="sx-link"
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            tabIndex={-1}
            draggable={false}
            onClick={(e) => e.preventDefault()}
          >
            {shown}
          </a>
        ) : (
          shown
        )}
        {isCheck ? (
          <span className={`sx-check${checked ? " is-checked" : ""}`} aria-hidden="true">
            {checked ? (
              <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
                <path
                  d="M3.5 8.5l3 3 6-6.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  };
  return (
    <div
      role="row"
      aria-rowindex={r + 2}
      className="sx-row"
      aria-hidden={rowH === 0 ? true : undefined}
      style={{
        top,
        height: rowH,
        width: totalW + rowHeadW,
        overflow: rowH === 0 ? "hidden" : undefined,
        // Cells and the row editor take their height from this.
        ["--sx-row-h" as string]: `${rowH}px`,
      }}
    >
      <div
        role="rowheader"
        aria-colindex={1}
        data-row-id={row.rowId}
        tabIndex={-1}
        className={`sx-rowhead${head === "whole" ? " is-whole" : head === "sel" ? " is-sel" : ""}${hiddenMark & 1 ? " has-hidden-above" : ""}${hiddenMark & 2 ? " has-hidden-below" : ""}`}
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
        {showHidden?.map((chip) => (
          <ShowHiddenChip
            key={chip.edge === "end" ? "end" : "above"}
            axis="row"
            count={chip.count}
            edge={chip.edge}
            label={chip.label}
            testId="show-hidden-rows"
            readOnly={chip.readOnly}
            menuOpen={chip.menuOpen}
            onMenuOpenChange={chip.onMenuOpenChange}
            menu={chip.menu}
            onShow={chip.onShow}
          />
        ))}
        <div
          aria-hidden="true"
          className="sx-rowresize"
          data-row={r}
          data-testid={`rowresize-${r}`}
        />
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
