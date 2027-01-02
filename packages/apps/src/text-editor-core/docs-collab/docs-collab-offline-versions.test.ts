import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  versionCheckpointBasesTable,
  versionCheckpointsTable,
} from "@/lib/offline/versions/versions-schema";
import { sha256Hex } from "@/lib/versions/line-diff";
import { resetOfflineCaptureMemoForTests } from "@/lib/versions/offline-checkpoint-capture";
import {
  flushOfflineCollabEdits,
  resetOfflineCollabEditsForTests,
} from "@/lib/versions/offline-checkpoint-edits";
import { setVersionsAccountForTests, versionsDb } from "@/lib/versions/offline-checkpoint-store";
import {
  noteCollabVersionRead,
  resetOfflineCollabBaseForTests,
} from "@/lib/versions/offline-collab-base";
import { listLocalCheckpoints } from "@/lib/versions/offline-file-history";
import { mockFileVersions } from "@/lib/api/mock/file-versions-fixtures";
import { cacheVersionContent } from "@/lib/versions/offline-version-cache";
import { VERSION_RESPONSE_HEADERS } from "@/lib/versions/types";
import {
  markOfflineCollabEdit,
  prepareOfflineRestoreCheckpoint,
  readRestoreText,
  VersionOnlyOnlineError,
} from "./docs-collab-offline-versions";
import type { DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";

let online = false;
let versionContentFails = false;
vi.mock("@/lib/versions/restore-content", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/versions/restore-content")>();
  return {
    ...actual,
    fetchVersionContent: async (documentUrl: string, versionId: string) =>
      versionContentFails
        ? Promise.reject(new TypeError("Failed to fetch"))
        : actual.fetchVersionContent(documentUrl, versionId),
  };
});
vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  getConnectivitySnapshot: () => online,
}));

const USER = "ada";
const ROOM = "users/ada/plan.md";
const NODE = "fn-0123456789abcdef0123456789abcdef";
const db = () => offlineDbForAccount(offlineAccountKeyFromUsername(USER));

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Only what `storedText` reads: the document and the editor's text getter. */
function refsReading(text: () => string): DocsCollabSessionRefs {
  return {
    ydocRef: { current: new Y.Doc() },
    getMarkdownRef: { current: text },
    markdownOverrideRef: { current: null },
  } as unknown as DocsCollabSessionRefs;
}

const urls = (nodeId?: string) =>
  ({ documentUrl: "/api/v1/files/collaboration", nodeId }) as unknown as DocsCollabUrls;

async function readBase(text: string): Promise<void> {
  const headers = new Headers({
    [VERSION_RESPONSE_HEADERS.versionId]: "01JDVBASE00000000000000000",
    [VERSION_RESPONSE_HEADERS.contentSha256]: await sha256Hex(text),
  });
  noteCollabVersionRead(
    `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&node=${NODE}`,
    headers,
    text,
  );
  await settle();
}

describe("an offline version restore in the editor", () => {
  beforeEach(async () => {
    online = false;
    setVersionsAccountForTests(USER);
    await versionCheckpointsTable(db()).clear();
    await versionCheckpointBasesTable(db()).clear();
  });

  afterEach(() => {
    resetOfflineCollabEditsForTests();
    resetOfflineCaptureMemoForTests();
    resetOfflineCollabBaseForTests();
    setVersionsAccountForTests(null);
  });

  it("keeps the text before it and records the restore as its own checkpoint", async () => {
    await readBase("a\n");
    let text = "a\nb\n";
    const refs = refsReading(() => text);
    const prepared = await prepareOfflineRestoreCheckpoint(ROOM, urls(NODE), refs);
    text = "a\n";
    await prepared.afterPending("01JDVOLD000000000000000000");

    const local = await listLocalCheckpoints(NODE);
    expect(local.map((c) => c.restoredFrom)).toEqual(["01JDVOLD000000000000000000", null]);
  });

  it("keeps no checkpoint for a restore made online", async () => {
    await readBase("a\n");
    online = true;
    let text = "a\nb\n";
    const prepared = await prepareOfflineRestoreCheckpoint(
      ROOM,
      urls(NODE),
      refsReading(() => text),
    );
    text = "a\n";
    expect(await prepared.afterPending("01JDVOLD000000000000000000")).toBeNull();
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });

  it("keeps an edit to a file opened by path, with the node id of its base", async () => {
    await readBase("a\n");
    markOfflineCollabEdit(
      ROOM,
      urls(undefined),
      refsReading(() => "a\nb\n"),
      async () => {},
    );
    await flushOfflineCollabEdits(ROOM);
    expect((await listLocalCheckpoints(NODE)).length).toBe(1);
  });

  it("keeps the text before a restore of a file opened by path, with the node id of its base", async () => {
    await readBase("a\n");
    let text = "a\nb\n";
    const prepared = await prepareOfflineRestoreCheckpoint(
      ROOM,
      urls(undefined),
      refsReading(() => text),
    );
    text = "a\n";
    expect(await prepared.afterPending("01JDVOLD000000000000000000")).toBe("captured");
    const local = await listLocalCheckpoints(NODE);
    expect(local.map((c) => c.restoredFrom)).toEqual(["01JDVOLD000000000000000000", null]);
  });

  it("keeps nothing for a room that has no base node id", async () => {
    let text = "a\nb\n";
    const prepared = await prepareOfflineRestoreCheckpoint(
      ROOM,
      urls(undefined),
      refsReading(() => text),
    );
    text = "a\n";
    await prepared.afterPending("01JDVOLD000000000000000000");
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });

  it("keeps nothing for a room that is not a collab file", async () => {
    await readBase("a\n");
    let text = "a\nb\n";
    const prepared = await prepareOfflineRestoreCheckpoint(
      "notes/ada/idea",
      urls(undefined),
      refsReading(() => text),
    );
    text = "a\n";
    expect(await prepared.afterPending("01JDVOLD000000000000000000")).toBeNull();
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });
});

async function cacheVersion(versionId: string, text: string): Promise<void> {
  const now = new Date().toISOString();
  await cacheVersionContent(
    versionsDb()!,
    NODE,
    { ...mockFileVersions[1]!, versionId, effectiveTime: now, sealedAt: now },
    text,
  );
}

describe("the text of a version to restore", () => {
  beforeEach(() => {
    online = false;
    setVersionsAccountForTests(USER);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    versionContentFails = false;
    setVersionsAccountForTests(null);
  });

  it("comes from the offline cache, or says it is only online", async () => {
    await expect(readRestoreText(urls(NODE), "01JDVNOTCACHED000000000000")).rejects.toBeInstanceOf(
      VersionOnlyOnlineError,
    );
    await cacheVersion("01JDVCACHED000000000000000", "cached text\n");
    await expect(readRestoreText(urls(NODE), "01JDVCACHED000000000000000")).resolves.toBe(
      "cached text\n",
    );
  });

  it("falls back to the cache when the server cannot be reached", async () => {
    online = true;
    versionContentFails = true;
    await cacheVersion("01JDVCACHED000000000000000", "cached text\n");
    await expect(readRestoreText(urls(NODE), "01JDVCACHED000000000000000")).resolves.toBe(
      "cached text\n",
    );
  });
});
