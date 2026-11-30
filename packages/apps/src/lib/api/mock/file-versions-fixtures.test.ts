import { describe, expect, it } from "vitest";
import type { FileVersionLabel } from "@/lib/versions/types";
import {
  mockCorruptFileVersionId,
  mockFileVersionContents,
  mockFileVersions,
} from "@/lib/api/mock/file-versions-fixtures";

describe("mock file versions", () => {
  it("lists newest effectiveTime first, with the open head first and only there", () => {
    const times = mockFileVersions.map((v) => Date.parse(v.effectiveTime));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(mockFileVersions.map((v) => v.sealedAt === null)).toEqual(
      mockFileVersions.map((_, i) => i === 0),
    );
  });

  it("points parents and restoredFrom at versions in the list", () => {
    const ids = new Set(mockFileVersions.map((v) => v.versionId));
    for (const v of mockFileVersions) {
      for (const parent of v.parentVersionIds) expect(ids).toContain(parent);
      if (v.restoredFrom !== null) expect(ids).toContain(v.restoredFrom);
      expect(v.restoredFrom !== null).toBe(v.label === "restored_from");
    }
  });

  it("has content of the stated size for every version but the corrupt one", () => {
    for (const v of mockFileVersions) {
      const content = mockFileVersionContents[v.versionId];
      if (v.versionId === mockCorruptFileVersionId) {
        expect(content).toBeUndefined();
        continue;
      }
      expect(new TextEncoder().encode(content).length, v.versionId).toBe(v.sizeBytes);
    }
  });

  it("covers every label, a name, a gap and an offline client time for the story states", () => {
    const labels: FileVersionLabel[] = [
      "genesis",
      "before_overwrite",
      "before_restore",
      "restored_from",
      "offline",
      "after_gap",
    ];
    for (const label of labels) {
      expect(
        mockFileVersions.some((v) => v.label === label),
        label,
      ).toBe(true);
    }
    expect(mockFileVersions.some((v) => v.name !== null)).toBe(true);
    expect(mockFileVersions.some((v) => v.gapAfter)).toBe(true);
    expect(mockFileVersions.some((v) => v.clientTime !== null)).toBe(true);
  });
});
