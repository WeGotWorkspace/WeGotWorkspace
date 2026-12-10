// Single-cell `wrap` between the file and the editor. The file keeps it as
// `cells.<address>.style.wrap` (YCSV §3.3.1, §3.7); the editor keeps it by row id in
// `_cellStyles` so it follows the row through inserts and sorts. Other cell overrides stay
// in the raw `cells` map untouched.
import type * as Y from "yjs";
import { columnLetters } from "./column-letters";
import { refsThatMustBeQuoted } from "./id-refs";
import { CELL_STYLES } from "./ops";
import type { RefSheet } from "./refs";

type CellsMap = Record<string, Record<string, unknown>>;
/** `rowId:colId` → wrap, the part of the editor's cell styles that the file carries. */
export type WrapOverrides = Record<string, boolean>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** `$` markers are ignored (§3.6) except inside a quoted ref, where `$` is part of the name. */
export const UNQUOTED_DOLLAR = /\$(?=(?:[^']|'[^']*')*$)/g;

/** The column index for an address ref: a column ref (any case, §4.4 H3), or letters when it has none. */
function columnOf(ref: RefSheet, text: string): number {
  const plain = text.replace(UNQUOTED_DOLLAR, "");
  const bare =
    plain.length > 1 && plain.startsWith("'") && plain.endsWith("'")
      ? plain.slice(1, -1).replaceAll("''", "'")
      : plain;
  const lower = bare.toLowerCase();
  const named = ref.cols.findIndex((col) => col.ref !== "" && col.ref.toLowerCase() === lower);
  if (named >= 0) return named;
  return ref.cols.findIndex(
    (col, i) => col.ref === "" && columnLetters(i + 1).toLowerCase() === lower,
  );
}

/** A column and a row: `null` is a bare ref (the whole data column), `0` the header row. */
type Cell = { col: number; row: number | null };

function cellOf(ref: RefSheet, address: string): Cell | null {
  const whole = columnOf(ref, address);
  if (whole >= 0) return { col: whole, row: null };
  const text = address.replace(UNQUOTED_DOLLAR, "");
  const digits = /\d+$/.exec(text)?.[0] ?? "";
  // The longest column ref wins, so `q12` is column `q1` row 2 when `q1` exists.
  for (let n = 1; n <= digits.length; n += 1) {
    const col = columnOf(ref, text.slice(0, text.length - n));
    if (col >= 0) return { col, row: Number(text.slice(text.length - n)) };
  }
  return null;
}

/** Split `a1:b5` on its colon, but not on one inside a quoted ref. */
function splitRange(address: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < address.length; i += 1) {
    if (address[i] === "'") quoted = !quoted;
    else if (address[i] === ":" && !quoted) {
      parts.push(address.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(address.slice(from));
  return parts;
}

/**
 * Every `[col, row]` (data row from 1) an address names, or null when it names anything that
 * is not a data cell of the sheet: the header row, an unknown ref, a row past the end.
 */
function cellsOf(ref: RefSheet, address: string): [number, number][] | null {
  const parts = splitRange(address);
  if (parts.length > 2) return null;
  const a = cellOf(ref, parts[0] as string);
  const b = parts.length === 2 ? cellOf(ref, parts[1] as string) : a;
  // A bare column cannot be one end of a range with a row on the other.
  if (!a || !b || (a.row === null) !== (b.row === null)) return null;
  const last = ref.rowIds.length;
  const rows =
    a.row === null && b.row === null ? [1, last] : [a.row ?? b.row, b.row ?? a.row].map(Number);
  const [r1, r2] = [Math.min(...rows), Math.max(...rows)];
  if (r1 < 1 || r2 > last) return null;
  const out: [number, number][] = [];
  for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c += 1)
    for (let r = r1; r <= r2; r += 1) out.push([c, r]);
  return out;
}

/**
 * Split the file's `cells` into the wrap overrides (by `rowId:colId`) and the rest, which is
 * kept in the doc as written. A cell that only had `style.wrap` drops out of the rest.
 */
export function wrapFromFile(
  value: unknown,
  ref: RefSheet,
): { wrap: WrapOverrides; rest: CellsMap | null } {
  const wrap: WrapOverrides = {};
  if (!isRecord(value)) return { wrap, rest: null };
  const rest: CellsMap = {};
  for (const [address, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    const style = isRecord(raw.style) ? raw.style : undefined;
    if (typeof style?.wrap !== "boolean") {
      rest[address] = raw;
      continue;
    }
    const named = cellsOf(ref, address);
    // An address that names no data cell is not applied, and stays in the file as written.
    if (!named || named.length === 0) {
      rest[address] = raw;
      continue;
    }
    for (const [c, r] of named) wrap[`${ref.rowIds[r - 1]}:${ref.cols[c]?.colId}`] = style.wrap;
    const { wrap: _wrap, ...others } = style;
    const { style: _style, ...more } = raw;
    const kept: Record<string, unknown> = { ...more };
    if (Object.keys(others).length) kept.style = others;
    if (Object.keys(kept).length) rest[address] = kept;
  }
  return { wrap, rest: Object.keys(rest).length ? rest : null };
}

/** The wrap values of the editor's cell styles, for the rows and columns that still exist. */
export function wrapOverridesOf(styles: Record<string, Record<string, unknown>>): WrapOverrides {
  const out: WrapOverrides = {};
  for (const [key, style] of Object.entries(styles))
    if (typeof style.wrap === "boolean") out[key] = style.wrap;
  return out;
}

/** The file's `cells`: the raw rest plus one `style.wrap` entry per overridden cell. */
export function wrapToFile(rest: unknown, wrap: WrapOverrides, ref: RefSheet): CellsMap | null {
  const out: CellsMap = isRecord(rest) ? ({ ...rest } as CellsMap) : {};
  const quoted = ref.mustQuote ?? refsThatMustBeQuoted(ref.cols.map((col) => col.ref));
  const rowNumber = new Map(ref.rowIds.map((id, i) => [id, i + 1]));
  for (const [key, on] of Object.entries(wrap)) {
    const [rowId, colId] = key.split(":");
    const row = rowNumber.get(rowId as string);
    const c = ref.cols.findIndex((col) => col.colId === colId);
    if (!row || c < 0) continue;
    const col = ref.cols[c] as RefSheet["cols"][number];
    const name =
      col.ref === ""
        ? columnLetters(c + 1)
        : quoted.has(col.ref)
          ? `'${col.ref.replaceAll("'", "''")}'`
          : col.ref;
    const address = `${name}${row}`;
    const existing = isRecord(out[address]) ? (out[address] as Record<string, unknown>) : {};
    const style = isRecord(existing.style) ? existing.style : {};
    out[address] = { ...existing, style: { ...style, wrap: on } };
  }
  return Object.keys(out).length ? out : null;
}

/** Put the file's wrap overrides into the doc's `_cellStyles`, replacing earlier wrap values. */
export function writeWrapStyles(meta: Y.Map<unknown>, wrap: WrapOverrides): void {
  const raw = meta.get(CELL_STYLES);
  const next: Record<string, Record<string, unknown>> = {};
  if (isRecord(raw))
    for (const [key, style] of Object.entries(raw)) {
      const { wrap: _wrap, ...others } = style as Record<string, unknown>;
      if (Object.keys(others).length) next[key] = others;
    }
  for (const [key, on] of Object.entries(wrap)) next[key] = { ...next[key], wrap: on };
  if (JSON.stringify(next) === JSON.stringify(isRecord(raw) ? raw : {})) return;
  if (Object.keys(next).length) meta.set(CELL_STYLES, next);
  else if (raw !== undefined) meta.delete(CELL_STYLES);
}

/** The wrap overrides currently in the doc. */
export function readWrapStyles(meta: Y.Map<unknown>): WrapOverrides {
  const raw = meta.get(CELL_STYLES);
  return isRecord(raw) ? wrapOverridesOf(raw as Record<string, Record<string, unknown>>) : {};
}
