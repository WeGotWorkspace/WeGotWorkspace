import {
  DOCS_HOME_EXTENSIONS,
  DOCS_HOME_LIST_CATEGORIES,
  DOCS_HOME_LIST_EXTENSIONS,
} from "@/lib/files/docs-home-listing";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import type { FileAppRoute } from "@/lib/files/docs-route-search";

/**
 * What a file-app home (Docs home, Sheets home) lists and creates. The home itself is
 * one component (`DocsHomeWorkspace` on Drive's file tree); an app only declares this.
 */
export type FileHomeKind = {
  id: "docs" | "sheets";
  /** The app name at the top of the home sidebar. */
  appName: string;
  /** Every view of the home lists files with these extensions (no folders). */
  listExtensions: readonly string[];
  /** The ones the app opens in its editor; the rest are listed for another action. */
  openExtensions: readonly string[];
  /** Search index categories a content search asks for. */
  searchCategories: readonly string[];
  /** "New …" creates `Untitled.<ext>`. */
  newFileExtension: string;
  /** Word import and Save as Markdown (Docs only). */
  wordImport: boolean;
  /** Where the list/grid choice is remembered. */
  viewModeStorageKey: string;
};

export const DOCS_HOME_KIND: FileHomeKind = {
  id: "docs",
  appName: "Docs",
  listExtensions: DOCS_HOME_LIST_EXTENSIONS,
  openExtensions: DOCS_HOME_EXTENSIONS,
  searchCategories: DOCS_HOME_LIST_CATEGORIES,
  newFileExtension: "md",
  wordImport: true,
  viewModeStorageKey: "wgw.ui.docs.viewMode",
};

/** Sheets home: YCSV and plain CSV (spec §2.1, §2.4). No spreadsheet import in v1. */
export const SHEETS_HOME_KIND: FileHomeKind = {
  id: "sheets",
  appName: "Sheets",
  listExtensions: ["ycsv", "csv"],
  openExtensions: ["ycsv", "csv"],
  searchCategories: ["spreadsheet", "file", "document"],
  newFileExtension: "ycsv",
  wordImport: false,
  viewModeStorageKey: "wgw.ui.sheets.viewMode",
};

export function fileHomeListsName(kind: FileHomeKind, fileName: string): boolean {
  return kind.listExtensions.includes(extensionFromFileName(fileName));
}

/**
 * A new spreadsheet: one sheet, header row A–F, no data rows yet (the file cannot keep an
 * empty last row, §7.2; typing in the empty grid adds the first one). With frontmatter, so
 * it is YCSV and formulas are allowed.
 */
export const NEW_SPREADSHEET_TEXT = "---\nycsv_version: 1\nheader: true\n---\nA,B,C,D,E,F\n";

function fileNameOfPath(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** A `.ycsv` or `.csv`: Sheets opens it (Drive, links, the Sheets home). */
export function isSheetsFilePath(path: string | null | undefined): boolean {
  if (typeof path !== "string" || path.trim() === "") return false;
  return SHEETS_HOME_KIND.openExtensions.includes(extensionFromFileName(fileNameOfPath(path)));
}

/** The file app that opens `path`: Sheets for spreadsheets, Docs for every other text file. */
export function fileAppRouteForPath(path: string): FileAppRoute {
  return isSheetsFilePath(path) ? "/sheets" : "/docs";
}

/**
 * The suite app whose icon a file shows in Drive, the file homes and pickers: Docs for
 * Markdown and plain text, Sheets for spreadsheets. Null: the extension label.
 */
export function fileAppIconFor(fileName: string): "docs" | "sheets" | null {
  const extension = extensionFromFileName(fileName);
  if (SHEETS_HOME_KIND.openExtensions.includes(extension)) return "sheets";
  if ((DOCS_HOME_EXTENSIONS as readonly string[]).includes(extension)) return "docs";
  return null;
}
