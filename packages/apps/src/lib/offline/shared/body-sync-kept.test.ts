/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { readBodySyncKeptIds } from "@/lib/offline/shared/body-sync-kept";
import { markItemOpened } from "@/lib/offline/core/opened-items";
import { setStorageMode } from "@/lib/offline/core/storage-policy";
import { writeDriveAvailability } from "@/lib/offline/drive/drive-availability-store";

beforeEach(() => {
  localStorage.clear();
});

describe("readBodySyncKeptIds", () => {
  it("holds the pinned files and the opened ones, per app", async () => {
    setStorageMode("drive", "lean");
    setStorageMode("docs", "lean");
    await writeDriveAvailability("kept-user", { id: "users/a/pinned.md", source: "manual" });
    await writeDriveAvailability("kept-user", { id: "users/a/auto.md", source: "auto" });
    await markItemOpened("kept-user", "drive", "users/a/opened.png");
    await markItemOpened("kept-user", "docs", "users/a/opened.md");

    expect([...(await readBodySyncKeptIds("kept-user", "drive"))].sort()).toEqual([
      "users/a/opened.png",
      "users/a/pinned.md",
    ]);
    expect([...(await readBodySyncKeptIds("kept-user", "docs"))].sort()).toEqual([
      "users/a/opened.md",
      "users/a/pinned.md",
    ]);
  });
});
