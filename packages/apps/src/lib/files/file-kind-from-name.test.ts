import { describe, expect, it } from "vitest";
import { fileKindFromName } from "@/lib/files/file-kind-from-name";

describe("fileKindFromName", () => {
  it("maps common extensions and falls back to file", () => {
    expect(fileKindFromName("Brief.pdf")).toBe("file");
    expect(fileKindFromName("Sprint notes.md")).toBe("doc");
    expect(fileKindFromName("cover.png")).toBe("image");
    expect(fileKindFromName("clip.mp4")).toBe("video");
    expect(fileKindFromName("notes")).toBe("file");
    expect(fileKindFromName(undefined)).toBe("file");
  });
});
