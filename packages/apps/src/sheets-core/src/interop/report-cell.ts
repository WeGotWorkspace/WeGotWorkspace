import { colIndex } from "./a1";

export type ReportSheet = {
  id: string;
  name: string;
  ref: string;
  header: boolean;
  rows: number;
  cols: number;
};

/**
 * Where a report address (`"<sheet name> <A1>"`, row counted in the source file) is in the
 * grid. A sheet name alone (a note about the sheet), or a cell outside the sheet, is null.
 */
export function resolveReportCell(
  address: string,
  sheets: readonly ReportSheet[],
): { sheetId: string; r: number; c: number } | null {
  if (sheets.some((s) => s.name === address)) return null;
  const m = /^(.*) ([A-Z]+)([0-9]+)$/.exec(address);
  if (!m) return null;
  const name = m[1] as string;
  const sheet = sheets.find((s) => s.name === name) ?? sheets.find((s) => s.ref === name);
  if (!sheet) return null;
  const c = colIndex(m[2] as string);
  const r = Number(m[3]) - 1 - (sheet.header ? 1 : 0);
  if (r < 0 || r >= sheet.rows || c < 0 || c >= sheet.cols) return null;
  return { sheetId: sheet.id, r, c };
}
