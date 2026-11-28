import {
  DOCS_HOME_EXTENSIONS,
  DOCS_HOME_LIST_CATEGORIES,
  DOCS_HOME_LIST_EXTENSIONS,
} from "@/lib/files/docs-home-listing";
import { extensionFromFileName } from "@/lib/files/file-name-utils";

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
