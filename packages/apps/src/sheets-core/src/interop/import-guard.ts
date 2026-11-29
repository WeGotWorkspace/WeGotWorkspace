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

/**
 * Refuses an XLSX before exceljs reads it when exceljs would build more cells than Sheets
 * keeps: exceljs makes a cell for every merged position, so one merge over a whole sheet in
 * a small file is billions of cells. Every merge in the workbook counts, together.
 */
export function precheckXlsx(bytes: ArrayBuffer): void {
  let unpacked = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(bytes), {
      filter: (file) => {
        if (!/^xl\/worksheets\/[^/]+\.xml$/.test(file.name)) return false;
        unpacked += file.originalSize;
        if (unpacked > IMPORT_MAX_XML) throw new ImportError("too-large");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("unreadable");
  }
  const decoder = new TextDecoder();
  let merged = 0;
  for (const data of Object.values(files)) {
    const xml = decoder.decode(data);
    for (const m of xml.matchAll(
      /<mergeCell\b[^>]*\bref="\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)"/g,
    )) {
      const cols = Math.abs(columnNumber(m[3] as string) - columnNumber(m[1] as string)) + 1;
      const rows = Math.abs(Number(m[4]) - Number(m[2])) + 1;
      merged += cols * rows;
      if (merged > IMPORT_MAX_CELLS) throw new ImportError("too-large");
    }
  }
}
