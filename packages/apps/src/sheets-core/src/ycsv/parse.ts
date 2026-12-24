import YAML from "yaml";
import { parseCsv, type CsvDelimiter } from "./csv";
import { detectHeader } from "./header";
import { splitYcsv } from "./split";
import type { ColumnDef, YcsvFile } from "./types";
import { IMPORT_MAX_TEXT } from "../interop/import-guard";

/**
 * The most cells (rows × width, after padding) one open builds. Every cell costs at least one
 * byte (its delimiter), so a file at the save cap (IMPORT_MAX_TEXT) holds at most this many
 * and no file Sheets could save is refused; a crafted ragged file (one very wide row, many
 * short ones) that would pad to billions of cells is.
 */
export const YCSV_MAX_CELLS = IMPORT_MAX_TEXT;

/** A file that would build more than YCSV_MAX_CELLS cells. Never read as a fallback. */
export class YcsvTooLargeError extends Error {
  constructor(cells: number) {
    super(`YCSV: too large to open (${cells} cells; the limit is ${YCSV_MAX_CELLS})`);
    this.name = "YcsvTooLargeError";
  }
}

/** Cells left for the book being parsed; null outside withCellBudget (one sheet's own cap). */
let budget: { left: number } | null = null;

/** Runs `parse` with one cell budget shared by all its sheets, so many sheets add up. */
export function withCellBudget<T>(parse: () => T): T {
  const outer = budget;
  budget = { left: YCSV_MAX_CELLS };
  try {
    return parse();
  } finally {
    budget = outer;
  }
}

function spendCells(cells: number): void {
  const left = budget?.left ?? YCSV_MAX_CELLS;
  if (cells > left) throw new YcsvTooLargeError(cells);
  if (budget) budget.left -= cells;
}

export function headerLooksNumeric(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim());
}

function usableHeader(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  return value;
}

/**
 * One sheet: its frontmatter fields (`columns`, `header`, …) and its CSV body
 * (spec Appendix A.4–A.5). `header` wins when present; otherwise it is detected (§4.1).
 */
export function parseSheet(
  frontmatter: Record<string, unknown>,
  body: string,
  delimiter: CsvDelimiter = ",",
): YcsvFile {
  const table = parseCsv(body, delimiter);
  const given = Array.isArray(frontmatter.columns)
    ? (frontmatter.columns as ColumnDef[]).map((column) => ({ ...column }))
    : undefined;
  const hasHeader =
    typeof frontmatter.header === "boolean" ? frontmatter.header : detectHeader(table, given);
  const header = hasHeader ? (table[0] ?? []) : [];
  const data = hasHeader ? table.slice(1) : table;
  // No spread: a 100k-row body would overflow the argument list.
  const width = data.reduce(
    (max, row) => Math.max(max, row.length),
    Math.max(given?.length ?? 0, header.length),
  );
  // Before any padding: a ragged file pads every row to the widest one.
  spendCells(width * (data.length + (hasHeader ? 1 : 0)));

  const columns: ColumnDef[] = [];
  const seen = new Set<string>();
  for (let c = 0; c < width; c += 1) {
    const column: ColumnDef = given?.[c] ? { ...given[c] } : {};
    // An empty `ref` (older saves wrote one for an unnamed column) is read as no ref.
    if (typeof column.ref === "string" && column.ref.trim() === "") delete column.ref;
    if (typeof column.ref === "string") {
      if (seen.has(column.ref.toLowerCase()))
        throw new Error(`YCSV: duplicate column ref "${column.ref}"`);
    } else {
      // §4.4 refs from the header text; a second column with the same header gets none (H5).
      const ref = usableHeader(header[c]);
      if (ref !== undefined && !seen.has(ref.toLowerCase())) column.ref = ref;
    }
    if (typeof column.ref === "string") seen.add(column.ref.toLowerCase());
    columns.push(column);
  }

  const rows = data.map((row) => {
    const next = row.slice(0, width);
    while (next.length < width) next.push("");
    return next;
  });
  const paddedHeader = hasHeader ? columns.map((_, c) => header[c] ?? "") : [];
  const front = { ...frontmatter };
  if (given) front.columns = columns;
  return { frontmatter: front, columns, header: paddedHeader, rows, hasHeader };
}

/** A single-sheet YCSV text (with or without frontmatter). */
export function parse(text: string): YcsvFile {
  const blocks = splitYcsv(text);
  if (!blocks.hasFrontmatter) return parseSheet({}, blocks.bodies[0] ?? "");
  const front = (YAML.parse(blocks.yaml) as Record<string, unknown> | null) ?? {};
  if (blocks.bodies.length > 1) throw new Error("YCSV: more than one body; use parseBook");
  return parseSheet(front, blocks.bodies[0] ?? "");
}
