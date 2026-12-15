import { diffKeys } from "@/lib/versions/restore-myers";
import { parseBook } from "@/sheets-core/src/model/file";

/** What changed in one sheet, on the newer side's rows (0-based data rows and columns). */
export type SheetVersionDiff = {
  /** Cells of the newer side whose text differs (`"r:c"`), with the older text. */
  changed: Map<string, string>;
  /** Newer rows that the older side does not have. */
  added: Set<number>;
  /** Older rows that are gone (counted only: the grid shows the newer side). */
  removed: number;
};

export type SpreadsheetVersionDiff = {
  /** Per sheet ref (the newer side's sheets; a new sheet is all added rows). */
  sheets: Map<string, SheetVersionDiff>;
  cells: number;
  rowsAdded: number;
  rowsRemoved: number;
};

type Sheet = { columns: string[]; rows: string[][] };

function sheetsOf(text: string, plainCsv: boolean): Map<string, Sheet> {
  const out = new Map<string, Sheet>();
  for (const sheet of parseBook(text, { plainCsv }).sheets) {
    const columns = sheet.file.columns.map((column, c) => column.ref ?? String(c));
    out.set(sheet.ref, { columns, rows: sheet.file.rows });
  }
  return out;
}

/** Cells compared by column ref, so an inserted column does not mark every cell after it. */
function changedCells(newer: Sheet, older: Sheet, nr: number, or: number): Map<number, string> {
  const out = new Map<number, string>();
  const olderRow = older.rows[or] ?? [];
  const olderAt = new Map(older.columns.map((ref, c) => [ref, olderRow[c] ?? ""] as const));
  newer.columns.forEach((ref, c) => {
    const before = olderAt.get(ref) ?? "";
    if ((newer.rows[nr]?.[c] ?? "") !== before) out.set(c, before);
  });
  return out;
}

function diffSheet(newer: Sheet, older: Sheet | undefined): SheetVersionDiff {
  const diff: SheetVersionDiff = { changed: new Map(), added: new Set(), removed: 0 };
  if (!older) {
    newer.rows.forEach((_, r) => diff.added.add(r));
    return diff;
  }
  const key = (row: string[]) => JSON.stringify(row);
  const runs = diffKeys(older.rows.map(key), newer.rows.map(key));
  // A delete next to an insert (either order) is an edit: pair them row by row as changed cells.
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (run.op === "equal") continue;
    const next = runs[i + 1];
    if (next && next.op !== "equal" && next.op !== run.op) {
      const del = run.op === "delete" ? run : next;
      const ins = run.op === "insert" ? run : next;
      const paired = Math.min(del.len, ins.len);
      for (let k = 0; k < paired; k += 1)
        for (const [c, before] of changedCells(newer, older, ins.b + k, del.a + k))
          diff.changed.set(`${ins.b + k}:${c}`, before);
      for (let k = paired; k < ins.len; k += 1) diff.added.add(ins.b + k);
      diff.removed += del.len - paired;
      i += 1;
    } else if (run.op === "insert") {
      for (let k = 0; k < run.len; k += 1) diff.added.add(run.b + k);
    } else {
      diff.removed += run.len;
    }
  }
  return diff;
}

/** Cell diff of two spreadsheet texts (YCSV, or plain CSV for a `.csv`). */
export function diffSpreadsheetVersions(
  newerText: string,
  olderText: string,
  plainCsv = false,
): SpreadsheetVersionDiff {
  const newer = sheetsOf(newerText, plainCsv);
  const older = sheetsOf(olderText, plainCsv);
  const sheets = new Map<string, SheetVersionDiff>();
  let cells = 0;
  let rowsAdded = 0;
  let rowsRemoved = 0;
  for (const [ref, sheet] of newer) {
    const diff = diffSheet(sheet, older.get(ref));
    sheets.set(ref, diff);
    cells += diff.changed.size;
    rowsAdded += diff.added.size;
    rowsRemoved += diff.removed;
  }
  for (const [ref, sheet] of older) if (!newer.has(ref)) rowsRemoved += sheet.rows.length;
  return { sheets, cells, rowsAdded, rowsRemoved };
}

/** A sheet with something marked (the sheet list's marker). */
export function sheetChanged(diff: SheetVersionDiff | undefined): boolean {
  return Boolean(diff && (diff.changed.size > 0 || diff.added.size > 0 || diff.removed > 0));
}

/**
 * The marks as CSS on the grid's cell ids, as the comment markers do, so the grid itself
 * needs no diff prop: changed cells and rows only the shown side has, green when that is
 * the newer side and red when it is the older one.
 */
export function sheetVersionDiffCss(
  diff: SheetVersionDiff | undefined,
  scope: string,
  /** The grid shows the older side (Compare with Now): its marks are red, not green. */
  shownIsOlder = false,
): string {
  if (!diff) return "";
  const cells = [...diff.changed.keys()].map((key) => {
    const [r, c] = key.split(":");
    return `${scope} [id$="-cell-${r}-${c}"]`;
  });
  const rows = [...diff.added].map((r) => `${scope} [id*="-cell-${r}-"]`);
  const selectors = [...cells, ...rows];
  return selectors.length > 0
    ? `${selectors.join(",\n")} { background-color: var(${shownIsOlder ? "--track-del-bg" : "--track-ins-bg"}); }`
    : "";
}
