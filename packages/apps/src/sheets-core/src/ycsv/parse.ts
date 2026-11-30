import YAML from "yaml";
import { parseCsv, type CsvDelimiter } from "./csv";
import { detectHeader } from "./header";
import { splitYcsv } from "./split";
import type { ColumnDef, YcsvFile } from "./types";

/** The most cells (width × rows) one sheet may expand to; padding happens only under it. */
export const YCSV_MAX_CELLS = 2_000_000;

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

  // Every row is padded to `width`: refuse before building anything that size.
  if (width * Math.max(data.length, 1) > YCSV_MAX_CELLS)
    throw new Error("YCSV: the sheet is larger than the cell limit");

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
