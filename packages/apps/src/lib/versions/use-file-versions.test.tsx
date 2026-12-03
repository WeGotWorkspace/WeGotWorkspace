/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mockFileVersionContents,
  mockFileVersions,
  mockFileVersionsNodeId,
} from "@/lib/api/mock/file-versions-fixtures";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  versionCacheTable,
  versionCheckpointBasesTable,
  versionCheckpointsTable,
} from "@/lib/offline/versions/versions-schema";
import { mockFileVersionsSource } from "./file-versions-mock-source";
import { sha256Hex } from "./line-diff";
import { captureOfflineCheckpoint } from "./offline-checkpoint-capture";
import { setVersionsAccountForTests, writeLatestBase } from "./offline-checkpoint-store";
import { cacheVersionContent, cacheVersionList } from "./offline-version-cache";
import { useFileVersions } from "./use-file-versions";

const online = { value: true };
vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  getConnectivitySnapshot: () => online.value,
  subscribeBrowserOnline: () => () => undefined,
}));

const USER = "ada";
const NODE = mockFileVersionsNodeId;
const db = () => offlineDbForAccount(offlineAccountKeyFromUsername(USER));

describe("useFileVersions", () => {
  beforeEach(async () => {
    online.value = true;
    setVersionsAccountForTests(USER);
    await versionCacheTable(db()).clear();
    await versionCheckpointsTable(db()).clear();
    await versionCheckpointBasesTable(db()).clear();
  });

  afterEach(() => setVersionsAccountForTests(null));

  it("lists the server's versions online and reads their content", async () => {
    const { result } = renderHook(() => useFileVersions(NODE, { source: mockFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.source).toBe("server");
    expect(result.current.versions).toEqual(mockFileVersions);
    const first = mockFileVersions[1]!.versionId;
    await expect(result.current.readContent(first)).resolves.toBe(mockFileVersionContents[first]);
  });

  it("lists the cached versions offline, with this device's checkpoints", async () => {
    const cached = mockFileVersions[1]!;
    await cacheVersionList(db(), NODE, mockFileVersions);
    await cacheVersionContent(db(), NODE, cached, "cached text", Date.parse(cached.effectiveTime));
    await writeLatestBase(db(), {
      room: "users/ada/plan.md",
      nodeId: NODE,
      baseVersionId: mockFileVersions[0]!.versionId,
      baseSha256: await sha256Hex("a\n"),
      text: "a\n",
      createdAt: 0,
    });
    await captureOfflineCheckpoint({ room: "users/ada/plan.md", nodeId: NODE, text: "a\nb\n" });

    online.value = false;
    const { result } = renderHook(() => useFileVersions(NODE, { source: mockFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.offline).toBe(true);
    expect(result.current.source).toBe("cache");
    expect(result.current.versions).toHaveLength(mockFileVersions.length);
    expect(result.current.offlineContentIds.has(cached.versionId)).toBe(true);
    await expect(result.current.readContent(cached.versionId)).resolves.toBe("cached text");
    // Older versions are "Available when online".
    await expect(result.current.readContent(mockFileVersions[2]!.versionId)).resolves.toBeNull();

    await waitFor(() => expect(result.current.localCheckpoints).toHaveLength(1));
    const [checkpoint] = result.current.localCheckpoints;
    await expect(result.current.readCheckpointContent(checkpoint!.checkpointId)).resolves.toBe(
      "a\nb\n",
    );
  });

  it("does nothing while disabled", async () => {
    const list = vi.spyOn(mockFileVersionsSource, "list");
    const { result } = renderHook(() =>
      useFileVersions(NODE, { source: mockFileVersionsSource, enabled: false }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current.status).toBe("idle");
    expect(list).not.toHaveBeenCalled();
  });
});
