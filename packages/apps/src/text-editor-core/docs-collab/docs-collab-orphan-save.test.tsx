/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import { docStateOf, noteServerBase, serverBaseStore } from "@/lib/collab/collab-server-base";
import { orphanSaveVerdict, serverBaseOf, snapshotTag } from "@/lib/collab/collab-server-base-math";
import { MESH_ORIGIN } from "@/lib/collab/docs-collab-utils";
import { rememberAbsentSnapshot, useDocsCollabOrphanSave } from "./docs-collab-orphan-save";
import {
  ORPHAN_SAVE_QUIET_MS,
  ORPHAN_SAVE_STAGGER_MS,
  orphanSaveRank,
  SAVED_TAG_FIELD,
} from "./docs-collab-orphan-save-watch";
import { DEFAULT_DOCS_COLLAB_WIRE } from "./docs-collab-wire";
import { useDocsCollabSessionRefs } from "./use-docs-collab-session-refs";

const online = vi.hoisted(() => ({ value: true, listeners: new Set<() => void>() }));
vi.mock("@/lib/offline/core/browser-online", () => ({
  getConnectivitySnapshot: () => online.value,
  subscribeBrowserOnline: (listener: () => void) => {
    online.listeners.add(listener);
    return () => online.listeners.delete(listener);
  },
}));

/** Another tab's typing, as it arrives over the mesh. */
function receiveFromPeer(target: Y.Doc, text: string, peerClient = 900): void {
  const peer = new Y.Doc();
  peer.clientID = peerClient;
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(target));
  peer.getText("t").insert(peer.getText("t").length, text);
  Y.applyUpdate(target, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(target)), MESH_ORIGIN);
}

/** A peer's awareness state on this tab, as the mesh relays it. */
function addPeerState(awareness: awarenessProtocol.Awareness, clientID: number, state: object) {
  const peer = new awarenessProtocol.Awareness(new Y.Doc());
  peer.clientID = clientID;
  // The first state goes out at clock 0, which a receiver with no entry ignores: send clock 1.
  peer.setLocalState({});
  peer.setLocalState(state);
  awarenessProtocol.applyAwarenessUpdate(
    awareness,
    awarenessProtocol.encodeAwarenessUpdate(peer, [clientID]),
    MESH_ORIGIN,
  );
}

async function setup({
  clientID = 500,
  stored = "stored",
  beforeWatch,
}: { clientID?: number; stored?: string; beforeWatch?: (ydoc: Y.Doc) => void } = {}) {
  const server = new Y.Doc();
  server.clientID = 1;
  server.getText("t").insert(0, stored);
  const ydoc = new Y.Doc();
  ydoc.clientID = clientID;
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(server));
  const awareness = new awarenessProtocol.Awareness(ydoc);
  awareness.setLocalState({ user: { name: "me" } });
  const persistToServer = vi.fn(async () => false);
  const scheduleSave = vi.fn();
  beforeWatch?.(ydoc);
  const view = renderHook(() => {
    const refs = useDocsCollabSessionRefs(DEFAULT_DOCS_COLLAB_WIRE, undefined);
    refs.ydocRef.current = ydoc;
    useDocsCollabOrphanSave({
      refs,
      session: { ydoc, awareness },
      persistToServer,
      scheduleSave,
    });
    return refs;
  });
  // The watch loads with a dynamic import once the session is there.
  await advance(0);
  return { server, ydoc, awareness, persistToServer, scheduleSave, refs: view.result.current };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets a dynamic import in flight run, which the fake timers would hold back. */
async function settleImports(): Promise<void> {
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  vi.useFakeTimers();
  online.value = true;
  online.listeners.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("orphanSaveVerdict", () => {
  it("saves content the server lacks that no peer reports as saved", async () => {
    const doc = new Y.Doc();
    const base = docStateOf(doc);
    doc.getText("t").insert(0, "typed");
    expect(orphanSaveVerdict(base, docStateOf(doc), ["other"])).toBe("save");
    expect(orphanSaveVerdict(base, docStateOf(doc), [snapshotTag(docStateOf(doc))])).toBe(
      "peer-saved",
    );
    expect(orphanSaveVerdict(docStateOf(doc), docStateOf(doc), [])).toBe("covered");
  });
});

describe("orphanSaveRank", () => {
  it("counts the live tabs with a lower client id", async () => {
    expect(orphanSaveRank(5, [5, 9, 12])).toBe(0);
    expect(orphanSaveRank(12, [5, 9, 12])).toBe(2);
  });
});

describe("rememberAbsentSnapshot", () => {
  it("bases on the seed of the server text, but not when the text failed to load", async () => {
    const seed = (target: Y.Doc, markdown: string) => {
      target.clientID = 42;
      target.getText("t").insert(0, markdown);
    };
    const doc = new Y.Doc();
    seed(doc, "from the file");
    rememberAbsentSnapshot("room-a", doc, { markdown: "from the file" }, seed);
    expect(orphanSaveVerdict(serverBaseOf(serverBaseStore, doc)!, docStateOf(doc), [])).toBe(
      "covered",
    );

    const failed = new Y.Doc();
    rememberAbsentSnapshot("room-b", failed, { markdown: "", markdownError: new Error("x") }, seed);
    expect(serverBaseOf(serverBaseStore, failed)).toBeNull();
  });
});

describe("useDocsCollabOrphanSave", () => {
  it("saves a peer's line once the peer left and the quiet spell ends", async () => {
    const { server, ydoc, persistToServer, refs } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    receiveFromPeer(ydoc, " typed then reloaded");
    await advance(ORPHAN_SAVE_QUIET_MS - 1);
    expect(persistToServer).not.toHaveBeenCalled();
    await advance(1);
    expect(persistToServer).toHaveBeenCalledTimes(1);
    expect(refs.localDirtySinceLastSaveRef.current).toBe(true);
  });

  it("saves typing a reload left in the local copy, with no peer at all", async () => {
    const { server, ydoc, persistToServer } = await setup();
    receiveFromPeer(ydoc, " from the local copy", 901);
    persistToServer.mockClear();
    // The bootstrap reads the server after the local copy loaded.
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when a live peer's last save carried this very state", async () => {
    const { server, ydoc, awareness, persistToServer } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    receiveFromPeer(ydoc, " saved by its author");
    addPeerState(awareness, 900, { [SAVED_TAG_FIELD]: snapshotTag(docStateOf(ydoc)) });
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(persistToServer).not.toHaveBeenCalled();
    // Learned without a request: a later check finds the document covered.
    expect(orphanSaveVerdict(serverBaseOf(serverBaseStore, ydoc)!, docStateOf(ydoc), [])).toBe(
      "covered",
    );
  });

  it("sends nothing when the peer that saved this state has already left", async () => {
    const { server, ydoc, awareness, persistToServer } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    receiveFromPeer(ydoc, " saved, then closed");
    addPeerState(awareness, 900, { [SAVED_TAG_FIELD]: snapshotTag(docStateOf(ydoc)) });
    awarenessProtocol.removeAwarenessStates(awareness, [900], MESH_ORIGIN);
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(persistToServer).not.toHaveBeenCalled();
  });

  it("sends nothing for content the server already holds", async () => {
    const { server, ydoc, persistToServer } = await setup();
    receiveFromPeer(server, " on the server", 902);
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(server), MESH_ORIGIN);
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(persistToServer).not.toHaveBeenCalled();
  });

  it("leaves the document to this tab's own save while it holds a local edit", async () => {
    const { server, ydoc, persistToServer, refs } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    refs.localDirtySinceLastSaveRef.current = true;
    receiveFromPeer(ydoc, " remote");
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(persistToServer).not.toHaveBeenCalled();
  });

  it("does nothing while the server's state is unknown, or offline", async () => {
    const first = await setup();
    receiveFromPeer(first.ydoc, " unknown base");
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(first.persistToServer).not.toHaveBeenCalled();

    const second = await setup();
    noteServerBase(second.ydoc, { read: Y.encodeStateAsUpdate(second.server) });
    online.value = false;
    receiveFromPeer(second.ydoc, " offline");
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(second.persistToServer).not.toHaveBeenCalled();
  });

  it("saves once back online when the quiet spell ended offline", async () => {
    const { ydoc, server, persistToServer } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    receiveFromPeer(ydoc, " typed, then the typist left");
    online.value = false;
    await advance(ORPHAN_SAVE_QUIET_MS * 2);
    expect(persistToServer).not.toHaveBeenCalled();

    online.value = true;
    for (const listener of online.listeners) listener();
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("waits one stagger per lower client id, so the first tab's save can land", async () => {
    const { server, ydoc, awareness, persistToServer } = await setup({ clientID: 500 });
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    addPeerState(awareness, 100, { user: { name: "other tab" } });
    receiveFromPeer(ydoc, " orphaned");
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).not.toHaveBeenCalled();
    await advance(ORPHAN_SAVE_STAGGER_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("checks again when a peer leaves", async () => {
    const { server, ydoc, awareness, persistToServer } = await setup();
    noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(server) });
    receiveFromPeer(ydoc, " typed by the leaver");
    const tag = snapshotTag(docStateOf(ydoc));
    addPeerState(awareness, 900, { [SAVED_TAG_FIELD]: `${tag}-older` });
    await advance(ORPHAN_SAVE_QUIET_MS - 1000);
    awarenessProtocol.removeAwarenessStates(awareness, [900], MESH_ORIGIN);
    await advance(1000);
    // The leave pushed the check back by a full quiet spell.
    expect(persistToServer).not.toHaveBeenCalled();
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("publishes the tag of what each landed save carried", async () => {
    const { ydoc, awareness } = await setup();
    ydoc.getText("t").insert(0, "mine ");
    const sent = docStateOf(ydoc);
    noteServerBase(ydoc, { snapshot: sent });
    expect(awareness.getLocalState()?.[SAVED_TAG_FIELD]).toBe(snapshotTag(sent));
  });

  it("catches up on what happened before the watch loaded", async () => {
    const { awareness, persistToServer } = await setup({
      beforeWatch: (ydoc) => {
        noteServerBase(ydoc, { read: Y.encodeStateAsUpdate(ydoc) });
        ydoc.getText("t").insert(0, "mine ");
        noteServerBase(ydoc, { snapshot: docStateOf(ydoc) });
        receiveFromPeer(ydoc, " a peer's unsaved line");
      },
    });
    // The save that landed first is published, and the peer's line is still checked.
    expect(typeof awareness.getLocalState()?.[SAVED_TAG_FIELD]).toBe("string");
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("checks a seed-only document after it loads", async () => {
    const { ydoc, persistToServer } = await setup({ stored: "" });
    ydoc.getText("t").insert(0, "typed before a reload");
    noteServerBase(ydoc, { seed: () => undefined });
    await advance(ORPHAN_SAVE_QUIET_MS);
    expect(persistToServer).toHaveBeenCalledTimes(1);
  });

  it("retries a failed load when a peer's update arrived during the import", async () => {
    let fail: () => void = () => undefined;
    let imports = 0;
    const watchOrphanSaves = vi.fn(() => () => undefined);
    // Earlier cases loaded the real watch: drop it so this factory is the one that runs.
    vi.resetModules();
    vi.doMock("./docs-collab-orphan-save-watch", async () => {
      if (++imports > 1) return { watchOrphanSaves };
      await new Promise<void>((_, reject) => {
        fail = () => reject(new Error("chunk gone"));
      });
      return {};
    });
    try {
      const { ydoc } = await setup();
      // The chunk request is still pending while a peer types: do not wait for it to settle.
      await vi.waitFor(() => expect(imports).toBe(1));
      receiveFromPeer(ydoc, " typed by the leaver");
      fail();
      await advance(0);
      // No further event: the missed trigger alone leads to the next try.
      await advance(2_000);
      await settleImports();
      expect(imports).toBe(2);
      expect(watchOrphanSaves).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock("./docs-collab-orphan-save-watch");
    }
  });
});
