// Limits and the zip-bomb precheck every import passes before a parser reads the file.
import { unzipSync } from "fflate";

export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
/** Same limit as the editor's size notice (sheets-workspace.tsx). */
export const IMPORT_MAX_CELLS = 250_000;
/** The `.ycsv` save cap (CollabDocFormats). */
export const IMPORT_MAX_TEXT = 8 * 1024 * 1024;

export class ImportError extends Error {
  constructor(
    readonly code: "too-big" | "too-large" | "too-slow" | "unsupported" | "unreadable" | "empty",
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** The uncompressed worksheet XML a precheck reads at most (a zip bomb stops here). */
export const IMPORT_MAX_XML = 256 * 1024 * 1024;

function columnNumber(letters: string): number {
  let n = 0;
  for (const char of letters) n = n * 26 + (char.charCodeAt(0) - 64);
  return n;
}

/** The cells of one A1 range (`A1`, `$A$1:$C$3`); undefined when it is not one. */
function rangeCells(range: string): number | undefined {
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(range.trim());
  if (!m) return undefined;
  if (m[3] === undefined) return 1;
  const cols =
    Math.abs(columnNumber((m[3] as string).toUpperCase()) - columnNumber(m[1]!.toUpperCase())) + 1;
  const rows = Math.abs(Number(m[4]) - Number(m[2])) + 1;
  return cols * rows;
}

/**
 * Refuses a zip (XLSX, ODS, Numbers) that inflates past the budget, from the sizes its headers
 * claim, before any parser reads it. `keep` picks the entries handed back.
 */
function unzipBudgeted(
  bytes: ArrayBuffer,
  keep: (name: string) => boolean,
): Record<string, Uint8Array> {
  let unpacked = 0;
  try {
    return unzipSync(new Uint8Array(bytes), {
      filter: (file) => {
        unpacked += file.originalSize;
        if (unpacked > IMPORT_MAX_XML) throw new ImportError("too-large");
        return keep(file.name);
      },
    });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("unreadable");
  }
}

/** ODS and Numbers are zips too: their inflate budget is checked before SheetJS reads them. */
export function precheckZipBudget(bytes: ArrayBuffer): void {
  const view = new Uint8Array(bytes);
  // PK\x03\x04: only a zip is checked (an XLS is not one).
  if (view[0] === 0x50 && view[1] === 0x4b) unzipBudgeted(bytes, () => false);
}

/**
 * Refuses an XLSX before exceljs reads it when exceljs would build more cells than Sheets
 * keeps: exceljs makes a cell for every merged position and every data validation position,
 * so one range over a whole sheet in a small file is billions of cells. Every merge and every
 * validation range in the workbook counts, together. Every entry counts toward the inflate
 * budget, not only the worksheets.
 */
export function precheckXlsx(bytes: ArrayBuffer): void {
  const files = unzipBudgeted(bytes, (name) => /^\/?xl\/worksheets\/[^/]+\.xml$/i.test(name));
  const decoder = new TextDecoder();
  let covered = 0;
  const count = (range: string) => {
    const cells = rangeCells(range);
    if (cells === undefined) throw new ImportError("unreadable");
    covered += cells;
    if (covered > IMPORT_MAX_CELLS) throw new ImportError("too-large");
  };
  for (const data of Object.values(files)) {
    const xml = decoder.decode(data);
    for (const tag of xml.matchAll(/<(?:[\w-]+:)?mergeCell\b[^>]*>/gi)) {
      const ref = /\bref\s*=\s*(["'])(.*?)\1/is.exec(tag[0]);
      if (!ref) throw new ImportError("unreadable");
      count(ref[2] as string);
    }
    for (const tag of xml.matchAll(/<(?:[\w-]+:)?dataValidation\b[^>]*>/gi)) {
      const sqref = /\bsqref\s*=\s*(["'])(.*?)\1/is.exec(tag[0]);
      if (!sqref) continue;
      for (const range of (sqref[2] as string).split(/\s+/)) if (range) count(range);
    }
  }
}
