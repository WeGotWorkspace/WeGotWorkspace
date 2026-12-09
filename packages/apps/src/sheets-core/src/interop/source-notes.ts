import type ExcelJS from "exceljs";

/** An ExcelJS note is a string or a list of rich text parts. */
export function excelNoteText(note: ExcelJS.Cell["note"]): string {
  if (!note) return "";
  if (typeof note === "string") return note.trim();
  return (note.texts ?? [])
    .map((part) => part.text)
    .join("")
    .trim();
}

/** A SheetJS cell's comments (`c`): one note, parts joined by a line break. */
export function sheetjsNoteText(parts: { t?: string }[] | undefined): string {
  return (parts ?? [])
    .map((part) => part.t ?? "")
    .join("\n")
    .trim();
}

export function quoteAddr(ref: string, quoted: ReadonlySet<string>): string {
  return quoted.has(ref) ? `'${ref.replaceAll("'", "''")}'` : ref;
}

/**
 * The notes of a sheet's data cells as a YCSV `notes` mapping (address → text). A note on a
 * header cell has no data cell to hang a comment on: `onHeader` hears its column.
 */
export function collectNotes(
  data: ({ note?: string } | undefined)[][],
  sheet: { refs: string[]; quoted: ReadonlySet<string>; header: boolean },
  header: ({ note?: string } | undefined)[] | undefined,
  onHeader: (column: number) => void,
): Record<string, string> {
  const notes: Record<string, string> = {};
  data.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell?.note)
        notes[`${quoteAddr(sheet.refs[c] as string, sheet.quoted)}${r + 1}`] = cell.note;
    }),
  );
  if (sheet.header) header?.forEach((cell, c) => cell?.note && onHeader(c));
  return notes;
}
