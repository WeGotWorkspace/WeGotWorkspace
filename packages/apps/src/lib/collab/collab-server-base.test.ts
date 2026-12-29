import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  noteServerHolds,
  noteServerSaveLanded,
  noteServerSeedOnly,
  noteServerStateRead,
  onServerSaveLanded,
  onServerStateRead,
  serverBaseOf,
} from "./collab-server-base";
import { snapshotCovers, snapshotTag } from "./collab-server-base-math";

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
    expect(snapshotCovers(Y.snapshot(doc), Y.snapshot(doc))).toBe(true);
  });

  it("does not cover an item typed after the base", async () => {
    const doc = docWith("hello", 1);
    const base = Y.snapshot(doc);
    doc.getText("t").insert(5, "!");
    expect(snapshotCovers(base, Y.snapshot(doc))).toBe(false);
  });

  it("does not cover a deletion made after the base, though the vector did not move", async () => {
    const doc = docWith("hello world", 1);
    const base = Y.snapshot(doc);
    doc.getText("t").delete(0, 6);
    expect(Y.decodeStateVector(Y.encodeStateVector(doc))).toEqual(base.sv);
    expect(snapshotCovers(base, Y.snapshot(doc))).toBe(false);
  });

  it("covers a deletion the base holds as several pieces", async () => {
    const doc = docWith("abcdef", 1);
    doc.getText("t").delete(0, 4);
    const local = Y.snapshot(doc);
    const pieces = Y.createDeleteSet();
    pieces.clients.set(1, [
      { clock: 2, len: 2 },
      { clock: 0, len: 2 },
    ] as never);
    expect(snapshotCovers(Y.createSnapshot(pieces, local.sv), local)).toBe(true);
    pieces.clients.set(1, [{ clock: 0, len: 2 }] as never);
    expect(snapshotCovers(Y.createSnapshot(pieces, local.sv), local)).toBe(false);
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
    expect(snapshotTag(Y.snapshot(left))).toBe(snapshotTag(Y.snapshot(right)));
  });

  it("differs once one more character is typed or deleted", async () => {
    const doc = docWith("text", 1);
    const before = snapshotTag(Y.snapshot(doc));
    doc.getText("t").delete(0, 1);
    const afterDelete = snapshotTag(Y.snapshot(doc));
    doc.getText("t").insert(0, "x");
    expect(new Set([before, afterDelete, snapshotTag(Y.snapshot(doc))]).size).toBe(3);
  });
});

describe("server base", () => {
  it("is unknown until a read or a save", async () => {
    expect(await serverBaseOf(new Y.Doc())).toBeNull();
  });

  it("takes a read snapshot, and a landed save raises it", async () => {
    const server = docWith("stored", 1);
    const local = copyOf(server, 2);
    const read = vi.fn();
    onServerStateRead(local, read);
    noteServerStateRead(local, Y.encodeStateAsUpdate(server));
    expect(read).toHaveBeenCalledTimes(1);
    expect(snapshotCovers((await serverBaseOf(local))!, Y.snapshot(local))).toBe(true);

    local.getText("t").insert(0, "new ");
    expect(snapshotCovers((await serverBaseOf(local))!, Y.snapshot(local))).toBe(false);
    const saved = vi.fn();
    onServerSaveLanded(local, saved);
    const sent = Y.snapshot(local);
    noteServerSaveLanded(local, sent);
    expect(saved).toHaveBeenCalledWith(sent);
    expect(snapshotCovers((await serverBaseOf(local))!, Y.snapshot(local))).toBe(true);
  });

  it("keeps what it knew when a later read is older than a save", async () => {
    const server = docWith("v1", 1);
    const local = copyOf(server, 2);
    local.getText("t").insert(0, "v2 ");
    noteServerSaveLanded(local, Y.snapshot(local));
    noteServerStateRead(local, Y.encodeStateAsUpdate(server));
    expect(snapshotCovers((await serverBaseOf(local))!, Y.snapshot(local))).toBe(true);
  });

  it("ignores a read it cannot decode", async () => {
    const doc = docWith("x", 1);
    noteServerStateRead(doc, new Uint8Array([255, 255, 255]));
    expect(await serverBaseOf(doc)).toBeNull();
  });

  it("learns a peer-saved state without a read", async () => {
    const doc = docWith("peer typed", 1);
    noteServerHolds(doc, Y.snapshot(doc));
    expect(snapshotCovers((await serverBaseOf(doc))!, Y.snapshot(doc))).toBe(true);
  });

  it("works out a seed-only base when first asked, once", async () => {
    const seed = vi.fn((target: Y.Doc) => {
      target.clientID = 77;
      target.getText("t").insert(0, "seeded text");
    });
    const doc = new Y.Doc();
    seed(doc);
    seed.mockClear();
    const read = vi.fn();
    onServerStateRead(doc, read);
    noteServerSeedOnly(doc, seed);
    expect(read).toHaveBeenCalledTimes(1);
    expect(seed).not.toHaveBeenCalled();
    expect(snapshotCovers((await serverBaseOf(doc))!, Y.snapshot(doc))).toBe(true);
    doc.getText("t").insert(0, "typed ");
    expect(snapshotCovers((await serverBaseOf(doc))!, Y.snapshot(doc))).toBe(false);
    expect(seed).toHaveBeenCalledTimes(1);
  });
});
