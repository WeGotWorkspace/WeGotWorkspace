import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileVersionsRequestError } from "@/lib/api/wgw/file-versions";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  versionCheckpointBasesTable,
  versionCheckpointsTable,
} from "@/lib/offline/versions/versions-schema";
import { applyEditScript, sha256Hex } from "./line-diff";
import {
  captureOfflineCheckpoint,
  recordOfflineRestoreCheckpoint,
  resetOfflineCaptureMemoForTests,
} from "./offline-checkpoint-capture";
import { setVersionsAccountForTests } from "./offline-checkpoint-store";
import { syncOfflineCheckpoints, type CheckpointSyncDeps } from "./offline-checkpoint-sync";
import {
  collabMergeCheckpointFor,
  noteCollabHydratedSidecar,
  noteCollabSaved,
  noteCollabTextReady,
  noteCollabVersionRead,
  resetOfflineCollabBaseForTests,
} from "./offline-collab-base";
import { resetOfflineCollabEditsForTests } from "./offline-checkpoint-edits";
import { listLocalCheckpoints, readLocalCheckpointContent } from "./offline-file-history";
import type { FileVersionCheckpointUploadRequest } from "./types";

// A sidecar's text needs the editor codec; here a sidecar is its text as UTF-8.
const textOfSidecar = vi.hoisted(() =>
  vi.fn(async (_room: string, update: Uint8Array) => new TextDecoder().decode(update)),
);
vi.mock("./offline-sidecar-text", () => ({ textOfSidecar }));
const sidecar = (text: string) => new TextEncoder().encode(text);

vi.mock("@/lib/offline/core/browser-online", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/core/browser-online")>()),
  getConnectivitySnapshot: () => true,
}));

const USER = "ada";
const ROOM = "users/ada/plan.md";
const NODE = "fn-0123456789abcdef0123456789abcdef";
const URL_GET = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&node=${NODE}`;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);

/**
 * A small stand-in for `FileVersion/importCheckpoints` with the server's
 * rules: base check by hash, strict script apply, idempotent ids, merge links.
 */
class FakeCheckpointServer {
  contents = new Map<string, string>();
  byCheckpoint = new Map<string, string>();
  links = new Map<string, string>();
  blobs = new Map<string, string>();
  requests: FileVersionCheckpointUploadRequest[] = [];
  head = "";
  failNext: Error | null = null;
  /** Stores the next request that would succeed, then loses its response. */
  loseNextResponse = false;
  private next = 0;

  version(text: string): string {
    const id = `01JDV${String(this.next++).padStart(21, "0")}`;
    this.contents.set(id, text);
    this.head = id;
    return id;
  }

  deps(): CheckpointSyncDeps {
    return {
      upload: (body) => this.upload(body),
      fetchContent: async (id) => this.contents.get(id)!,
      uploadBlob: async (text) => {
        const id = `blob-${this.blobs.size}`;
        this.blobs.set(id, text);
        return id;
      },
      now: () => T0 + 10 * 60_000,
    };
  }

  private async upload(body: FileVersionCheckpointUploadRequest): Promise<string[]> {
    this.requests.push(structuredClone(body));
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    const ids = body.checkpoints.map((c) => this.byCheckpoint.get(c.checkpointId));
    if (ids.every((id) => id !== undefined)) {
      this.link(body.mergedInto, ids.at(-1)!);
      return ids as string[];
    }
    // `VersionCheckpoints::alreadyStored`: a partly stored batch is refused.
    if (ids.some((id) => id !== undefined)) {
      throw new FileVersionsRequestError("partly stored", 422, "checkpoint_mismatch");
    }
    const base = this.contents.get(body.baseVersionId);
    if (base === undefined) {
      throw new FileVersionsRequestError("gone", 409, "base_missing", this.head);
    }
    if ((await sha256Hex(base)) !== body.baseSha256) {
      throw new FileVersionsRequestError("changed", 409, "base_changed", this.head);
    }
    let previous = base;
    const stored: string[] = [];
    for (const checkpoint of body.checkpoints) {
      const text =
        "script" in checkpoint
          ? applyEditScript(previous, checkpoint.script)
          : this.blobs.get(checkpoint.blobId)!;
      if ((await sha256Hex(text)) !== checkpoint.sha256) {
        throw new FileVersionsRequestError("mismatch", 422, "checkpoint_mismatch");
      }
      const id = this.version(text);
      this.byCheckpoint.set(checkpoint.checkpointId, id);
      stored.push(id);
      previous = text;
    }
    this.link(body.mergedInto, stored.at(-1)!);
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new TypeError("Failed to fetch");
    }
    return stored;
  }

  private link(mergedInto: string | null | undefined, tip: string): void {
    if (mergedInto) this.links.set(mergedInto, tip);
  }
}

function headers(versionId: string, sha: string): Headers {
  return new Headers({ "X-Wgw-Version-Id": versionId, "X-Wgw-Content-Sha256": sha });
}

const db = () => offlineDbForAccount(offlineAccountKeyFromUsername(USER));

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Types offline: one capture every 10 s from `from` to `to`, growing the text. */
async function typeOffline(text: string, from: number, to: number): Promise<string> {
  let current = text;
  for (let at = from; at <= to; at += 10_000) {
    current += `line at ${(at - T0) / 1000}s\n`;
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: current, now: at });
  }
  return current;
}

async function openFromServer(server: FakeCheckpointServer, text: string): Promise<string> {
  const id = server.version(text);
  noteCollabVersionRead(URL_GET, headers(id, await sha256Hex(text)), text);
  await settle();
  return id;
}

describe("offline checkpoints", () => {
  let server: FakeCheckpointServer;

  beforeEach(async () => {
    // The fixtures are dated around T0; pin the wall clock there too, so code that
    // reads Date.now() (closing a run, the cache window) agrees with deps.now().
    vi.useFakeTimers({ toFake: ["Date"], now: T0 + 10 * 60_000 });
    setVersionsAccountForTests(USER);
    resetOfflineCaptureMemoForTests();
    resetOfflineCollabBaseForTests();
    resetOfflineCollabEditsForTests();
    await versionCheckpointsTable(db()).clear();
    await versionCheckpointBasesTable(db()).clear();
    server = new FakeCheckpointServer();
  });

  afterEach(() => {
    setVersionsAccountForTests(null);
    vi.useRealTimers();
  });

  it("keeps rolling-head checkpoints offline and uploads them in order", async () => {
    const baseId = await openFromServer(server, "# Plan\n");
    const final = await typeOffline("# Plan\n", T0, T0 + 150_000);

    const local = await listLocalCheckpoints(NODE);
    // 0–60 s, 60–120 s, 120–150 s: three checkpoints, each its own minute.
    expect(local).toHaveLength(3);
    expect(local.map((c) => c.clientTime)).toEqual([
      new Date(T0 + 150_000).toISOString(),
      new Date(T0 + 110_000).toISOString(),
      new Date(T0 + 50_000).toISOString(),
    ]);
    expect(await readLocalCheckpointContent(local[0]!.checkpointId)).toBe(final);

    await syncOfflineCheckpoints(server.deps());
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.baseVersionId).toBe(baseId);
    expect(server.contents.get(server.head)).toBe(final);

    // Uploaded first: the next save names the tip, then the run is gone.
    const tip = await collabMergeCheckpointFor(URL_GET);
    expect(tip).toBe(server.head);
    noteCollabSaved({
      url: URL_GET,
      markdown: final,
      body: { ok: true, versionId: "01JDVSAVE0000000000000000A", contentSha256: "x" },
      sentMergeCheckpoint: tip,
    });
    await settle();
    expect(await versionCheckpointBasesTable(db()).where("kind").equals("run").count()).toBe(0);
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
    expect(await collabMergeCheckpointFor(URL_GET)).toBeNull();
  });

  it("never holds back the save: a later upload sends mergedInto", async () => {
    await openFromServer(server, "a\n");
    const final = await typeOffline("a\n", T0, T0 + 30_000);
    server.failNext = new TypeError("Failed to fetch");
    await syncOfflineCheckpoints(server.deps());
    expect(server.byCheckpoint.size).toBe(0);

    // The save lands without the header and closes the run.
    expect(await collabMergeCheckpointFor(URL_GET)).toBeNull();
    noteCollabSaved({
      url: URL_GET,
      markdown: final,
      body: { ok: true, versionId: "01JDVSAVE0000000000000000B" },
      sentMergeCheckpoint: null,
    });
    await settle();

    await syncOfflineCheckpoints(server.deps());
    const last = server.requests.at(-1)!;
    expect(last.mergedInto).toBe("01JDVSAVE0000000000000000B");
    expect(server.links.get("01JDVSAVE0000000000000000B")).toBe(server.head);
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });

  it("links a save that landed while the upload was on its way", async () => {
    await openFromServer(server, "a\n");
    const final = await typeOffline("a\n", T0, T0 + 20_000);
    await syncOfflineCheckpoints(server.deps());
    const tip = server.head;
    // The save went out before the upload finished, so it carried no header.
    noteCollabSaved({
      url: URL_GET,
      markdown: final,
      body: { ok: true, versionId: "01JDVSAVE0000000000000000C" },
      sentMergeCheckpoint: null,
    });
    await settle();
    await syncOfflineCheckpoints(server.deps());
    expect(server.links.get("01JDVSAVE0000000000000000C")).toBe(tip);
    expect(server.requests.at(-1)!.checkpoints).toHaveLength(1);
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });

  it("rebases on base_changed against the server head and retries once", async () => {
    await openFromServer(server, "a\nb\n");
    const final = await typeOffline("a\nb\n", T0, T0 + 70_000);
    // Another tab kept saving into the open head while this one was offline.
    const baseId = server.head;
    server.contents.set(baseId, "a\nb\nfrom the other tab\n");
    const sealedHead = server.version("a\nb\nfrom the other tab\n");

    await syncOfflineCheckpoints(server.deps());
    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]!.baseVersionId).toBe(baseId);
    expect(server.requests[1]!.baseVersionId).toBe(sealedHead);
    expect(server.contents.get(server.head)).toBe(final);
    expect(await collabMergeCheckpointFor(URL_GET)).toBe(server.head);
  });

  it("splits a long run into batches that chain on the returned versions", async () => {
    await openFromServer(server, "");
    let text = "";
    for (let i = 0; i < 5; i++) {
      text += `${String(i).repeat(400_000)}\n`;
      await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text, now: T0 + i * 120_000 });
    }
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests.length).toBeGreaterThan(1);
    for (let i = 1; i < server.requests.length; i++) {
      const previous = server.requests[i - 1]!;
      const lastId = server.byCheckpoint.get(previous.checkpoints.at(-1)!.checkpointId);
      expect(server.requests[i]!.baseVersionId).toBe(lastId);
      expect(server.requests[i]!.baseSha256).toBe(previous.checkpoints.at(-1)!.sha256);
      expect(JSON.stringify(server.requests[i]).length).toBeLessThan(1024 * 1024);
    }
    expect(server.contents.get(server.head)).toBe(text);
  });

  it("sends a checkpoint too large for a batch as a blob", async () => {
    await openFromServer(server, "");
    const text = `${"z".repeat(1_200_000)}\n`;
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text, now: T0 });
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.checkpoints[0]).toHaveProperty("blobId", "blob-0");
    expect(server.contents.get(server.head)).toBe(text);
  });

  it("keeps an offline restore as its own checkpoint", async () => {
    await openFromServer(server, "a\n");
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "a\nb\n", now: T0 });
    await recordOfflineRestoreCheckpoint({
      room: ROOM,
      nodeId: NODE,
      textBefore: "a\nb\nc\n",
      textAfter: "a\n",
      restoredFrom: "01JDVOLD000000000000000000",
      now: T0 + 5_000,
    });
    const local = await listLocalCheckpoints(NODE);
    expect(local.map((c) => c.restoredFrom)).toEqual(["01JDVOLD000000000000000000", null]);
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.checkpoints.at(-1)).toMatchObject({
      restoredFrom: "01JDVOLD000000000000000000",
    });
  });

  it("takes the editor's text as the base after a yjs read", async () => {
    const id = server.version("from the server\n");
    noteCollabVersionRead(
      `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`,
      headers(id, await sha256Hex("from the server\n")),
      null,
    );
    await settle();
    noteCollabTextReady(ROOM, NODE, () => "from the server\n");
    await settle();
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "edited\n", now: T0 });
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.baseVersionId).toBe(id);
    expect(server.contents.get(server.head)).toBe("edited\n");
  });

  it("takes a pinned file's sidecar text as the base when no editor opens it", async () => {
    const id = server.version("pinned\n");
    noteCollabVersionRead(
      `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`,
      headers(id, await sha256Hex("pinned\n")),
      null,
      NODE,
    );
    await noteCollabHydratedSidecar(ROOM, NODE, id, sidecar("pinned\n"));
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "pinned\nedited\n", now: T0 });
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.baseVersionId).toBe(id);
    expect(server.contents.get(server.head)).toBe("pinned\nedited\n");
  });

  it("stores a pinned file's sidecar and reads its text only when a checkpoint needs it", async () => {
    textOfSidecar.mockClear();
    const id = server.version("pinned\n");
    const yjsUrl = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`;
    noteCollabVersionRead(yjsUrl, headers(id, await sha256Hex("pinned\n")), null, NODE);
    await noteCollabHydratedSidecar(ROOM, NODE, id, sidecar("pinned\n"));
    expect(textOfSidecar).not.toHaveBeenCalled();
    const stored = await versionCheckpointBasesTable(db()).get(`latest:${ROOM}`);
    expect(stored).toMatchObject({ baseVersionId: id, text: "", nodeId: NODE });
    expect(stored?.sidecar).toBeInstanceOf(Uint8Array);

    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "pinned\nedited\n", now: T0 });
    await captureOfflineCheckpoint({
      room: ROOM,
      nodeId: NODE,
      text: "pinned\nedited more\n",
      now: T0 + 1_000,
    });
    expect(textOfSidecar).toHaveBeenCalledTimes(1);
    const resolved = await versionCheckpointBasesTable(db()).get(`latest:${ROOM}`);
    expect(resolved).toMatchObject({ text: "pinned\n", baseSha256: await sha256Hex("pinned\n") });
    expect(resolved?.sidecar).toBeUndefined();
  });

  it("never reads a pinned file's sidecar when a save replaces its base first", async () => {
    textOfSidecar.mockClear();
    const id = server.version("pinned\n");
    const yjsUrl = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`;
    noteCollabVersionRead(yjsUrl, headers(id, await sha256Hex("pinned\n")), null, NODE);
    await noteCollabHydratedSidecar(ROOM, NODE, id, sidecar("pinned\n"));
    const saved = server.version("saved\n");
    noteCollabSaved({
      url: URL_GET,
      markdown: "saved\n",
      body: { ok: true, versionId: saved },
      sentMergeCheckpoint: null,
    });
    await settle();
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "saved\nmore\n", now: T0 });
    expect(textOfSidecar).not.toHaveBeenCalled();
    await syncOfflineCheckpoints(server.deps());
    expect(server.contents.get(server.head)).toBe("saved\nmore\n");
  });

  it("keeps no base when a pinned file's sidecar cannot be read", async () => {
    const id = server.version("pinned\n");
    const yjsUrl = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`;
    noteCollabVersionRead(yjsUrl, headers(id, await sha256Hex("pinned\n")), null, NODE);
    await noteCollabHydratedSidecar(ROOM, NODE, id, sidecar("pinned\n"));
    textOfSidecar.mockRejectedValueOnce(new Error("codec chunk missing"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "x\n", now: T0 })).toBe(
      "no-base",
    );
    warn.mockRestore();
  });

  it("keeps a sidecar text off a newer read that is waiting for its own text", async () => {
    const older = server.version("older\n");
    const newer = server.version("newer\n");
    const yjsUrl = `/api/v1/files/collaboration?path=${encodeURIComponent(ROOM)}&format=yjs`;
    noteCollabVersionRead(yjsUrl, headers(older, await sha256Hex("older\n")), null, NODE);
    noteCollabVersionRead(yjsUrl, headers(newer, await sha256Hex("newer\n")), null, NODE);
    await noteCollabHydratedSidecar(ROOM, NODE, older, sidecar("older\n"));
    noteCollabTextReady(ROOM, NODE, () => "newer\n");
    await settle();
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "newer\nmore\n", now: T0 });
    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.baseVersionId).toBe(newer);
  });

  it("keeps a sidecar text from replacing an exact base a text read stored", async () => {
    await openFromServer(server, "exact\n");
    await noteCollabHydratedSidecar(
      ROOM,
      NODE,
      "01JDVOTHER0000000000000000",
      sidecar("codec round trip\n"),
    );
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "exact\nmore\n", now: T0 });
    await syncOfflineCheckpoints(server.deps());
    expect(server.contents.get(server.head)).toBe("exact\nmore\n");
    expect(server.requests).toHaveLength(1);
  });

  it("keeps nothing without a base, and drops a run the server refuses for good", async () => {
    expect(await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "x\n", now: T0 })).toBe(
      "no-base",
    );
    await openFromServer(server, "a\n");
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "b\n", now: T0 });
    server.failNext = new FileVersionsRequestError("no access", 404, "not_found");
    await syncOfflineCheckpoints(server.deps());
    expect(await versionCheckpointsTable(db()).count()).toBe(0);
  });

  it("cuts the batches again when a rebased first script grows", async () => {
    const big = `${"x".repeat(600_000)}\n`;
    const baseId = await openFromServer(server, big);
    const first = `${big}y\n`;
    const second = `${first}${"z".repeat(600_000)}\n`;
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: first, now: T0 });
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: second, now: T0 + 120_000 });
    // The head no longer holds the long line, so the first script now carries it.
    server.contents.set(baseId, "changed on the server\n");
    server.version("other\n");

    await syncOfflineCheckpoints(server.deps());
    expect(server.requests[0]!.checkpoints).toHaveLength(2);
    // The 409, then the re-planned run in two requests, each under the cap.
    expect(server.requests).toHaveLength(3);
    for (const request of server.requests) {
      expect(JSON.stringify(request).length).toBeLessThan(1024 * 1024);
    }
    expect(server.contents.get(server.head)).toBe(second);
  });

  it("replans the same batches after a rebased request lost its response", async () => {
    const big = `${"x".repeat(600_000)}\n`;
    const baseId = await openFromServer(server, big);
    const first = `${big}y\n`;
    const second = `${first}${"z".repeat(600_000)}\n`;
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: first, now: T0 });
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: second, now: T0 + 120_000 });
    server.contents.set(baseId, "changed on the server\n");
    server.version("other\n");

    // The 409, then the first rebased batch is stored but its answer is lost.
    const fail = server.deps().upload;
    let calls = 0;
    const deps = server.deps();
    deps.upload = async (body) => {
      calls += 1;
      if (calls === 2) server.loseNextResponse = true;
      return fail(body);
    };
    await syncOfflineCheckpoints(deps);
    expect(server.byCheckpoint.size).toBe(1);
    expect(await versionCheckpointsTable(db()).count()).toBe(2);

    await syncOfflineCheckpoints(server.deps());
    expect(server.byCheckpoint.size).toBe(2);
    expect(server.contents.get(server.head)).toBe(second);
    expect(await collabMergeCheckpointFor(URL_GET)).toBe(server.head);
  });

  it("keeps a run the server answered 413 for, and sends it on the next sync", async () => {
    await openFromServer(server, "a\n");
    await captureOfflineCheckpoint({ room: ROOM, nodeId: NODE, text: "a\nb\n", now: T0 });
    server.failNext = new FileVersionsRequestError("too large", 413, "payload_too_large");
    await syncOfflineCheckpoints(server.deps());
    expect(await versionCheckpointsTable(db()).count()).toBe(1);
    await syncOfflineCheckpoints(server.deps());
    expect(server.contents.get(server.head)).toBe("a\nb\n");
  });

  it("keeps no base for a room opened without a file id", async () => {
    const id = server.version("note\n");
    noteCollabVersionRead(
      `/api/v1/files/collaboration?path=${encodeURIComponent("users/ada/note.md")}`,
      headers(id, await sha256Hex("note\n")),
      "note\n",
    );
    await settle();
    expect(await versionCheckpointBasesTable(db()).count()).toBe(0);
  });
});
