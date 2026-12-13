import type { IndexeddbPersistence } from "y-indexeddb";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { setCollabRoomPendingServerSave } from "@/lib/collab/docs-collab-pending-registry";
import { saveCollabYDoc, uploadPendingCollabRooms } from "./docs-collab-pending-upload";
import { wgwEnsureFreshAccessToken } from "@/lib/api/wgw/http";
import type { DocsCollabUrls } from "./docs-collab-types";
import { collabFormatForUrls } from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { isMemoryCollabPersistence } from "@/lib/collab/collab-room-persistence";

/** A room left while its save was still waiting on the save delay. */
export type CollabRoomLeftUnsaved = { room: string; urls: DocsCollabUrls };

/**
 * Closes a room's local store. A room left with a save still due (someone
 * typed and opened another note within the save delay) is marked unsaved and
 * saved by the background save, which merges the server copy first. Before,
 * that text stayed in this browser until the room was opened and edited again.
 * `upload: false` (a room held off the server) only marks it: the room that
 * opens this store next, or the reconnect sweep, saves it.
 */
export async function closeCollabRoomStore(
  persistence: IndexeddbPersistence,
  unsaved: CollabRoomLeftUnsaved | null,
  {
    upload = true,
    afterClose,
  }: {
    upload?: boolean;
    /** Runs once the store is closed, before any background save. */
    afterClose?: () => void;
  } = {},
): Promise<void> {
  // A room kept in memory (an external account, #2840 chunk F) has no store a background save
  // could read back by name, and the editor's save timer is already cancelled: save from the
  // room's own `Y.Doc` before it goes. Offline, the edit is dropped: no offline copy.
  if (isMemoryCollabPersistence(persistence)) {
    try {
      if (unsaved && upload && getConnectivitySnapshot())
        await saveMemoryRoom(persistence, unsaved);
    } catch (error) {
      console.warn("[docs-collab] save on leaving a room failed", { room: unsaved?.room, error });
    } finally {
      await persistence.destroy().finally(afterClose);
    }
    return;
  }
  try {
    if (unsaved) {
      await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
      setCollabRoomPendingServerSave(unsaved.room, true);
    }
  } finally {
    await persistence.destroy().finally(afterClose);
  }
  if (!unsaved) return;
  // Offline, the mark keeps it for the reconnect sweep.
  if (!upload || !getConnectivitySnapshot()) return;
  const { room, urls } = unsaved;
  await uploadPendingCollabRooms([
    {
      room,
      databaseName: persistence.name,
      // The room's token may be old by now; the save fetches a fresh one.
      urls: () => ({ ...urls, authToken: undefined }),
      format: collabFormatForUrls({ room, documentFormat: urls.documentFormat }),
    },
  ]);
}

async function saveMemoryRoom(
  persistence: IndexeddbPersistence,
  { room, urls }: CollabRoomLeftUnsaved,
): Promise<void> {
  const authToken = (await wgwEnsureFreshAccessToken()) ?? undefined;
  await saveCollabYDoc({
    room,
    urls,
    ydoc: persistence.doc,
    format: collabFormatForUrls({ room, documentFormat: urls.documentFormat }),
    authToken,
  });
}
