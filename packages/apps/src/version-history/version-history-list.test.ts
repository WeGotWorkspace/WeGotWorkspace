import { describe, expect, it } from "vitest";
import { mockFileVersions } from "@/lib/api/mock/file-versions-fixtures";
import type { FileVersion } from "@/lib/versions/types";
import {
  buildVersionHistoryList,
  previousVersionId,
  UNKNOWN_AUTHOR,
  versionAuthors,
  versionDaypart,
} from "./version-history-list";

function version(id: string, iso: string, extra: Partial<FileVersion> = {}): FileVersion {
  return {
    versionId: id,
    parentVersionIds: [],
    effectiveTime: iso,
    sealedAt: iso,
    clientTime: null,
    savedBy: ["Ann"],
    editedBy: [],
    name: null,
    label: null,
    restoredFrom: null,
    sizeBytes: 10,
    gapAfter: false,
    ...extra,
  };
}

const all = () => true;

describe("buildVersionHistoryList", () => {
  // Local times (no zone): groups follow the reader's own day and part of the day.
  it("lists the open head as Current and groups versions per day and part of the day", () => {
    const list = buildVersionHistoryList({
      versions: [
        version("head", "2026-12-14T14:52:00", { sealedAt: null }),
        version("a", "2026-12-14T14:31:00", { savedBy: ["Wouter"] }),
        version("b", "2026-12-14T12:20:00", { editedBy: ["Anna"] }),
        version("c", "2026-12-14T11:10:00"),
        version("d", "2026-12-13T13:00:00"),
      ],
      filter: "all",
      isAvailable: all,
    });
    expect(list.current?.version.versionId).toBe("head");
    const groups = list.entries.filter((e) => e.kind === "group");
    expect(groups.map((g) => g.rows.map((r) => r.version.versionId))).toEqual([
      ["a", "b"],
      ["c"],
      ["d"],
    ]);
    expect(groups.map((g) => g.daypart)).toEqual(["earlyAfternoon", "morning", "earlyAfternoon"]);
    expect(groups[0]?.people).toEqual(["Wouter", "Anna"]);
    expect(list.rows.map((r) => r.version.versionId)).toEqual(["head", "a", "b", "c", "d"]);
  });

  it("names the part of the day by local hour", () => {
    const at = (hhmm: string) => versionDaypart(Date.parse(`2026-12-14T${hhmm}:00`));
    expect(
      ["00:00", "05:59", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "23:59"].map(at),
    ).toEqual([
      "lateNight",
      "lateNight",
      "earlyMorning",
      "morning",
      "earlyAfternoon",
      "lateAfternoon",
      "evening",
      "lateEvening",
      "lateEvening",
    ]);
  });

  it("puts a gap note between the version with gapAfter and the one above it", () => {
    const list = buildVersionHistoryList({
      versions: [
        version("new", "2026-12-10T10:00:00Z"),
        version("old", "2026-12-08T10:00:00Z", { gapAfter: true }),
      ],
      filter: "all",
      isAvailable: all,
    });
    expect(list.entries.map((e) => e.kind)).toEqual(["group", "gap", "group"]);
    const gap = list.entries[1];
    expect(gap?.kind === "gap" && [gap.from, gap.to]).toEqual([
      Date.parse("2026-12-08T10:00:00Z"),
      Date.parse("2026-12-10T10:00:00Z"),
    ]);
  });

  it("keeps only named versions, in time order, with the named filter", () => {
    const list = buildVersionHistoryList({
      versions: mockFileVersions,
      filter: "named",
      isAvailable: all,
    });
    const rows = list.rows.filter((r) => r !== list.current);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.version.name !== null)).toBe(true);
    expect(list.entries.some((e) => e.kind === "gap")).toBe(false);
  });

  it("labels a restore with the time of the version it came from", () => {
    const list = buildVersionHistoryList({
      versions: [
        version("r", "2026-12-14T09:10:00Z", { label: "restored_from", restoredFrom: "src" }),
        version("src", "2026-12-03T11:12:00Z"),
      ],
      filter: "all",
      isAvailable: all,
    });
    expect(list.rows[0]?.label).toEqual({
      kind: "restored_from",
      time: Date.parse("2026-12-03T11:12:00Z"),
      name: null,
    });
  });

  it("marks versions whose content cannot be read now", () => {
    const list = buildVersionHistoryList({
      versions: [version("a", "2026-12-14T10:00:00Z"), version("b", "2026-12-01T10:00:00Z")],
      filter: "all",
      isAvailable: (id) => id === "a",
    });
    expect(list.rows.map((r) => r.available)).toEqual([true, false]);
  });
});

describe("versionAuthors", () => {
  it("prefers the editors, then who saved, then Unknown", () => {
    expect(versionAuthors(version("a", "2026-12-14T10:00:00Z", { editedBy: ["Ben"] }))).toEqual([
      "Ben",
    ]);
    expect(versionAuthors(version("a", "2026-12-14T10:00:00Z", { savedBy: [] }))).toEqual([
      UNKNOWN_AUTHOR,
    ]);
  });
});

describe("previousVersionId", () => {
  it("returns the older neighbour, and null for the oldest version", () => {
    const versions = [version("a", "2026-12-14T10:00:00Z"), version("b", "2026-12-01T10:00:00Z")];
    expect(previousVersionId(versions, "a")).toBe("b");
    expect(previousVersionId(versions, "b")).toBeNull();
  });
});

describe("buildVersionHistoryList without an open head", () => {
  it("shows the newest version as Current and keeps it in the list", () => {
    const list = buildVersionHistoryList({
      versions: [
        version("named", "2026-12-14T14:52:00Z", { name: "Beta scope" }),
        version("older", "2026-12-14T14:40:00Z"),
      ],
      filter: "all",
      isAvailable: () => true,
    });
    expect(list.current?.version.versionId).toBe("named");
    expect(list.rows.map((r) => r.version.versionId)).toEqual(["named", "older"]);
  });
});
