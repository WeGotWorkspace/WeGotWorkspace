import type { DriveFile } from "@/lib/files/drive-models";
import { extensionFromFileName } from "@/lib/files/file-name-utils";

/** The kinds of file the type filter tells apart. Folders are never filtered. */
export const FILE_TYPE_GROUPS = ["documents", "spreadsheets", "pdfs", "images", "other"] as const;
export type FileTypeGroup = (typeof FILE_TYPE_GROUPS)[number];

const DOCUMENT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "rtf",
  "doc",
  "docx",
  "odt",
  "pages",
  "gdoc",
]);
const SPREADSHEET_EXTENSIONS = new Set([
  "ycsv",
  "csv",
  "tsv",
  "xls",
  "xlsx",
  "ods",
  "numbers",
  "gsheet",
]);

/** The filter group of a row, or null for a folder (folders always show). */
export function fileTypeGroup(file: Pick<DriveFile, "kind" | "title">): FileTypeGroup | null {
  if (file.kind === "folder") return null;
  const ext = extensionFromFileName(file.title);
  if (DOCUMENT_EXTENSIONS.has(ext)) return "documents";
  if (SPREADSHEET_EXTENSIONS.has(ext)) return "spreadsheets";
  if (ext === "pdf") return "pdfs";
  if (file.kind === "image") return "images";
  return "other";
}

/** Rows whose group is on; folders always stay. */
export function filterByFileTypeGroups<T extends Pick<DriveFile, "kind" | "title">>(
  files: readonly T[],
  groups: ReadonlySet<FileTypeGroup>,
): T[] {
  if (groups.size === FILE_TYPE_GROUPS.length) return [...files];
  return files.filter((file) => {
    const group = fileTypeGroup(file);
    return group === null || groups.has(group);
  });
}
