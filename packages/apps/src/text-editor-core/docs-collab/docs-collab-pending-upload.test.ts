/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setCollabLogSavesForTests } from "@/lib/collab/collab-log-io";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { applyContentSeedToYDoc } from "./docs-collab-editor-surface";
import { type PendingCollabRoom, uploadPendingCollabRooms } from "./docs-collab-pending-upload";
import { holdCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import type { DocsCollabUrls } from "./docs-collab-types";
import { EXTERNAL_WRITE_HEADER } from "@/lib/collab/docs-collab-server-io";
import {
  collabUploadLockName,
  isCollabRoomPendingServerSave,
  setCollabRoomPendingServerSave,
} from "@/lib/collab/docs-collab-pending-registry";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { decodeFramedPayload } from "@/lib/wire/framed-payload-decode";
import { TEXT_FIELDS_BODY, TEXT_FIELDS_TITLE } from "./docs-collab-text-fields";
import { collabDocumentFormat } from "@/lib/collab/docs-collab-utils";

// These mocks speak the legacy wire (`format=yjs`, full-state PUT).
// `collab-app-conformance.test.ts` runs both wires (#2446).
beforeAll(() => setCollabLogSavesForTests(false));
afterAll(() => setCollabLogSavesForTests(null));

let counter = 0;

/** A body typed offline in a room that is not open any more. */
async function leftRoom(markdown: string, pending = true): Promise<PendingCollabRoom> {
  counter += 1;
  const room = `left-room-${counter}`;
  const databaseName = `${room}:v2`;
  const ydoc = new Y.Doc();
  applyContentSeedToYDoc(ydoc, markdown);
  const persistence = new IndexeddbPersistence(databaseName, ydoc);
  await persistence.whenSynced;
  if (pending) await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
  await persistence.destroy();
  ydoc.destroy();
  const urls: DocsCollabUrls = {
    room,
    signalUrl: "",
    authToken: "token",
    documentUrl: `https://wgw.test/notes/items/${room}`,
    yjsUrl: `https://wgw.test/notes/items/${room}?format=yjs`,
  };
  return { room, databaseName, urls: () => urls, format: "markdown" };
}

async function stillPending(room: PendingCollabRoom): Promise<boolean> {
  const ydoc = new Y.Doc();
  const persistence = new IndexeddbPersistence(room.databaseName, ydoc);
  await persistence.whenSynced;
  const pending = Boolean(await persistence.get(PENDING_SERVER_SAVE_KEY));
  await persistence.destroy();
  ydoc.destroy();
  return pending;
}

const fetchMock = vi.fn<typeof fetch>();
const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");

function server({ snapshotHeaders = {}, putStatus = 200 } = {}) {
  fetchMock.mockImplementation(async (_url, init) => {
    if (init?.method === "PUT") {
      return new Response("{}", { status: putStatus, headers: { ETag: '"saved"' } });
    }
    // No sidecar yet, unless the test says the text changed outside the app.
    if (Object.keys(snapshotHeaders).length === 0) return new Response(null, { status: 204 });
    return new Response(new Uint8Array([0, 0]), { status: 200, headers: snapshotHeaders });
  });
}

/** Web Locks as a browser runs them, shared by every "tab" in this test. */
function installWebLocks(): void {
  const held = new Set<string>();
  const waiting = new Map<string, Array<() => void>>();
  const locks = {
    async request(
      name: string,
      options: { ifAvailable?: boolean },
      callback: (lock: object | null) => Promise<unknown>,
    ) {
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        await new Promise<void>((resolve) =>
          waiting.set(name, [...(waiting.get(name) ?? []), resolve]),
        );
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
        const next = waiting.get(name)?.shift();
        next?.();
      }
    },
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
}

beforeEach(() => {
  installWebLocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "locks");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("uploadPendingCollabRooms", () => {
  it("saves a body typed offline in a room that is no longer open", async () => {
    server();
    const room = await leftRoom("Typed offline");
    setCollabRoomPendingServerSave(room.room, true);

    await uploadPendingCollabRooms([room]);

    expect(isCollabRoomPendingServerSave(room.room)).toBe(false);
    expect(puts()).toHaveLength(1);
    const body = new TextDecoder().decode(puts()[0]?.[1]?.body as Uint8Array);
    expect(body).toContain("Typed offline");
    expect(await stillPending(room)).toBe(false);
  });

  it("leaves a room without unsaved text alone", async () => {
    server();
    const room = await leftRoom("Already saved", false);

    await uploadPendingCollabRooms([room]);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips a room an open editor holds, in this tab or another", async () => {
    server();
    const room = await leftRoom("Open elsewhere");
    const release = holdCrossTabLock(collabUploadLockName(room.databaseName));
    await Promise.resolve();

    await uploadPendingCollabRooms([room]);
    release();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await stillPending(room)).toBe(true);
  });

  it("leaves the flag when the save was skipped (a room not on the server yet)", async () => {
    server();
    const room = await leftRoom("Local only");
    const urls = await room.urls();
    const localOnly = { ...room, urls: () => ({ ...urls, roomNotPersistent: true }) };

    await uploadPendingCollabRooms([localOnly]);

    expect(puts()).toHaveLength(0);
    expect(await stillPending(room)).toBe(true);
  });

  it("keeps the text unsaved when it changed outside the app, for the editor to ask", async () => {
    server({ snapshotHeaders: { [EXTERNAL_WRITE_HEADER]: "1" } });
    const room = await leftRoom("Mine");

    await uploadPendingCollabRooms([room]);

    expect(puts()).toHaveLength(0);
    expect(await stillPending(room)).toBe(true);
  });

  it("keeps the text unsaved when the save fails, and goes on with the next room", async () => {
    server({ putStatus: 500 });
    const failing = await leftRoom("First");
    const next = await leftRoom("Second");

    await uploadPendingCollabRooms([failing, next]);

    expect(puts()).toHaveLength(2);
    expect(await stillPending(failing)).toBe(true);
  });

  it("saves a text-fields room's notes from plain-body, with its title (#2208)", async () => {
    server();
    counter += 1;
    const roomName = `left-task-${counter}`;
    const databaseName = `${roomName}:v2`;
    const ydoc = new Y.Doc();
    ydoc.getText(TEXT_FIELDS_TITLE).insert(0, "Buy milk");
    ydoc.getText(TEXT_FIELDS_BODY).insert(0, "Pack");
    const persistence = new IndexeddbPersistence(databaseName, ydoc);
    await persistence.whenSynced;
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    await persistence.destroy();
    ydoc.destroy();
    const urls: DocsCollabUrls = {
      room: roomName,
      signalUrl: "",
      authToken: "token",
      documentUrl: `https://wgw.test/tasks/items/${roomName}/text`,
      yjsUrl: `https://wgw.test/tasks/items/${roomName}/text?format=yjs`,
      documentShape: "text-fields",
    };

    await uploadPendingCollabRooms([
      { room: roomName, databaseName, urls: () => urls, format: "markdown" },
    ]);

    expect(puts()).toHaveLength(1);
    const framed = decodeFramedPayload(puts()[0]?.[1]?.body as Uint8Array);
    const header = framed?.header as { documentLen: number; title?: string };
    const document = framed?.tail.slice(0, header.documentLen);
    // The document part, not the Yjs bytes (which hold "Pack" either way).
    expect(new TextDecoder().decode(document)).toBe("Pack");
    expect(header.title).toBe("Buy milk");
  });
  it("saves a .csv typed offline in Docs before Sheets took .csv over as that text", async () => {
    server();
    counter += 1;
    // Before the update, Docs edited `.csv` as text: the room holds the editor fragment.
    const roomName = `/users/ann/Before-${counter}.csv`;
    const databaseName = `${roomName}:v2`;
    const format = collabDocumentFormat(roomName);
    const ydoc = new Y.Doc();
    applyContentSeedToYDoc(ydoc, "naam,bedrag\nAnn,7\n", format);
    const persistence = new IndexeddbPersistence(databaseName, ydoc);
    await persistence.whenSynced;
    await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
    await persistence.destroy();
    ydoc.destroy();
    const urls: DocsCollabUrls = {
      room: roomName,
      signalUrl: "",
      authToken: "token",
      documentUrl: `https://wgw.test/drive/file?path=${encodeURIComponent(roomName)}`,
      yjsUrl: `https://wgw.test/drive/file?path=${encodeURIComponent(roomName)}&format=yjs`,
    };

    await uploadPendingCollabRooms([{ room: roomName, databaseName, urls: () => urls, format }]);

    expect(puts()).toHaveLength(1);
    const framed = decodeFramedPayload(puts()[0]?.[1]?.body as Uint8Array);
    const header = framed?.header as { documentLen: number };
    const document = new TextDecoder().decode(framed?.tail.slice(0, header.documentLen));
    // Read as a spreadsheet, this room is empty and the file would be overwritten with "".
    expect(document).toContain("Ann,7");
  });
});
