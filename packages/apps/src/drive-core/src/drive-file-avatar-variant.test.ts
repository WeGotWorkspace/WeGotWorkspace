import { describe, expect, it } from "vitest";
import { driveFileAvatarVariant } from "@/drive-core/src/drive-file-avatar-variant";

describe("driveFileAvatarVariant", () => {
  it("gives Docs and Sheets files their app icon", () => {
    expect(driveFileAvatarVariant("Notes.md", "doc")).toEqual({ type: "app", app: "docs" });
    expect(driveFileAvatarVariant("Budget.ycsv", "file")).toEqual({ type: "app", app: "sheets" });
  });

  it("gives other files their extension on the extension's colour", () => {
    expect(driveFileAvatarVariant("Plan.docx", "doc")).toMatchObject({
      type: "extension",
      label: "DOCX",
      hue: 255,
      long: true,
    });
    expect(driveFileAvatarVariant("a.zip", "archive")).toMatchObject({ label: "ZIP", hue: 80 });
  });

  it("falls back to the kind icon when there is no extension", () => {
    expect(driveFileAvatarVariant("README", "file")).toEqual({ type: "kind", kind: "file" });
  });
});
