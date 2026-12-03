import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fetchYjsSnapshot, saveDocument } from "@/lib/collab/docs-collab-server-io";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  versionCheckpointBasesTable,
  versionCheckpointsTable,
} from "@/lib/offline/versions/versions-schema";
import { setVersionsAccountForTests } from "./offline-checkpoint-store";
import { readLatestBase } from "./offline-checkpoint-store";
import { captureOfflineCheckpoint } from "./offline-checkpoint-capture";
import { sha256Hex } from "./line-diff";

const USER = "ada";
const ROOM = "users/ada/plan.md";
const URL = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&node=fn-1`;
const TIP = "01JDVTIP000000000000000000";
const db = () => offlineDbForAccount(offlineAccountKeyFromUsername(USER));

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function seedUploadedRun(): Promise<void> {
  await versionCheckpointBasesTable(db()).put({
    id: "01JDVRUN000000000000000000",
    kind: "run",
    room: ROOM,
    nodeId: "fn-1",
    baseVersionId: "01JDVBASE00000000000000000",
    baseSha256: await sha256Hex("a\n"),
    text: "a\n",
    createdAt: Date.now(),
    closedAt: Date.now(),
    mergedInto: null,
    uploadedTip: TIP,
  });
}

function sentHeaders(fetchMock: ReturnType<typeof vi.fn>, call: number): Headers {
  return new Headers((fetchMock.mock.calls[call]![1] as RequestInit).headers);
}

describe("collab save with offline checkpoints", () => {
  beforeEach(async () => {
    setVersionsAccountForTests(USER);
    await versionCheckpointsTable(db()).clear();
    await versionCheckpointBasesTable(db()).clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setVersionsAccountForTests(null);
  });

  it("names the uploaded tip once, then keeps the save as the next base", async () => {
    await seedUploadedRun();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, versionId: "01JDVSAVE", contentSha256: "x" }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await saveDocument(URL, "a\nb\n", new Y.Doc());
    await settle();
    expect(sentHeaders(fetchMock, 0).get("X-Wgw-Merges-Checkpoint")).toBe(TIP);
    expect(await versionCheckpointBasesTable(db()).where("kind").equals("run").count()).toBe(0);
    expect(await readLatestBase(db(), ROOM)).toMatchObject({
      baseVersionId: "01JDVSAVE",
      text: "a\nb\n",
      baseSha256: await sha256Hex("a\nb\n"),
    });

    await saveDocument(URL, "a\nb\nc\n", new Y.Doc());
    expect(sentHeaders(fetchMock, 1).get("X-Wgw-Merges-Checkpoint")).toBeNull();
  });

  it("saves without the header when the server refuses the tip", async () => {
    await seedUploadedRun();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "no", code: "version_not_in_file" }), {
          status: 422,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await saveDocument(URL, "a\nb\n", new Y.Doc());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentHeaders(fetchMock, 1).get("X-Wgw-Merges-Checkpoint")).toBeNull();
    await settle();
    expect(await versionCheckpointBasesTable(db()).where("kind").equals("run").count()).toBe(0);
  });

  it("keeps a base from a pinned file's hydrate, whose yjs URL has no node", async () => {
    const yjsUrl = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs&fallback=markdown`;
    const text = "pinned\n";
    const serve = async () =>
      new Response(text, {
        status: 200,
        headers: {
          "X-Wgw-Collab-Fallback": "markdown",
          "X-Wgw-Version-Id": "01JDVPIN000000000000000000",
          "X-Wgw-Content-Sha256": await sha256Hex(text),
        },
      });
    vi.stubGlobal("fetch", vi.fn(serve));

    await fetchYjsSnapshot(yjsUrl, undefined, "fn-1");
    await settle();
    expect(await readLatestBase(db(), ROOM)).toMatchObject({
      nodeId: "fn-1",
      baseVersionId: "01JDVPIN000000000000000000",
    });
    await expect(
      captureOfflineCheckpoint({ room: ROOM, nodeId: "fn-1", text: "pinned\nedited\n" }),
    ).resolves.toBe("captured");

    // Without a known node (Notes, task texts) nothing is kept.
    await versionCheckpointBasesTable(db()).clear();
    await fetchYjsSnapshot(yjsUrl);
    await settle();
    expect(await readLatestBase(db(), ROOM)).toBeUndefined();
  });
});
