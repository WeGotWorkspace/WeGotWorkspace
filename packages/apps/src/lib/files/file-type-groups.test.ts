import { describe, expect, it } from "vitest";
import {
  FILE_TYPE_GROUPS,
  fileTypeGroup,
  filterByFileTypeGroups,
  type FileTypeGroup,
} from "@/lib/files/file-type-groups";
import type { FileKind } from "@/lib/files/drive-models";

const row = (title: string, kind: FileKind = "file") => ({ title, kind });

describe("fileTypeGroup", () => {
  it("never filters a folder, whatever its name", () => {
    expect(fileTypeGroup(row("Reports.pdf", "folder"))).toBeNull();
  });

  it("groups documents, spreadsheets and PDFs by extension, case-insensitively", () => {
    expect(fileTypeGroup(row("Plan.md", "doc"))).toBe("documents");
    expect(fileTypeGroup(row("Letter.DOCX"))).toBe("documents");
    expect(fileTypeGroup(row("Budget.ycsv"))).toBe("spreadsheets");
    expect(fileTypeGroup(row("Export.xlsx"))).toBe("spreadsheets");
    expect(fileTypeGroup(row("Invoice.pdf"))).toBe("pdfs");
  });

  it("uses the kind for images and puts everything else in other", () => {
    expect(fileTypeGroup(row("Photo.heic", "image"))).toBe("images");
    expect(fileTypeGroup(row("Clip.mp4", "video"))).toBe("other");
    expect(fileTypeGroup(row("Backup.zip", "archive"))).toBe("other");
    expect(fileTypeGroup(row("README"))).toBe("other");
  });
});

describe("filterByFileTypeGroups", () => {
  const rows = [
    row("Projects", "folder"),
    row("Plan.md", "doc"),
    row("Budget.csv"),
    row("Invoice.pdf"),
    row("Photo.png", "image"),
    row("Backup.zip", "archive"),
  ];
  const titles = (groups: FileTypeGroup[]) =>
    filterByFileTypeGroups(rows, new Set(groups)).map((file) => file.title);

  it("keeps only the chosen groups, and folders always", () => {
    expect(titles(["spreadsheets"])).toEqual(["Projects", "Budget.csv"]);
    expect(titles(["pdfs", "images"])).toEqual(["Projects", "Invoice.pdf", "Photo.png"]);
  });

  it("returns a copy of every row when all groups are on", () => {
    const all = filterByFileTypeGroups(rows, new Set(FILE_TYPE_GROUPS));
    expect(all).toEqual(rows);
    expect(all).not.toBe(rows);
  });
});
