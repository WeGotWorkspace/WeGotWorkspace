/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
import { FILE_VERSIONS_PAGE_SIZE } from "@/lib/api/wgw/file-versions";
import { liveFileVersionsSource, type FileVersionsSource } from "./file-versions-source";

const livePull = vi.hoisted(() => ({ current: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/live/use-live-pull", () => ({
  useLivePull: (_name: string, pull: () => Promise<unknown>) => {
    livePull.current = pull;
  },
}));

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

  it("reloads the range already shown on a push, so loaded pages stay", async () => {
    const all = Array.from({ length: FILE_VERSIONS_PAGE_SIZE + 5 }, (_, i) => ({
      ...mockFileVersions[0]!,
      versionId: `v${i}`,
      id: `v${i}`,
    }));
    const list = vi.fn(
      async (_node: string, before: string | null, _s?: AbortSignal, limit?: number) => {
        const start = Number(before ?? 0);
        const size = limit ?? FILE_VERSIONS_PAGE_SIZE;
        const versions = all.slice(start, start + size);
        const next = start + versions.length;
        return { versions, nextBefore: next < all.length ? String(next) : null };
      },
    );
    const source: FileVersionsSource = { ...mockFileVersionsSource, list };
    // The pull only runs for the live source; its list is replaced by the paging one.
    const original = { ...liveFileVersionsSource };
    Object.assign(liveFileVersionsSource, source);
    onTestFinished(() => void Object.assign(liveFileVersionsSource, original));
    const { result } = renderHook(() => useFileVersions(NODE, { source: liveFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.versions).toHaveLength(FILE_VERSIONS_PAGE_SIZE);
    await act(() => result.current.loadMore());
    expect(result.current.versions).toHaveLength(all.length);

    await act(async () => {
      await livePull.current?.();
    });

    expect(list).toHaveBeenLastCalledWith(NODE, null, undefined, all.length);
    expect(result.current.status).toBe("ready");
    expect(result.current.versions).toHaveLength(all.length);
    expect(result.current.versions.at(-1)?.versionId).toBe(`v${all.length - 1}`);
    expect(result.current.hasMore).toBe(false);
  });

  it("keeps the previously listed rows when a push puts a newer version at the front", async () => {
    let all = Array.from({ length: FILE_VERSIONS_PAGE_SIZE + 5 }, (_, i) => ({
      ...mockFileVersions[0]!,
      versionId: `v${i}`,
      id: `v${i}`,
    }));
    const list = vi.fn(
      async (_node: string, before: string | null, _s?: AbortSignal, limit?: number) => {
        const start = Number(before ?? 0);
        const versions = all.slice(start, start + (limit ?? FILE_VERSIONS_PAGE_SIZE));
        const next = start + versions.length;
        return { versions, nextBefore: next < all.length ? String(next) : null };
      },
    );
    const original = { ...liveFileVersionsSource };
    Object.assign(liveFileVersionsSource, { ...mockFileVersionsSource, list });
    onTestFinished(() => void Object.assign(liveFileVersionsSource, original));
    const { result } = renderHook(() => useFileVersions(NODE, { source: liveFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(() => result.current.loadMore());
    const lastId = `v${all.length - 1}`;
    all = [{ ...all[0]!, versionId: "new", id: "new" }, ...all];

    await act(async () => {
      await livePull.current?.();
    });

    expect(result.current.versions[0]?.versionId).toBe("new");
    expect(result.current.versions.at(-1)?.versionId).toBe(lastId);
    expect(result.current.versions).toHaveLength(all.length);
  });

  it("keeps the list shown when a follow-up page of a push cannot reach the server", async () => {
    let all = Array.from({ length: FILE_VERSIONS_PAGE_SIZE + 5 }, (_, i) => ({
      ...mockFileVersions[0]!,
      versionId: `v${i}`,
      id: `v${i}`,
    }));
    let failFollowUp = false;
    const list = vi.fn(
      async (_node: string, before: string | null, _s?: AbortSignal, limit?: number) => {
        if (failFollowUp && before !== null) throw new TypeError("Failed to fetch");
        const start = Number(before ?? 0);
        const versions = all.slice(start, start + (limit ?? FILE_VERSIONS_PAGE_SIZE));
        const next = start + versions.length;
        return { versions, nextBefore: next < all.length ? String(next) : null };
      },
    );
    const original = { ...liveFileVersionsSource };
    Object.assign(liveFileVersionsSource, { ...mockFileVersionsSource, list });
    onTestFinished(() => void Object.assign(liveFileVersionsSource, original));
    const { result } = renderHook(() => useFileVersions(NODE, { source: liveFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(() => result.current.loadMore());
    const lastId = `v${all.length - 1}`;
    const before = result.current.versions;
    all = [{ ...all[0]!, versionId: "new", id: "new" }, ...all];
    failFollowUp = true;

    await act(async () => {
      await livePull.current?.();
    });

    expect(result.current.source).toBe("server");
    expect(result.current.versions).toBe(before);
    expect(result.current.versions.at(-1)?.versionId).toBe(lastId);
  });

  it("reloads more than 500 listed versions on a push", async () => {
    const all = Array.from({ length: 520 }, (_, i) => ({
      ...mockFileVersions[0]!,
      versionId: `v${i}`,
      id: `v${i}`,
    }));
    const list = vi.fn(
      async (_node: string, before: string | null, _s?: AbortSignal, limit?: number) => {
        const start = Number(before ?? 0);
        const versions = all.slice(start, start + (limit ?? FILE_VERSIONS_PAGE_SIZE));
        const next = start + versions.length;
        return { versions, nextBefore: next < all.length ? String(next) : null };
      },
    );
    const original = { ...liveFileVersionsSource };
    Object.assign(liveFileVersionsSource, { ...mockFileVersionsSource, list });
    onTestFinished(() => void Object.assign(liveFileVersionsSource, original));
    const { result } = renderHook(() => useFileVersions(NODE, { source: liveFileVersionsSource }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    while (result.current.hasMore) await act(() => result.current.loadMore());
    expect(result.current.versions).toHaveLength(520);

    await act(async () => {
      await livePull.current?.();
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.versions).toHaveLength(520);
  });
});
