// What an imported sheet says about layout and cell look: wrapped columns, row heights, and
// the reader for one Excel cell. Kept out of import.ts, which holds the conversion itself.
import type ExcelJS from "exceljs";
import type { SourceCell, SourceSheet, SourceValue } from "./import";

/** Default row height (15 pt) in pixels: a row at this height has none worth keeping. */
const DEFAULT_ROW_PX = 20;

export function excelValue(cell: ExcelJS.Cell): SourceCell {
  const out: SourceCell = { value: null };
  const v = cell.value as unknown;
  if (cell.numFmt) out.numFmt = cell.numFmt;
  if (cell.font?.bold) out.bold = true;
  if (cell.alignment?.wrapText) out.wrap = true;
  if (cell.note) out.note = true;
  if (v === null || v === undefined) return out;
  if (typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ("formula" in o || "sharedFormula" in o) {
      out.formula = cell.formula || undefined;
      const result = o.result as unknown;
      out.value =
        result === undefined || result === null
          ? null
          : typeof result === "object" && !(result instanceof Date)
            ? { error: String((result as { error?: unknown }).error ?? "#VALUE!") }
            : (result as SourceValue);
      return out;
    }
    if ("richText" in o) {
      out.value = (o.richText as { text: string }[]).map((part) => part.text).join("");
      out.rich = true;
      return out;
    }
    if ("hyperlink" in o) {
      const text = o.text as unknown;
      out.value =
        typeof text === "string"
          ? text
          : text && typeof text === "object" && "richText" in (text as object)
            ? (text as { richText: { text: string }[] }).richText.map((p) => p.text).join("")
            : String(o.hyperlink);
      out.link = true;
      return out;
    }
    if ("error" in o) {
      out.value = { error: String(o.error) };
      return out;
    }
    out.value = String(cell.text ?? "");
    return out;
  }
  out.value = v as SourceValue;
  return out;
}

/** Row heights of an ExcelJS sheet in CSS pixels (Excel stores points), by position. */
export function excelHeights(ws: ExcelJS.Worksheet): (number | undefined)[] {
  const heights: (number | undefined)[] = [];
  ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    if (row.height) heights[rowNumber - 1] = Math.round((row.height * 96) / 72);
  });
  return heights;
}

/** Columns where every filled cell wraps: those get the column's `wrap` style. */
export function wrapColumnsOf(data: (SourceCell | undefined)[][], width: number): Set<number> {
  const out = new Set<number>();
  for (let c = 0; c < width; c += 1) {
    const filled = data.map((row) => row[c]).filter((cell): cell is SourceCell => Boolean(cell));
    if (filled.length > 0 && filled.every((cell) => cell.wrap)) out.add(c);
  }
  return out;
}

/** Spec §3.8 `row_heights`: A1 row n is data row n - offset; default-height rows are dropped. */
export function rowHeightsOf(
  source: SourceSheet,
  offset: number,
  rows: number,
): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  source.heights?.forEach((px, i) => {
    const dataRow = i + 1 - offset;
    if (px && dataRow >= 1 && dataRow <= rows && Math.abs(px - DEFAULT_ROW_PX) > 1)
      out[String(dataRow)] = px;
  });
  return Object.keys(out).length ? out : undefined;
}

export type { SourceValue };
