// Limits and the zip-bomb prechecks every import passes before a parser reads the file.
import { Inflate } from "fflate";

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

/** All uncompressed zip entries together a precheck inflates at most (a zip bomb stops here). */
export const IMPORT_MAX_XML = 256 * 1024 * 1024;

/** Compressed bytes per inflate step: deflate grows at most ~1032×, so one step stays small. */
const INFLATE_STEP = 16 * 1024;

function inflateCounted(data: Uint8Array, budget: { left: number }, keep: boolean): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > budget.left) throw new ImportError("too-large");
    if (keep) chunks.push(chunk);
  });
  if (data.length === 0) inflater.push(data, true);
  for (let at = 0; at < data.length; at += INFLATE_STEP)
    inflater.push(data.subarray(at, at + INFLATE_STEP), at + INFLATE_STEP >= data.length);
  budget.left -= total;
  const out = new Uint8Array(keep ? total : 0);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Every entry of a zip, read as JSZip (exceljs) reads it: sizes and offsets from the central
 * directory, data after the local header. Each entry is inflated with a real byte count (a zip
 * can declare any size), all of them together at most IMPORT_MAX_XML. Returns the entries
 * `keep` selects, by name without a leading `/`.
 */
export function inflateZip(
  bytes: ArrayBuffer,
  keep: (name: string) => boolean,
  limit = IMPORT_MAX_XML, // a test passes a small one: inflating 256 MiB is slow
) {
  const data = new Uint8Array(bytes);
  const view = new DataView(bytes);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const kept: { name: string; data: Uint8Array }[] = [];
  const budget = { left: limit };
  const decoder = new TextDecoder();
  try {
    let end = data.length - 22;
    const stop = Math.max(0, end - 65_535);
    while (end >= stop && u32(end) !== 0x06054b50) end -= 1;
    if (end < stop) throw new ImportError("unreadable");
    const count = u16(end + 10);
    let at = u32(end + 16);
    // Zip64 markers: no spreadsheet under IMPORT_MAX_BYTES needs them.
    if (count === 0xffff || at === 0xffffffff) throw new ImportError("unreadable");
    for (let i = 0; i < count; i += 1) {
      if (u32(at) !== 0x02014b50) throw new ImportError("unreadable");
      const method = u16(at + 10);
      const compressed = u32(at + 20);
      const nameLength = u16(at + 28);
      const local = u32(at + 42);
      const raw = decoder.decode(data.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + u16(at + 30) + u16(at + 32);
      if (compressed === 0xffffffff || local === 0xffffffff) throw new ImportError("unreadable");
      if (u32(local) !== 0x04034b50) throw new ImportError("unreadable");
      const start = local + 30 + u16(local + 26) + u16(local + 28);
      if (start + compressed > data.length) throw new ImportError("unreadable");
      if (raw.endsWith("/")) continue;
      const name = raw.replace(/^\/+/, "");
      const body = data.subarray(start, start + compressed);
      const wanted = keep(name);
      if (method === 0) {
        if (body.length > budget.left) throw new ImportError("too-large");
        budget.left -= body.length;
        if (wanted) kept.push({ name, data: body });
      } else if (method === 8) {
        const out = inflateCounted(body, budget, wanted);
        if (wanted) kept.push({ name, data: out });
      } else throw new ImportError("unreadable");
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("unreadable");
  }
  return kept;
}

function columnNumber(letters: string): number {
  let n = 0;
  for (const char of letters.toUpperCase()) n = n * 26 + (char.charCodeAt(0) - 64);
  return n;
}

/** Cells in `A1`, `$A$1:$C$9` or a space-separated list of those; 0 for what is no range. */
export function areaCells(sqref: string): number {
  let cells = 0;
  for (const part of sqref.trim().split(/\s+/)) {
    const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(part);
    if (!m) continue;
    const [, c1, r1, c2 = c1, r2 = r1] = m as unknown as [string, string, string, string, string];
    cells += (Math.abs(columnNumber(c2) - columnNumber(c1)) + 1) * (Math.abs(+r2 - +r1) + 1);
  }
  return cells;
}

/** An attribute's value, any quotes, any order, any namespace prefix. */
function attribute(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*(["'])(.*?)\\1`, "s").exec(attrs);
  return m?.[2];
}

/**
 * Refuses an XLSX before exceljs reads it when exceljs would build more cells than Sheets
 * keeps: exceljs makes an entry for every merged position and every cell a data validation
 * covers, so one merge or rule over a whole sheet in a small file is billions of entries.
 * Every merge and rule in the workbook counts, together. Worksheets are found as exceljs
 * finds them (the path anywhere in the entry name).
 */
export function precheckXlsx(bytes: ArrayBuffer, limit = IMPORT_MAX_XML): void {
  const sheets = inflateZip(bytes, (name) => /xl\/worksheets\/sheet\d+[.]xml/.test(name), limit);
  const decoder = new TextDecoder();
  let covered = 0;
  for (const { data } of sheets) {
    const xml = decoder.decode(data);
    for (const m of xml.matchAll(/<(?:[\w.-]+:)?(mergeCell|dataValidation)\b([^>]*)>/g)) {
      const ref = attribute(m[2] as string, m[1] === "mergeCell" ? "ref" : "sqref");
      covered += ref ? areaCells(ref) : 0;
      if (covered > IMPORT_MAX_CELLS) throw new ImportError("too-large");
    }
  }
}

/**
 * Refuses an ODS before SheetJS reads it when its repeated cells add up past the cell limit:
 * SheetJS builds every repetition of a filled cell (rows-repeated × columns-repeated), so a
 * few bytes can ask for billions. Empty repetitions (trailing blank rows) are not built.
 */
export function precheckOds(bytes: ArrayBuffer): void {
  const content = inflateZip(bytes, (name) => name === "content.xml")[0];
  if (!content) return;
  const xml = new TextDecoder().decode(content.data);
  let rowRepeat = 1;
  let cells = 0;
  const tags = /<(\/?)(?:[\w.-]+:)?(table-row|table-cell|covered-table-cell)\b([^>]*?)(\/?)>/g;
  for (const match of xml.matchAll(tags)) {
    const [whole, closing, tag, attrs = "", selfClosing] = match;
    if (tag === "table-row") {
      if (closing || selfClosing) rowRepeat = 1;
      else rowRepeat = Number(attribute(attrs, "number-rows-repeated") ?? 1) || 1;
      continue;
    }
    if (
      closing ||
      (attribute(attrs, "value-type") === undefined &&
        isEmptyCell(xml, match.index + whole.length, selfClosing))
    )
      continue;
    cells += rowRepeat * (Number(attribute(attrs, "number-columns-repeated") ?? 1) || 1);
    if (cells > IMPORT_MAX_CELLS) throw new ImportError("too-large");
  }
}

/** A cell without a value type is empty when it closes at once (`<c/>` or `<c></c>`). */
function isEmptyCell(xml: string, after: number, selfClosing: string | undefined): boolean {
  if (selfClosing) return true;
  return /^\s*<\/(?:[\w.-]+:)?(?:covered-)?table-cell>/.test(xml.slice(after, after + 200));
}

/** The precheck before SheetJS: ODS by its cells, Numbers by its inflated size. */
export function precheckSheetJs(bytes: ArrayBuffer, format: "ods" | "numbers" | "xls"): void {
  if (format === "ods") precheckOds(bytes);
  // A .numbers file is a zip of compressed IWA tables: only the inflate budget applies.
  else if (format === "numbers") inflateZip(bytes, () => false);
  // XLS (BIFF) is not compressed: its size is bounded by IMPORT_MAX_BYTES; rows by sheetRows.
}

/** SheetJS reads at most this many rows per sheet; a sheet it cut short is too large. */
export const SHEETJS_MAX_ROWS = IMPORT_MAX_CELLS + 1;
