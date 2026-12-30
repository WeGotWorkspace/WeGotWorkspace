import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { docStateOf, noteServerBase, serverBaseStore } from "./collab-server-base";
import {
  noteServerHolds,
  serverBaseOf as serverBaseOfStore,
  snapshotCovers,
  snapshotTag,
} from "./collab-server-base-math";

const serverBaseOf = (doc: Y.Doc) => serverBaseOfStore(serverBaseStore, doc);

function docWith(text: string, clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  doc.getText("t").insert(0, text);
  return doc;
}

function copyOf(doc: Y.Doc, clientID: number): Y.Doc {
  const copy = new Y.Doc();
  copy.clientID = clientID;
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

describe("snapshotCovers", () => {
  it("covers a document whose items and deletions the base holds", async () => {
    const doc = docWith("hello world", 1);
    doc.getText("t").delete(0, 6);
    expect(snapshotCovers(docStateOf(doc), docStateOf(doc))).toBe(true);
  });

  it("does not cover an item typed after the base", async () => {
    const doc = docWith("hello", 1);
    const base = docStateOf(doc);
    doc.getText("t").insert(5, "!");
    expect(snapshotCovers(base, docStateOf(doc))).toBe(false);
  });

  it("does not cover a deletion made after the base, though the vector did not move", async () => {
    const doc = docWith("hello world", 1);
    const base = docStateOf(doc);
    doc.getText("t").delete(0, 6);
    expect(Y.decodeStateVector(Y.encodeStateVector(doc))).toEqual(base.sv);
    expect(snapshotCovers(base, docStateOf(doc))).toBe(false);
  });

  it("covers a deletion the base holds as several pieces", async () => {
    const doc = docWith("abcdef", 1);
    doc.getText("t").delete(0, 4);
    const local = docStateOf(doc);
    const base = (ranges: { clock: number; len: number }[]) => ({
      sv: local.sv,
      ds: new Map([[1, ranges]]),
    });
    expect(
      snapshotCovers(
        base([
          { clock: 2, len: 2 },
          { clock: 0, len: 2 },
        ]),
        local,
      ),
    ).toBe(true);
    expect(snapshotCovers(base([{ clock: 0, len: 2 }]), local)).toBe(false);
  });
});

describe("snapshotTag", () => {
  it("is the same on two peers that reached one state in a different order", async () => {
    const a = docWith("one", 1);
    const b = docWith("two", 2);
    const left = copyOf(a, 10);
    Y.applyUpdate(left, Y.encodeStateAsUpdate(b));
    const right = copyOf(b, 11);
    Y.applyUpdate(right, Y.encodeStateAsUpdate(a));
    left.getText("t").delete(0, 2);
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    expect(snapshotTag(docStateOf(left))).toBe(snapshotTag(docStateOf(right)));
  });

  it("differs once one more character is typed or deleted", async () => {
    const doc = docWith("text", 1);
    const before = snapshotTag(docStateOf(doc));
    doc.getText("t").delete(0, 1);
    const afterDelete = snapshotTag(docStateOf(doc));
    doc.getText("t").insert(0, "x");
    expect(new Set([before, afterDelete, snapshotTag(docStateOf(doc))]).size).toBe(3);
  });
});

describe("server base", () => {
  it("is unknown until a read or a save", async () => {
    expect(serverBaseOf(new Y.Doc())).toBeNull();
  });

  it("takes a read snapshot, and a landed save raises it", async () => {
    const server = docWith("stored", 1);
    const local = copyOf(server, 2);
    const watcher = vi.fn();
    serverBaseStore.watchers.set(local, watcher);
    const read = Y.encodeStateAsUpdate(server);
    noteServerBase(local, { read });
    expect(watcher).toHaveBeenCalledWith({ read });
    expect(snapshotCovers(serverBaseOf(local)!, docStateOf(local))).toBe(true);

    local.getText("t").insert(0, "new ");
    expect(snapshotCovers(serverBaseOf(local)!, docStateOf(local))).toBe(false);
    const sent = docStateOf(local);
    noteServerBase(local, { snapshot: sent });
    expect(watcher).toHaveBeenLastCalledWith({ snapshot: sent });
    expect(snapshotCovers(serverBaseOf(local)!, docStateOf(local))).toBe(true);
  });

  it("keeps what it knew when a later read is older than a save", async () => {
    const server = docWith("v1", 1);
    const local = copyOf(server, 2);
    local.getText("t").insert(0, "v2 ");
    noteServerBase(local, { snapshot: docStateOf(local) });
    noteServerBase(local, { read: Y.encodeStateAsUpdate(server) });
    expect(snapshotCovers(serverBaseOf(local)!, docStateOf(local))).toBe(true);
  });

  it("ignores a read it cannot decode", async () => {
    const doc = docWith("x", 1);
    noteServerBase(doc, { read: new Uint8Array([255, 255, 255]) });
    expect(serverBaseOf(doc)).toBeNull();
  });

  it("learns a peer-saved state without a read", async () => {
    const doc = docWith("peer typed", 1);
    noteServerHolds(doc, docStateOf(doc));
    expect(snapshotCovers(serverBaseOf(doc)!, docStateOf(doc))).toBe(true);
  });

  it("works out a seed-only base when first asked, once", async () => {
    const seed = vi.fn((target: Y.Doc) => {
      target.clientID = 77;
      target.getText("t").insert(0, "seeded text");
    });
    const doc = new Y.Doc();
    seed(doc);
    seed.mockClear();
    noteServerBase(doc, { seed });
    expect(seed).not.toHaveBeenCalled();
    expect(snapshotCovers(serverBaseOf(doc)!, docStateOf(doc))).toBe(true);
    doc.getText("t").insert(0, "typed ");
    expect(snapshotCovers(serverBaseOf(doc)!, docStateOf(doc))).toBe(false);
    expect(seed).toHaveBeenCalledTimes(1);
  });
});
