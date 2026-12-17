/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  inSyncScope,
  selectForSync,
  syncPassAllowed,
  syncScope,
  syncScopeForDomain,
} from "@/lib/offline/core/lean-sync";
import { setStorageMode, writeStoragePolicyState } from "@/lib/offline/core/storage-policy";

const NOW = Date.UTC(2026, 11, 15);
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
});

describe("syncScope", () => {
  it("is full on a device that was never asked", () => {
    const scope = syncScope("notes", { now: NOW });
    expect(scope).toMatchObject({ mode: "full", recentSinceMs: null, attachments: true });
    expect(syncPassAllowed(scope)).toBe(true);
  });

  it("turns the app's budget into a window in lean and drops attachments", () => {
    setStorageMode("notes", "lean");
    expect(syncScope("notes", { now: NOW })).toMatchObject({
      mode: "lean",
      recentSinceMs: NOW - 30 * DAY,
      attachments: false,
    });
    setStorageMode("chat", "lean");
    expect(syncScope("chat", { now: NOW })).toMatchObject({
      recentCount: 200,
      recentSinceMs: null,
    });
  });

  it("allows nothing in off", () => {
    setStorageMode("tasks", "off");
    const scope = syncScope("tasks", { now: NOW });
    expect(syncPassAllowed(scope)).toBe(false);
    expect(scope.attachments).toBe(false);
  });

  it("names the governing app of a registered domain", () => {
    setStorageMode("calendar", "lean");
    expect(syncScopeForDomain("calendars")?.app).toBe("calendar");
    expect(syncScopeForDomain("meet-chat")?.app).toBe("chat");
    expect(syncScopeForDomain("versions")?.app).toBe("docs");
    expect(syncScopeForDomain("unknown")).toBeNull();
  });

  it("follows the shared profile default", () => {
    writeStoragePolicyState((state) => ({ ...state, profile: "shared" }));
    expect(syncScope("drive").mode).toBe("off");
  });
});

describe("selectForSync", () => {
  const items = [
    { id: "old", at: NOW - 90 * DAY },
    { id: "recent", at: NOW - 2 * DAY },
    { id: "unknown", at: null },
  ];
  const describeItem = (item: { id: string; at: number | null }) => ({
    id: item.id,
    timeMs: item.at,
  });

  it("returns everything in full", () => {
    const scope = syncScope("notes", { now: NOW });
    expect(selectForSync(scope, items, describeItem).map((i) => i.id)).toEqual([
      "old",
      "recent",
      "unknown",
    ]);
  });

  it("keeps the recent window, unknown times and kept ids in lean", () => {
    setStorageMode("notes", "lean");
    const scope = syncScope("notes", { now: NOW });
    expect(selectForSync(scope, items, describeItem).map((i) => i.id)).toEqual([
      "recent",
      "unknown",
    ]);
    expect(selectForSync(scope, items, describeItem, new Set(["old"])).map((i) => i.id)).toEqual([
      "old",
      "recent",
      "unknown",
    ]);
  });

  it("keeps the newest N of a count window, in order", () => {
    setStorageMode("contacts", "lean");
    const scope = syncScope("contacts", { now: NOW, budget: { recentCount: 2 } });
    const many = ["a", "b", "c", "d"].map((id) => ({ id }));
    expect(selectForSync(scope, many, (item) => item).map((i) => i.id)).toEqual(["a", "b"]);
    expect(selectForSync(scope, many, (item) => item, new Set(["d"])).map((i) => i.id)).toEqual([
      "a",
      "b",
      "d",
    ]);
  });

  it("returns nothing in off, even for kept ids", () => {
    setStorageMode("notes", "off");
    const scope = syncScope("notes", { now: NOW });
    expect(selectForSync(scope, items, describeItem, new Set(["old"]))).toEqual([]);
    expect(inSyncScope(scope, { id: "old" }, new Set(["old"]))).toBe(false);
  });
});
