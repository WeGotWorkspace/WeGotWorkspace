/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isCollabRoomPendingServerSave,
  readCollabPendingRevisions,
  readCollabPendingRooms,
  setCollabRoomPendingServerSave,
  setCollabRoomsPendingServerSave,
} from "./docs-collab-pending-registry";

const KEY = "wgw:collab-pending-rooms";

function recordCalls(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter(([key]) => key === KEY).length;
}

describe("docs-collab-pending-registry", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("sets N rooms with one read and one write of the shared record", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const updates = Array.from({ length: 3000 }, (_, i) => ({
      room: `note-${i}`,
      pending: i % 100 === 0,
    }));

    setCollabRoomsPendingServerSave(updates);

    expect(recordCalls(getItem)).toBe(1);
    expect(recordCalls(setItem)).toBe(1);
    expect(readCollabPendingRooms().size).toBe(30);
    expect(isCollabRoomPendingServerSave("note-100")).toBe(true);
    expect(isCollabRoomPendingServerSave("note-101")).toBe(false);
  });

  it("stores the same record as one set call per room", () => {
    setCollabRoomPendingServerSave("a", true);
    setCollabRoomPendingServerSave("b", false);
    setCollabRoomPendingServerSave("c", true);
    const oneByOne = window.localStorage.getItem(KEY);

    window.localStorage.clear();
    setCollabRoomsPendingServerSave([
      { room: "a", pending: true },
      { room: "b", pending: false },
      { room: "c", pending: true },
    ]);

    expect(window.localStorage.getItem(KEY)).toBe(oneByOne);
  });

  it("skips a room whose revision moved since the caller read it", () => {
    setCollabRoomPendingServerSave("kept", true);
    const before = readCollabPendingRevisions();
    // Written again after the caller's read, e.g. by an open editor.
    setCollabRoomPendingServerSave("kept", true);

    setCollabRoomsPendingServerSave([
      { room: "kept", pending: false, ifRevision: before.kept ?? 0 },
      { room: "fresh", pending: true, ifRevision: before.fresh ?? 0 },
    ]);

    expect(isCollabRoomPendingServerSave("kept")).toBe(true);
    expect(isCollabRoomPendingServerSave("fresh")).toBe(true);
    expect(readCollabPendingRevisions()).toEqual({ kept: 2, fresh: 1 });
  });

  it("does not write when no room applies", () => {
    setCollabRoomPendingServerSave("x", true);
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    setCollabRoomsPendingServerSave([
      { room: "", pending: true },
      { room: "x", pending: false, ifRevision: 0 },
    ]);

    expect(recordCalls(setItem)).toBe(0);
    expect(isCollabRoomPendingServerSave("x")).toBe(true);
  });

  it("returns a copy of the revisions", () => {
    setCollabRoomPendingServerSave("r", true);
    const revisions = readCollabPendingRevisions() as Record<string, number>;
    revisions.r = 99;
    expect(readCollabPendingRevisions()).toEqual({ r: 1 });
  });
});
