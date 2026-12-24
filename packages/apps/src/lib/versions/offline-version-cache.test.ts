import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { docsAvailabilityTable } from "@/lib/offline/docs/docs-schema";
import { driveAvailabilityTable } from "@/lib/offline/drive/drive-schema";
import { versionCacheTable } from "@/lib/offline/versions/versions-schema";
import { mockFileVersions } from "@/lib/api/mock/file-versions-fixtures";
import { setVersionsAccountForTests } from "./offline-checkpoint-store";
import {
  fillOfflineVersionCache,
  isFileAvailableOffline,
  readCachedHistory,
  readCachedVersionContent,
} from "./offline-version-cache";
import type { FileVersion } from "./types";

const USER = "ada";
const NODE = "fn-0123456789abcdef0123456789abcdef";
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const db = () => offlineDbForAccount(offlineAccountKeyFromUsername(USER));

function version(id: string, daysAgo: number, sealed = true): FileVersion {
  const time = new Date(NOW - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  return {
    ...mockFileVersions[1]!,
    versionId: id,
    effectiveTime: time,
    sealedAt: sealed ? time : null,
  };
}

describe("offline history cache", () => {
  beforeEach(async () => {
    setVersionsAccountForTests(USER);
    await versionCacheTable(db()).clear();
    await docsAvailabilityTable(db()).clear();
    await driveAvailabilityTable(db()).clear();
  });

  afterEach(() => setVersionsAccountForTests(null));

  it("knows a file is offline through Docs pins and Drive folders", async () => {
    expect(await isFileAvailableOffline(db(), { nodeId: NODE, path: "users/ada/a/plan.md" })).toBe(
      false,
    );
    await driveAvailabilityTable(db()).put({
      id: "users/ada/a",
      source: "manual",
      pinnedAt: NOW,
      lastSyncedAt: null,
      entryModifiedAt: null,
    });
    expect(await isFileAvailableOffline(db(), { nodeId: NODE, path: "users/ada/a/plan.md" })).toBe(
      true,
    );
    await docsAvailabilityTable(db()).put({
      id: "users/ada/b.md",
      pinnedAt: NOW,
      lastSyncedAt: null,
      location: "My Drive",
      nodeId: "fn-other",
    });
    expect(await isFileAvailableOffline(db(), { nodeId: "fn-other" })).toBe(true);
  });

  it("caches the list and the contents of the last 30 days of offline files only", async () => {
    const versions = [version("V-head", 0, false), version("V-new", 1), version("V-old", 40)];
    const fetched: string[] = [];
    const deps = {
      fetchVersions: async () => versions,
      fetchContent: async (id: string) => {
        fetched.push(id);
        return `text of ${id}`;
      },
      now: () => NOW,
    };

    await fillOfflineVersionCache({ nodeId: NODE, path: "users/ada/plan.md" }, deps);
    expect(await readCachedHistory(db(), NODE)).toBeNull();

    await docsAvailabilityTable(db()).put({
      id: "users/ada/plan.md",
      pinnedAt: NOW,
      lastSyncedAt: null,
      location: "My Drive",
      nodeId: NODE,
    });
    await fillOfflineVersionCache({ nodeId: NODE, path: "users/ada/plan.md" }, deps);
    expect((await readCachedHistory(db(), NODE))?.versions.map((v) => v.versionId)).toEqual([
      "V-head",
      "V-new",
      "V-old",
    ]);
    expect(fetched).toEqual(["V-new"]);
    expect(await readCachedVersionContent(db(), "V-new")).toBe("text of V-new");
    expect(await readCachedVersionContent(db(), "V-old")).toBeNull();

    // A version thinned away on the server leaves the cache on the next fill.
    versions.splice(1, 1);
    await fillOfflineVersionCache({ nodeId: NODE, path: "users/ada/plan.md" }, deps);
    expect(await readCachedVersionContent(db(), "V-new")).toBeNull();
  });
});
