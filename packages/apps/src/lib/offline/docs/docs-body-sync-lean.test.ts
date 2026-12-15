/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
import { syncDocsBodiesFromTree } from "@/lib/offline/docs/docs-body-sync";

const { makeDocsOfflineAvailable, withCrossTabLockIfFree, queryFileTreeView } = vi.hoisted(() => ({
  makeDocsOfflineAvailable: vi.fn(),
  withCrossTabLockIfFree: vi.fn(),
  queryFileTreeView: vi.fn(),
}));

vi.mock("@/lib/files/tree-view/tree-view-query", () => ({ queryFileTreeView }));

vi.mock("@/lib/offline/core/cross-tab-lock", () => ({ withCrossTabLockIfFree }));

vi.mock("@/lib/offline/docs/docs-offline-pin-core", () => ({
  makeDocsOfflineAvailable,
}));

vi.mock("@/lib/offline/core/offline-device-settings", () => ({
  readOfflineDeviceContentSettings: vi.fn(() => ({
    contentSyncEnabled: true,
    maxFileSizeBytes: 8 * 1024 * 1024,
  })),
  isEligibleForAutoContentSync: vi.fn(
    (_size: number, settings: { maxFileSizeBytes: number }) => _size <= settings.maxFileSizeBytes,
  ),
}));

vi.mock("@/lib/offline/shared/body-sync-kept", () => ({
  readBodySyncKeptIds: async () => new Set(["users/alice/pinned-old.md"]),
}));

vi.mock("@/lib/offline/core/browser-online", () => ({
  getConnectivitySnapshot: vi.fn(() => true),
}));

function entry(path: string, time: number | undefined, size = 0): WgwDriveDirectoryEntry {
  return {
    type: "file",
    path,
    name: path.split("/").pop() ?? path,
    size,
    time: time as number,
    permissions: 0,
  } as WgwDriveDirectoryEntry;
}

function treeRows(rows: WgwDriveDirectoryEntry[]): void {
  queryFileTreeView.mockResolvedValue({ rows, status: "ready" });
}

import { setStorageMode } from "@/lib/offline/core/storage-policy";

const DAY_S = 24 * 60 * 60;
const nowS = () => Math.floor(Date.now() / 1000);

function fetchedPaths(): string[] {
  return makeDocsOfflineAvailable.mock.calls.map((call) => call[1] as string).sort();
}

describe("syncDocsBodiesFromTree by storage mode", () => {
  beforeEach(() => {
    localStorage.clear();
    makeDocsOfflineAvailable.mockReset();
    makeDocsOfflineAvailable.mockResolvedValue(undefined);
    queryFileTreeView.mockReset();
    withCrossTabLockIfFree.mockReset();
    withCrossTabLockIfFree.mockImplementation((_name: string, task: () => Promise<unknown>) =>
      task(),
    );
    treeRows([
      entry("/users/alice/new.md", nowS() - DAY_S),
      entry("/users/alice/old.md", nowS() - 90 * DAY_S),
      entry("/users/alice/pinned-old.md", nowS() - 90 * DAY_S),
    ]);
  });

  it("fetches every document in full, as before", async () => {
    await syncDocsBodiesFromTree("alice");
    expect(fetchedPaths()).toHaveLength(3);
  });

  it("fetches the recent window and pinned documents in lean", async () => {
    setStorageMode("docs", "lean");
    await syncDocsBodiesFromTree("alice");
    expect(fetchedPaths()).toEqual(["/users/alice/new.md", "/users/alice/pinned-old.md"]);
  });

  it("keeps honoring the size cap inside lean", async () => {
    setStorageMode("docs", "lean");
    treeRows([entry("/users/alice/huge.md", nowS() - DAY_S, 64 * 1024 * 1024)]);
    await syncDocsBodiesFromTree("alice");
    expect(makeDocsOfflineAvailable).not.toHaveBeenCalled();
  });

  it("fetches nothing in off", async () => {
    setStorageMode("docs", "off");
    await syncDocsBodiesFromTree("alice");
    expect(makeDocsOfflineAvailable).not.toHaveBeenCalled();
  });
});
