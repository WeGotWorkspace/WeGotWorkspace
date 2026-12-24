/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  clearMemoryCollabRooms,
  openCollabPersistence,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";
import { setDeviceProfile } from "@/lib/offline/core/storage-policy";
import type { DocsCollabUrls } from "./docs-collab-types";

const uploadMemoryCollabRoom = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./docs-collab-pending-upload", () => ({
  uploadMemoryCollabRoom,
  uploadPendingCollabRooms: vi.fn(async () => undefined),
}));
vi.mock("@/lib/offline/core/browser-online", () => ({ getConnectivitySnapshot: () => true }));

import { closeCollabRoomStore } from "./docs-collab-leave-room";

const URLS: DocsCollabUrls = {
  signalUrl: "/rooms/n1/events",
  documentUrl: "/notes/items/n1",
  yjsUrl: "/notes/items/n1?format=yjs",
  room: "n1",
  authToken: "old-token",
};

describe("closeCollabRoomStore on a memory room", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMemoryCollabRoomsForTests();
    uploadMemoryCollabRoom.mockClear();
    setDeviceProfile("shared");
  });

  it("saves a room left unsaved while online", async () => {
    const persistence = openCollabPersistence("notes", "n1", new Y.Doc());
    await closeCollabRoomStore(persistence, { room: "n1", urls: URLS });
    expect(uploadMemoryCollabRoom).toHaveBeenCalledTimes(1);
  });

  it("does not save a room that sign-out wiped, even online", async () => {
    const persistence = openCollabPersistence("notes", "n1", new Y.Doc());
    clearMemoryCollabRooms();
    await closeCollabRoomStore(persistence, { room: "n1", urls: URLS });
    expect(uploadMemoryCollabRoom).not.toHaveBeenCalled();
  });

  it("does not save while the logged-out marker is set", async () => {
    const persistence = openCollabPersistence("notes", "n1", new Y.Doc());
    localStorage.setItem("wgw.api.logged_out", "1");
    await closeCollabRoomStore(persistence, { room: "n1", urls: URLS });
    expect(uploadMemoryCollabRoom).not.toHaveBeenCalled();
  });
});
