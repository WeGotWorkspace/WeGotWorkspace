import ExcelJS from "exceljs";
import type * as Y from "yjs";
import type { WorkbookEngine } from "../engine/engine";
import { isCellError, type Value } from "../../ycsv-formula/eval";
import { scan, type Span } from "../../ycsv-formula/tokenize";
import { bookToFileForm, docRefScope, sheetIds, SheetView, bookOf } from "../model";

/**
 * Spike 12 interop: XLSX export and import of column formulas (single sheet; the full
 * exporter is spike 11's `interop/xlsx/export.ts`).
 *
 * Export, two modes:
 * - `cells`: every computed cell gets its own A1 formula plus the engine's cached value
 *   (Appendix C: correct cached values or none). What every reader understands.
 * - `table`: the same cells, inside an Excel table whose column carries
 *   `<calculatedColumnFormula>` (Excel's own "calculated column"), so Excel keeps
 *   extending the formula to new rows. exceljs has no API for it; we patch the table XML.
 *
 * Import: A1 formulas → YCSV file form with row numbers; `detectColumnFormula` then finds
 * columns where every row has the same relative formula.
 */

function letters(n: number): string {
  let s = "";
  for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

function isCall(spans: Span[], i: number): boolean {
  const next = spans.slice(i + 1).find((s) => s.t !== "ws");
  return next?.t === "op" && next.v === "(";
}

/** File-form formula (`=aantal*prijs`, `=SUM(totaal1:totaal5)`) → A1 at Excel row `excelRow`. Header in row 1. */
export function fileFormToA1(formula: string, excelRow: number, colLetter: ReadonlyMap<string, string>, defNames: ReadonlySet<string>): string {
  const spans = scan(formula.slice(1));
  let out = "";
  spans.forEach((span, i) => {
    if (span.t !== "ident" || isCall(spans, i)) {
      out += span.raw;
      return;
    }
    const m = /^(\$?)(.*?)(\$?)(\d*)$/.exec(span.quoted ? `${span.v}${span.suffix ?? ""}` : span.v);
    const ref = m?.[2] ?? "";
    const letter = colLetter.get(ref) ?? (m?.[4] ? colLetter.get(`${ref}${m[3]}${m[4]}`) : undefined);
    if (!m || letter === undefined) {
      out += defNames.has(span.v) ? span.v.toUpperCase() : span.raw;
      return;
    }
    const row = m[4] ? Number(m[4]) + 1 : excelRow; // YCSV data row n = Excel row n+1
    out += `${m[1]}${letter}${m[3]}${row}`;
  });
  return out;
}

function cached(value: Value | undefined): ExcelJS.CellFormulaValue["result"] | undefined {
  if (value === undefined || value === "") return undefined;
  if (isCellError(value)) {
    const map: Record<string, string> = { "#REF": "#REF!", "#DIV/0": "#DIV/0!", "#VALUE": "#VALUE!", "#NAME": "#NAME?" };
    const error = map[value];
    return error ? ({ error } as ExcelJS.CellErrorValue) : undefined;
  }
  return value as number | string | boolean;
}

export type ExportStats = { formulaCells: number; columnFormulas: number; exceptions: number };

export async function exportXlsx(
  doc: Y.Doc,
  engine: WorkbookEngine,
  mode: "cells" | "table",
  options: { cache?: boolean } = {},
): Promise<{ buffer: ArrayBuffer; stats: ExportStats }> {
  const cache = options.cache ?? true;
  const sheetId = sheetIds(doc)[0] as string;
  const view = new SheetView(doc, sheetId);
  const scope = docRefScope(doc, sheetId);
  const toFile = (idForm: string) => (idForm.startsWith("=") ? bookToFileForm(idForm, scope) : idForm);
  const colLetter = new Map(view.columns.map((col, i) => [col.ref, letters(i)]));
  const defs = (bookOf(doc).get("defs") ?? {}) as Record<string, unknown>;
  const defNames = new Set(Object.keys(defs));

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  // Appendix C: no cached values → ask the reader to recalculate.
  if (!cache) wb.calcProperties.fullCalcOnLoad = true;
  if (defNames.size > 0) {
    const defSheet = wb.addWorksheet("_defs", { state: "hidden" });
    Object.entries(defs).forEach(([name, value], i) => {
      defSheet.getCell(i + 1, 1).value = name;
      defSheet.getCell(i + 1, 2).value = value as number | string;
      wb.definedNames.add(`_defs!$B$${i + 1}`, name.toUpperCase());
    });
  }
  const header = view.columns.map((col) => col.name ?? col.ref);
  const stats: ExportStats = { formulaCells: 0, columnFormulas: 0, exceptions: 0 };
  const rowsOut: ExcelJS.CellValue[][] = [];
  view.rowIds.forEach((rowId, r) => {
    const excelRow = r + 2;
    rowsOut.push(
      view.columns.map((col) => {
        const raw = view.rawById(rowId, col.colId);
        if (view.isOverride(rowId, col.colId)) stats.exceptions += 1;
        if (raw === "") return null;
        if (raw.startsWith("'")) return raw.slice(1) === "" ? null : raw.slice(1);
        if (!raw.startsWith("=")) return /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
        stats.formulaCells += 1;
        const formula = fileFormToA1(toFile(raw), excelRow, colLetter, defNames);
        const result = cache ? cached(engine.value(sheetId, col.ref, rowId)) : undefined;
        return result === undefined ? { formula } : { formula, result };
      }),
    );
  });
  const calculated = new Map<number, string>();
  view.columns.forEach((col, c) => {
    const f = view.columnFormula(col.colId);
    if (!f) return;
    stats.columnFormulas += 1;
    // Excel's own form: structured refs to "this row" of the table.
    const structured = toFile(f)
      .slice(1)
      .replace(/[\p{L}_][\p{L}\p{N}_]*/gu, (name) => (colLetter.has(name) ? `Tabel1[[#This Row],[${view.columns.find((x) => x.ref === name)?.name ?? name}]]` : defNames.has(name) ? name.toUpperCase() : name));
    calculated.set(c, structured);
  });

  if (mode === "table") {
    ws.addTable({
      name: "Tabel1",
      ref: "A1",
      headerRow: true,
      totalsRow: false,
      columns: header.map((name) => ({ name, filterButton: true })),
      rows: rowsOut,
    });
  } else {
    ws.addRow(header);
    for (const row of rowsOut) ws.addRow(row);
  }
  let buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  if (mode === "table" && calculated.size > 0) buffer = await patchCalculatedColumns(buffer, calculated);
  return { buffer, stats };
}

/** Add `<calculatedColumnFormula>` to the table's columns (exceljs cannot write it). */
async function patchCalculatedColumns(buffer: ArrayBuffer, calculated: Map<number, string>): Promise<ArrayBuffer> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const name = Object.keys(zip.files).find((f) => /^xl\/tables\/table\d+\.xml$/.test(f));
  if (!name) return buffer;
  let xml = await zip.file(name)!.async("string");
  let index = -1;
  xml = xml.replace(/<tableColumn\b([^>]*?)(\/>|>([\s\S]*?)<\/tableColumn>)/g, (whole: string, attrs: string, _end: string, inner: string | undefined) => {
    index += 1;
    const f = calculated.get(index);
    if (f === undefined) return whole;
    const esc = f.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `<tableColumn${attrs}><calculatedColumnFormula>${esc}</calculatedColumnFormula>${inner ?? ""}</tableColumn>`;
  });
  zip.file(name, xml);
  return zip.generateAsync({ type: "arraybuffer" });
}

/** A1 formula at an Excel row → YCSV file form with row numbers (`D2*C2` → `=aantal1*prijs1`). */
export function a1ToFileForm(formula: string, refByLetter: ReadonlyMap<string, string>): string {
  return `=${formula.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (whole, c$: string, col: string, r$: string, row: string) => {
    const ref = refByLetter.get(col);
    return ref ? `${c$}${ref}${r$}${Number(row) - 1}` : whole;
  })}`;
}

/**
 * Read the first sheet of an XLSX (header in row 1) into YCSV text with per-cell formulas,
 * and report which columns a table declared as calculated columns.
 */
export async function importXlsx(buffer: ArrayBuffer): Promise<{ text: string; tableCalculated: string[] }> {
  // exceljs 4.4 crashes on <calculatedColumnFormula> when it reads a table (it can't write it
  // either), so we read the table columns ourselves and strip the element before loading.
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const tableCalculated: string[] = [];
  for (const name of Object.keys(zip.files).filter((f) => /^xl\/tables\/table\d+\.xml$/.test(f))) {
    const xml = await zip.file(name)!.async("string");
    for (const m of xml.matchAll(/<tableColumn\b[^>]*\bname="([^"]*)"[^>]*>\s*<calculatedColumnFormula>/g)) tableCalculated.push(m[1] as string);
    zip.file(name, xml.replace(/<calculatedColumnFormula>[\s\S]*?<\/calculatedColumnFormula>/g, ""));
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(tableCalculated.length > 0 ? await zip.generateAsync({ type: "arraybuffer" }) : buffer);
  const ws = wb.worksheets.find((w) => w.state !== "hidden") as ExcelJS.Worksheet;
  const header = (ws.getRow(1).values as ExcelJS.CellValue[]).slice(1).map((v) => String(v ?? ""));
  const refByLetter = new Map(header.map((h, i) => [letters(i), h]));
  const lines = [header.join(",")];
  for (let r = 2; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    const cells = header.map((_, c) => {
      const v = row.getCell(c + 1).value as ExcelJS.CellValue;
      if (v === null || v === undefined) return "";
      if (typeof v === "object" && "formula" in v && v.formula) return a1ToFileForm(v.formula, refByLetter);
      if (typeof v === "object" && "sharedFormula" in v) return "";
      return String(v);
    });
    lines.push(cells.map((c) => (/[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(","));
  }
  return { text: `---\nycsv_version: 1\n---\n${lines.join("\n")}\n`, tableCalculated };
}
