/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  markItemOpened,
  MAX_OPENED_ITEMS,
  readOpenedItemIds,
} from "@/lib/offline/core/opened-items";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

beforeEach(() => {
  localStorage.clear();
});

describe("markItemOpened", () => {
  it("records opened items in lean", async () => {
    setStorageMode("notes", "lean");
    await markItemOpened("opened-alice", "notes", "n1");
    await markItemOpened("opened-alice", "notes", "n2");
    expect([...(await readOpenedItemIds("opened-alice", "notes"))]).toEqual(["n1", "n2"]);
    expect((await readOpenedItemIds("opened-alice", "tasks")).size).toBe(0);
  });

  it("writes nothing in full or off", async () => {
    await markItemOpened("opened-bob", "notes", "n1");
    setStorageMode("notes", "off");
    await markItemOpened("opened-bob", "notes", "n2");
    expect((await readOpenedItemIds("opened-bob", "notes")).size).toBe(0);
  });

  it("drops the oldest past the cap", async () => {
    setStorageMode("tasks", "lean");
    for (let i = 0; i < MAX_OPENED_ITEMS + 2; i += 1) {
      await markItemOpened("opened-cara", "tasks", `t${i}`);
    }
    const ids = await readOpenedItemIds("opened-cara", "tasks");
    expect(ids.size).toBe(MAX_OPENED_ITEMS);
    expect(ids.has("t0")).toBe(false);
    expect(ids.has(`t${MAX_OPENED_ITEMS + 1}`)).toBe(true);
  });
});
