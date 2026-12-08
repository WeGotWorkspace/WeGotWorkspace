import type { ImportError } from "./import";

/** UI copy for importing spreadsheet files into Sheets (#2443). */
export const sheetsImportLabels = {
  menuItem: "Import xlsx, ODS or Numbers file",
  /** #2491: what detection decided per sheet; Sheet settings switch it. */
  header: (on: boolean) =>
    `First row used as ${on ? "column names" : "data"} (change it in Sheet settings)`,
  offline: "Importing needs a connection.",
  dialogTitle: "Import spreadsheet",
  dialogDescription: (name: string) =>
    `“${name}” becomes a new spreadsheet. Choose its name and folder.`,
  dialogConfirm: "Import",
  importing: (name: string) => `Importing “${name}”…`,
  failed: (name: string) => `Could not import “${name}”. Nothing was created.`,
  reason: (code: ImportError["code"]) =>
    ({
      "too-big": "The file is larger than 20 MB.",
      "too-large": "It has more than 250,000 cells, more than Sheets can keep in one spreadsheet.",
      "too-slow": "Reading it took too long. It may be very large or damaged.",
      unsupported: "Sheets imports .xlsx, .xlsm, .xls, .ods and .numbers files.",
      unreadable: "The file could not be read. It may be damaged or password protected.",
      empty: "The file has no sheets.",
    })[code],
  reportTitle: "Import report",
  reportSummary: (sheets: number, cells: number, formulas: number) =>
    `${sheets} ${sheets === 1 ? "sheet" : "sheets"}, ${cells.toLocaleString()} cells, ${formulas.toLocaleString()} formulas.`,
  reportClean: "Everything came across.",
  lostTitle: "Not kept",
  changedTitle: "Changed",
  notesTitle: "Good to know",
  notesBecameComments: (count: number) =>
    count === 1
      ? "1 note will show as a comment on its cell"
      : `${count} notes will show as comments on their cells`,
  mismatchTitle: "Formulas with a different result",
  mismatchIntro:
    "These formulas give a different result in Sheets than the value the file was saved with. Check them before you rely on them.",
  mismatchCell: "Cell",
  mismatchFormula: "Formula",
  mismatchExpected: "In the file",
  mismatchGot: "In Sheets",
  more: (count: number) => `and ${count} more`,
  close: "Done",
};
