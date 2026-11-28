import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { SHEETS_HOME_KIND } from "@/lib/files/file-home-kind";

/**
 * A new spreadsheet: one sheet, header row A–F, no data rows yet (the grid's empty last
 * row takes the first value). With frontmatter, so it is YCSV and formulas are allowed.
 */
export const NEW_SPREADSHEET_TEXT = "---\nycsv_version: 1\nheader: true\n---\nA,B,C,D,E,F\n";

export function isSheetsFilePath(apiPath: string): boolean {
  const name = apiPath.slice(apiPath.lastIndexOf("/") + 1);
  return SHEETS_HOME_KIND.openExtensions.includes(extensionFromFileName(name));
}
