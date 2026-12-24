import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  appendRestoreEntry,
  classifyRestores,
  newRestoreEntries,
  readRestoreEntries,
  restoreEntryKey,
} from "./restore-log";
import { COLLAB_RESTORES_ARRAY, VERSION_LIMITS } from "./types";

const entry = (n: number) => ({
  versionId: `v${n}`,
  by: "ada",
  at: `2026-12-01T10:00:${String(n).padStart(2, "0")}Z`,
});

describe("collab-restores", () => {
  it("keeps the last entries only", () => {
    const doc = new Y.Doc();
    for (let n = 0; n < VERSION_LIMITS.RESTORES_KEPT + 3; n += 1) appendRestoreEntry(doc, entry(n));
    const entries = readRestoreEntries(doc);
    expect(entries).toHaveLength(VERSION_LIMITS.RESTORES_KEPT);
    expect(entries[0]?.versionId).toBe("v3");
  });

  it("reads nothing, and creates no root, on a document without restores", () => {
    const doc = new Y.Doc();
    expect(readRestoreEntries(doc)).toEqual([]);
    expect(doc.share.has(COLLAB_RESTORES_ARRAY)).toBe(false);
  });

  it("skips malformed entries", () => {
    const doc = new Y.Doc();
    doc.getArray(COLLAB_RESTORES_ARRAY).push([{ versionId: 1 }, entry(1)]);
    expect(readRestoreEntries(doc)).toEqual([entry(1)]);
  });

  it("lists new entries and splits them by when this browser connected", () => {
    const seen = new Set([restoreEntryKey(entry(1))]);
    const fresh = newRestoreEntries([entry(1), entry(2), entry(30)], seen);
    expect(fresh.map((e) => e.versionId)).toEqual(["v2", "v30"]);
    const split = classifyRestores(fresh, Date.parse("2026-12-01T10:00:10Z"));
    expect(split.whileAway.map((e) => e.versionId)).toEqual(["v2"]);
    expect(split.live.map((e) => e.versionId)).toEqual(["v30"]);
  });
});
