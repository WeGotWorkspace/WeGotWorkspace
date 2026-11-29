/**
 * RFC 4180 CSV for YCSV bodies (spec §7, Appendix A.4) and plain `.csv` files (§2.4).
 *
 * - Blank lines are rows: they keep their number (§7.2). Only trailing empty rows go.
 * - CR and CRLF inside a quoted field become LF; CRLF between records is a record end.
 * - The separator is `,` unless the caller passes the one a `.csv` was read with.
 */

export type CsvDelimiter = "," | ";" | "\t";

/** How a plain `.csv` was written, so a save keeps it (§2.4 "keep the dialect"). */
export type CsvDialect = {
  delimiter: CsvDelimiter;
  eol: "\n" | "\r\n";
  bom: boolean;
};

export const DEFAULT_DIALECT: CsvDialect = { delimiter: ",", eol: "\n", bom: false };

// A row of spaces is content, not an empty row.
const isEmptyRow = (row: readonly string[]): boolean => row.every((cell) => cell === "");

export function parseCsv(text: string, delimiter: CsvDelimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const n = text.length;
  const endRecord = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = "";
  };
  while (i < n) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      if (c === "\r") {
        field += "\n";
        i += text[i + 1] === "\n" ? 2 : 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"' && field === "") {
      quoted = true;
      i += 1;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
      i += 1;
    } else if (c === "\n") {
      endRecord();
      i += 1;
    } else if (c === "\r") {
      endRecord();
      i += text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += c;
      i += 1;
    }
  }
  if (field !== "" || row.length > 0 || quoted) endRecord();
  // §7.2: the final newline is not a row, and trailing empty rows carry no meaning.
  while (rows.length > 0 && isEmptyRow(rows[rows.length - 1] as string[])) rows.pop();
  // An empty record of a blank line is one empty cell; keep it as an empty row.
  return rows.map((entry) => (entry.length === 1 && entry[0] === "" ? [] : entry));
}

/** Writers quote a cell holding a separator line, `---` plus optional spaces or tabs (§2), as readers split there. */
const SEPARATOR_LINE = /(^|\n)---[ \t]*(\r?\n|$)/;

function escapeField(value: string, delimiter: string): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r") ||
    SEPARATOR_LINE.test(value)
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function serializeCsv(
  rows: readonly (readonly string[])[],
  dialect: Pick<CsvDialect, "delimiter" | "eol"> = DEFAULT_DIALECT,
): string {
  const { delimiter, eol } = dialect;
  // Trailing empty rows are dropped (§7.2); an empty row in between is written as a blank line.
  let end = rows.length;
  while (end > 0 && isEmptyRow(rows[end - 1] as string[])) end -= 1;
  const lines: string[] = [];
  for (let r = 0; r < end; r += 1) {
    const row = rows[r] as string[];
    lines.push(
      isEmptyRow(row) ? "" : row.map((cell) => escapeField(cell, delimiter)).join(delimiter),
    );
  }
  return lines.length === 0 ? "" : `${lines.join(eol)}${eol}`;
}

/** The separator of a plain CSV: the most frequent of `,` `;` tab in its first record. */
export function detectDelimiter(text: string): CsvDelimiter {
  let quoted = false;
  const counts: Record<CsvDelimiter, number> = { ",": 0, ";": 0, "\t": 0 };
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && (c === "," || c === ";" || c === "\t")) counts[c] += 1;
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) return "\t";
  return ",";
}

export function detectDialect(text: string): CsvDialect {
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  return { delimiter: detectDelimiter(body), eol: /\r\n/.test(body) ? "\r\n" : "\n", bom };
}
