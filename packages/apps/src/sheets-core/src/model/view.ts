import type * as Y from "yjs";
import type { ColumnType } from "../ycsv/types";
import { readMergeIds, resolveMerges, type MergeRange } from "./merges";
import { resolveOrder } from "./order";
import { normalizeTabColor } from "./tab-color";
import { bookOf, partsOf, sheetIds, sheetOrderOf, sheetsOf, type SheetParts } from "./workbook";

/**
 * Spec §3.3.1 style fields the grid draws. `fill` and `color` are static hex here; a
 * conditional `IF(...)` is in `StyleFormulas` (conditional formatting, see cond-format.ts).
 */
export type CellStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  align?: "left" | "center" | "right";
  wrap?: boolean;
  fill?: string;
  color?: string;
  border?: boolean;
};

/** Spec §3.3.1 conditional styling: the `IF(...)` text of a column's `fill`, `color`, `bold`, `italic`, `underline` or `strikethrough`. */
export type StyleFormulas = Partial<
  Record<"fill" | "color" | "bold" | "italic" | "underline" | "strikethrough", string>
>;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Spec §3.3.2 column validation (shown in the settings panel; the grid does not enforce it yet). */
export type ColumnValidation = {
  required?: boolean;
  range?: { min?: number; max?: number; integer?: boolean };
  list?: string | string[];
  pattern?: string;
  /** With `list`: a value off the list is only warned about (YCSV §3.3.2 `list_warn`). */
  list_warn?: boolean;
  /** With `list`: `false` hides the dropdown arrow on the active cell (`list_arrow`). */
  list_arrow?: boolean;
};

export type SheetColumn = {
  colId: string;
  ref: string;
  name?: string;
  type?: ColumnType;
  currency?: string;
  locale?: string;
  /** Spec §6.1 Intl options. */
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  /** Spec §6.2 Intl options. */
  dateStyle?: "full" | "long" | "medium" | "short";
  timeStyle?: "full" | "long" | "medium" | "short";
  style?: CellStyle;
  /** The column's `style` as written, every field (what a write starts from, so none is lost). */
  rawStyle?: Record<string, unknown>;
  /** Conditional style formulas of the column, as written in the file. */
  styleFormulas?: StyleFormulas;
  validate?: ColumnValidation;
  width?: number;
  /** Spec §3.3 `hidden`: drawn at zero width; still counts in formulas and downloads. */
  hidden?: boolean;
};

const INTL_STYLES = new Set(["full", "long", "medium", "short"]);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const intlStyle = (v: unknown) =>
  typeof v === "string" && INTL_STYLES.has(v) ? (v as SheetColumn["dateStyle"]) : undefined;

function readStyle(v: unknown): CellStyle | undefined {
  if (!v || typeof v !== "object") return undefined;
  const s = v as Record<string, unknown>;
  const align =
    s.align === "left" || s.align === "center" || s.align === "right" ? s.align : undefined;
  const out: CellStyle = {};
  if (s.bold === true) out.bold = true;
  if (s.italic === true) out.italic = true;
  if (s.underline === true) out.underline = true;
  if (s.strikethrough === true) out.strikethrough = true;
  if (align) out.align = align;
  if (s.wrap === true) out.wrap = true;
  if (typeof s.fill === "string" && HEX.test(s.fill)) out.fill = s.fill;
  if (typeof s.color === "string" && HEX.test(s.color)) out.color = s.color;
  if (s.border === true) out.border = true;
  return Object.keys(out).length ? out : undefined;
}

function readStyleFormulas(v: unknown): StyleFormulas | undefined {
  if (!v || typeof v !== "object") return undefined;
  const s = v as Record<string, unknown>;
  const out: StyleFormulas = {};
  for (const key of ["fill", "color", "bold", "italic", "underline", "strikethrough"] as const) {
    const value = s[key];
    if (typeof value === "string" && !HEX.test(value) && value.trim() !== "") out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function readColumn(colId: string, map: Y.Map<unknown> | undefined): SheetColumn {
  const rest = map?.get("rest");
  const record = rest && typeof rest === "object" ? (rest as Record<string, unknown>) : {};
  const name = map?.get("name");
  const type = map?.get("type");
  const width = map?.get("width");
  const hidden = map?.get("hidden");
  return {
    colId,
    ref: String(map?.get("ref") ?? ""),
    name: typeof name === "string" ? name : undefined,
    type: typeof type === "string" ? (type as ColumnType) : undefined,
    currency: typeof record.currency === "string" ? record.currency : undefined,
    locale: typeof record.locale === "string" ? record.locale : undefined,
    minimumFractionDigits: num(record.minimumFractionDigits),
    maximumFractionDigits: num(record.maximumFractionDigits),
    dateStyle: intlStyle(record.dateStyle),
    timeStyle: intlStyle(record.timeStyle),
    style: readStyle(record.style),
    rawStyle:
      record.style && typeof record.style === "object"
        ? (record.style as Record<string, unknown>)
        : undefined,
    styleFormulas: readStyleFormulas(record.style),
    validate:
      record.validate && typeof record.validate === "object"
        ? (record.validate as ColumnValidation)
        : undefined,
    hidden: typeof hidden === "boolean" ? hidden : record.hidden === true,
    width:
      typeof width === "number"
        ? width
        : typeof record.width === "number"
          ? record.width
          : undefined,
  };
}

/**
 * Main-thread read cache of one sheet: the resolved row and column order (spike 9 read rule)
 * and index maps. Rebuilt lazily after a structural change, never on a cell edit, so a
 * cell edit at 50k rows costs no O(rows) work on the main thread (spike 4's `setCell` scan
 * cost 6 ms at 50k).
 *
 * Inside an open transaction the cache can be stale (observers fire at its end); `fresh()`
 * resolves from the live arrays for code that mutates and reads in one transaction.
 */
export class SheetView {
  readonly parts: SheetParts;
  private rows: { ids: string[]; index: Map<string, number> } | null = null;
  private cols: {
    list: SheetColumn[];
    ids: string[];
    refs: string[];
    index: Map<string, number>;
  } | null = null;
  private mergeList: MergeRange[] = [];
  private mergesFresh = false;
  private readonly onRows = () => {
    this.rows = null;
    this.mergesFresh = false;
  };
  private readonly onCols = () => {
    this.cols = null;
    this.mergesFresh = false;
  };
  private readonly onMeta = () => {
    this.mergesFresh = false;
  };

  constructor(
    readonly doc: Y.Doc,
    readonly id: string,
  ) {
    const map = sheetsOf(doc).get(id);
    if (!map) throw new Error(`no sheet ${id}`);
    this.parts = partsOf(map);
    this.parts.rowOrder.observe(this.onRows);
    // Shallow: row added or removed. Cell edits inside a row do not touch the order.
    this.parts.rowData.observe(this.onRows);
    this.parts.colOrder.observe(this.onCols);
    this.parts.colData.observeDeep(this.onCols);
    this.parts.meta.observe(this.onMeta);
  }

  destroy(): void {
    this.parts.rowOrder.unobserve(this.onRows);
    this.parts.rowData.unobserve(this.onRows);
    this.parts.colOrder.unobserve(this.onCols);
    this.parts.colData.unobserveDeep(this.onCols);
    this.parts.meta.unobserve(this.onMeta);
  }

  private inTransaction(): boolean {
    return (this.doc as unknown as { _transaction: unknown })._transaction !== null;
  }

  private rowState() {
    if (this.rows && !this.inTransaction()) return this.rows;
    const ids = resolveOrder(this.parts.rowOrder.toArray(), this.parts.rowData);
    const index = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 1) index.set(ids[i] as string, i);
    const state = { ids, index };
    if (!this.inTransaction()) this.rows = state;
    return state;
  }

  private colState() {
    if (this.cols && !this.inTransaction()) return this.cols;
    const ids = resolveOrder(this.parts.colOrder.toArray(), this.parts.colData);
    const list = ids.map((colId) => readColumn(colId, this.parts.colData.get(colId)));
    const index = new Map<string, number>();
    ids.forEach((id, i) => index.set(id, i));
    const state = { list, ids, refs: list.map((col) => col.ref), index };
    if (!this.inTransaction()) this.cols = state;
    return state;
  }

  get ref(): string {
    return String(this.parts.map.get("ref") ?? "");
  }
  /** Sheet `hidden` (spec §3.2): left out of the sheet list; data and formulas still work. */
  get hidden(): boolean {
    return this.parts.meta.get("hidden") === true;
  }
  get name(): string {
    const name = this.parts.map.get("name");
    return typeof name === "string" ? name : this.ref;
  }
  /** Tab colour (YCSV §3.2 `tab_color`), `#rrggbb` or undefined. */
  get tabColor(): string | undefined {
    return normalizeTabColor(this.parts.meta.get("tab_color"));
  }
  get rowIds(): string[] {
    return this.rowState().ids;
  }
  get rowIndex(): Map<string, number> {
    return this.rowState().index;
  }
  get columns(): SheetColumn[] {
    return this.colState().list;
  }
  get colIds(): string[] {
    return this.colState().ids;
  }
  get colRefs(): string[] {
    return this.colState().refs;
  }
  get colIndex(): Map<string, number> {
    return this.colState().index;
  }
  /** Merged ranges by position; the same array until a merge, row or column changes. */
  get merges(): MergeRange[] {
    if (this.mergesFresh && !this.inTransaction()) return this.mergeList;
    const ids = readMergeIds(this.parts.meta);
    const next = ids.length ? resolveMerges(ids, this.rowIndex, this.colIndex) : [];
    if (JSON.stringify(next) !== JSON.stringify(this.mergeList)) this.mergeList = next;
    this.mergesFresh = !this.inTransaction();
    return this.mergeList;
  }
  get meta(): Y.Map<unknown> {
    return this.parts.meta;
  }

  rawById(rowId: string, colId: string): string {
    return this.parts.rowData.get(rowId)?.get(colId) ?? "";
  }

  raw(r: number, c: number): string {
    const rowId = this.rowIds[r];
    const colId = this.colIds[c];
    return rowId && colId ? this.rawById(rowId, colId) : "";
  }

  colIdByRef(ref: string): string | undefined {
    const i = this.colRefs.indexOf(ref);
    return i < 0 ? undefined : this.colIds[i];
  }
}

/**
 * Main-thread façade over a workbook doc: one cached view per sheet, the sheet order, and
 * one change counter for React (`useSyncExternalStore`).
 */
export class Workbook {
  private readonly views = new Map<string, SheetView>();
  private ids: string[] | null = null;
  private version = 0;
  private readonly listeners = new Set<() => void>();
  private readonly onSheets = () => {
    this.ids = null;
    for (const [id, view] of this.views) {
      if (!sheetsOf(this.doc).has(id)) {
        view.destroy();
        this.views.delete(id);
      }
    }
  };
  private readonly onTransaction = (tr: Y.Transaction) => {
    if (tr.changed.size === 0) return;
    this.version += 1;
    for (const listener of this.listeners) listener();
  };

  constructor(readonly doc: Y.Doc) {
    sheetsOf(doc).observe(this.onSheets);
    sheetOrderOf(doc).observe(this.onSheets);
    doc.on("afterTransaction", this.onTransaction);
  }

  destroy(): void {
    sheetsOf(this.doc).unobserve(this.onSheets);
    sheetOrderOf(this.doc).unobserve(this.onSheets);
    this.doc.off("afterTransaction", this.onTransaction);
    for (const view of this.views.values()) view.destroy();
    this.views.clear();
    this.listeners.clear();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  sheetIds(): string[] {
    if (!this.ids) this.ids = sheetIds(this.doc);
    return this.ids;
  }

  view(sheetId: string): SheetView | null {
    let view = this.views.get(sheetId);
    if (!view) {
      if (!sheetsOf(this.doc).has(sheetId)) return null;
      view = new SheetView(this.doc, sheetId);
      this.views.set(sheetId, view);
    }
    return view;
  }

  sheetIdByRef(ref: string): string | null {
    for (const id of this.sheetIds()) if (this.view(id)?.ref === ref) return id;
    return null;
  }

  /**
   * The defs formulas in this sheet see: the file-wide ones only (YCSV §3.5). A `defs` key
   * on a sheet is an unknown field, kept in the doc but not used.
   */
  defs(_sheetId: string): Record<string, unknown> {
    const book = bookOf(this.doc).get("defs");
    return book && typeof book === "object" ? { ...(book as Record<string, unknown>) } : {};
  }
}
