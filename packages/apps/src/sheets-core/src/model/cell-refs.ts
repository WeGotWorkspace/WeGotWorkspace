import type { CellPosition, CellRange, Sheet, SheetColumn } from "./workbook-types";

/** `0` → `A`, `25` → `Z`, `26` → `AA` (the letter fallback, spec §4.2). */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Header text as a ref: NFC, trimmed, inner whitespace collapsed (spec §4.4). */
export function normalizeRef(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ");
}

const BARE_REF = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** The ref formulas use for a column: explicit ref, header text, or the letter. */
export function columnRef(sheet: Sheet, index: number): string {
  const column: SheetColumn | undefined = sheet.columns[index];
  const explicit = column?.ref ? normalizeRef(column.ref) : "";
  if (explicit) return explicit;
  const fromName = sheet.header && column ? normalizeRef(column.name) : "";
  return fromName || columnLetter(index);
}

/** A ref as written in a formula: bare when it is an identifier, `'quoted'` otherwise. */
export function formulaRef(ref: string): string {
  if (BARE_REF.test(ref) && !/\d$/.test(ref)) return ref;
  return `'${ref.replace(/'/g, "''")}'`;
}

/** The name box text for a cell: `prijs3`, `'Prijs incl. BTW'3`, `A1`. */
export function cellName(sheet: Sheet, position: CellPosition): string {
  return `${formulaRef(columnRef(sheet, position.col))}${position.row}`;
}

export function rangeName(sheet: Sheet, range: CellRange): string {
  const { start, end } = normalizeRange(range);
  if (start.row === end.row && start.col === end.col) return cellName(sheet, start);
  return `${cellName(sheet, start)}:${cellName(sheet, end)}`;
}

/** Index of the column a ref names, case-insensitively; -1 when none does. */
export function findColumnIndex(sheet: Sheet, ref: string): number {
  const wanted = normalizeRef(ref).toLocaleLowerCase();
  for (let index = 0; index < sheet.columns.length; index += 1) {
    if (columnRef(sheet, index).toLocaleLowerCase() === wanted) return index;
  }
  return -1;
}

/** Parse a name box entry (`prijs12`, `'Prijs incl. BTW'3`) into a position. */
export function parseCellName(sheet: Sheet, text: string): CellPosition | null {
  const trimmed = text.trim();
  const quoted = /^'((?:[^']|'')+)'(\d+)$/.exec(trimmed);
  const bare = quoted ? null : /^(.+?)(\d+)$/.exec(trimmed);
  const match = quoted ?? bare;
  if (!match) return null;
  const ref = quoted ? match[1]!.replace(/''/g, "'") : match[1]!;
  const col = findColumnIndex(sheet, ref);
  const row = Number(match[2]);
  if (col < 0 || !Number.isInteger(row) || row < 1 || row > sheet.rows.length) return null;
  return { row, col };
}

export function normalizeRange(range: CellRange): CellRange {
  return {
    start: {
      row: Math.min(range.start.row, range.end.row),
      col: Math.min(range.start.col, range.end.col),
    },
    end: {
      row: Math.max(range.start.row, range.end.row),
      col: Math.max(range.start.col, range.end.col),
    },
  };
}

export function rangeContains(range: CellRange, row: number, col: number): boolean {
  const { start, end } = normalizeRange(range);
  return row >= start.row && row <= end.row && col >= start.col && col <= end.col;
}
