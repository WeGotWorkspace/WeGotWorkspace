import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  versionCheckpointBasesTable,
  versionCheckpointsTable,
} from "@/lib/offline/versions/versions-schema";
import { sha256Hex } from "@/lib/versions/line-diff";
import { resetOfflineCaptureMemoForTests } from "@/lib/versions/offline-checkpoint-capture";
import { resetOfflineCollabEditsForTests } from "@/lib/versions/offline-checkpoint-edits";
import { setVersionsAccountForTests } from "@/lib/versions/offline-checkpoint-store";
import {
  noteCollabVersionRead,
  resetOfflineCollabBaseForTests,
} from "@/lib/versions/offline-collab-base";
import { listLocalCheckpoints } from "@/lib/versions/offline-file-history";
import { VERSION_RESPONSE_HEADERS } from "@/lib/versions/types";
import { prepareOfflineRestoreCheckpoint } from "./docs-collab-offline-versions";
import type { DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";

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

  it("keeps nothing for a document that has no FileNode", async () => {
    await readBase("a\n");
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
});
