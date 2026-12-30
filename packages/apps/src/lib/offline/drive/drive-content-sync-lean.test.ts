/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { makeDocsOfflineAvailable, readDriveEntryFromCache, net, meta, docs, blobPut } = vi.hoisted(
  () => ({
    makeDocsOfflineAvailable: vi.fn(),
    readDriveEntryFromCache: vi.fn(),
    docs: {
      lastSyncedAt: new Map<string, number>(),
      persisted: new Set<string>(),
    },
    net: { online: true, fetch: vi.fn() },
    meta: { values: new Map<string, string>() },
    blobPut: vi.fn(),
  }),
);

vi.mock("@/lib/api/wgw/http", () => ({ wgwFetch: (...args: unknown[]) => net.fetch(...args) }));
vi.mock("@/lib/api/wgw/drive-jmap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/drive-jmap")>()),
  driveJmapSession: async () => ({ driveUser: { username: "alice" } }),
  resolveDownloadableFileNode: async (_session: unknown, path: string) => ({ path, blobId: "b" }),
  fileNodeDownloadPath: (_session: unknown, node: { path: string }) =>
    `/jmap/download/${encodeURIComponent(node.path)}`,
}));
vi.mock("@/lib/offline/core/browser-online", () => ({ getConnectivitySnapshot: () => net.online }));
vi.mock("@/lib/offline/core/offline-device-settings", () => ({
  isEligibleForAutoContentSync: () => true,
  readOfflineDeviceContentSettings: () => ({
    contentSyncEnabled: true,
    maxFileSizeBytes: 10 * 1024 * 1024,
  }),
}));
vi.mock("@/lib/offline/core/meta-store", () => ({
  readMeta: async (_user: string, key: string) => meta.values.get(key) ?? null,
  writeMeta: async (_user: string, key: string, value: string) => {
    meta.values.set(key, value);
  },
}));
vi.mock("@/lib/offline/core/offline-db", async (importOriginal) => ({
  // Partial: docs-schema registers its tables on import (#2063 C4).
  ...(await importOriginal<typeof import("@/lib/offline/core/offline-db")>()),
  offlineAccountKeyFromUsername: (user: string) => user,
  offlineDbForAccount: () => ({}),
}));
vi.mock("@/lib/offline/drive/drive-schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/drive/drive-schema")>()),
  driveContentBlobsTable: () => ({ get: async () => undefined, put: blobPut }),
}));
vi.mock("@/lib/offline/core/background-sync-pacer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/offline/core/background-sync-pacer")>();
  return {
    ...actual,
    backgroundSyncPacer: () => ({
      acquire: async () => {},
      reportRateLimited: () => {},
      reportSuccess: () => {},
    }),
  };
});

vi.mock("@/lib/offline/docs/docs-offline-pin-core", () => ({ makeDocsOfflineAvailable }));
vi.mock("@/lib/offline/docs/docs-availability-store", () => ({
  readDocsAvailability: async (_user: string, room: string) =>
    docs.lastSyncedAt.has(room)
      ? { id: room, lastSyncedAt: docs.lastSyncedAt.get(room) }
      : undefined,
}));
vi.mock("@/lib/offline/docs/docs-collab-offline-availability", () => ({
  hasDocsCollabOfflinePersistence: async (room: string) => docs.persisted.has(room),
}));
vi.mock("@/lib/offline/drive/drive-directory-offline-store", () => ({ readDriveEntryFromCache }));
vi.mock("@/lib/offline/drive/drive-availability-store", () => ({
  markDriveAvailabilitySynced: vi.fn(),
  writeDriveAvailability: vi.fn(),
  listDriveAvailability: async () => [{ id: "users/alice/pinned-old.png", source: "manual" }],
  isManualDriveAvailability: (row: { source: string }) => row.source === "manual",
}));

import { syncDriveContentFromCache } from "@/lib/offline/drive/drive-content-sync";
import { resetDriveContentRunStateForTests } from "@/lib/offline/drive/drive-content-run-state";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

const DAY_S = 24 * 60 * 60;
const nowS = () => Math.floor(Date.now() / 1000);
const FILES = ["/users/alice/new.png", "/users/alice/old.png", "/users/alice/pinned-old.png"];

function listing(path: string) {
  const old = path.includes("old");
  return { type: "file", size: 10, time: nowS() - (old ? 90 : 1) * DAY_S };
}

function fetchedPaths(): string[] {
  return net.fetch.mock.calls.map((call) =>
    decodeURIComponent(String(call[0]).split("/jmap/download/")[1] ?? ""),
  );
}

describe("syncDriveContentFromCache by storage mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    meta.values.clear();
    net.online = true;
    resetDriveContentRunStateForTests();
    docs.lastSyncedAt.clear();
    docs.persisted.clear();
    readDriveEntryFromCache.mockImplementation(async (_user: string, path: string) =>
      listing(path),
    );
    net.fetch.mockImplementation(async () => new Response("x"));
  });

  it("downloads every eligible file in full, as before", async () => {
    await syncDriveContentFromCache("alice", FILES);
    expect(fetchedPaths().sort()).toEqual([...FILES].sort());
  });

  it("downloads the recent window and pinned files in lean, and nothing else", async () => {
    setStorageMode("drive", "lean");
    await syncDriveContentFromCache("alice", FILES);
    expect(fetchedPaths().sort()).toEqual(["/users/alice/new.png", "/users/alice/pinned-old.png"]);
  });

  it("downloads nothing in off", async () => {
    setStorageMode("drive", "off");
    await syncDriveContentFromCache("alice", FILES);
    expect(net.fetch).not.toHaveBeenCalled();
  });
});
