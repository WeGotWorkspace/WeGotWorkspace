import type { IndexeddbPersistence } from "y-indexeddb";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { setCollabRoomPendingServerSave } from "@/lib/collab/docs-collab-pending-registry";
import { uploadMemoryCollabRoom, uploadPendingCollabRooms } from "./docs-collab-pending-upload";
import type { DocsCollabUrls } from "./docs-collab-types";
import { collabFormatForUrls } from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import { isMemoryCollabPersistence } from "@/lib/collab/collab-room-persistence";

/** A room left while its save was still waiting on the save delay. */
export type CollabRoomLeftUnsaved = { room: string; urls: DocsCollabUrls };

/** IndexedDB refuses a transaction on a connection the browser already closed. */
function isClosedDatabaseError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "InvalidStateError";
}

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
  // could read back by name, so text left within the save delay is saved from the doc itself.
  // Offline it is dropped: such an account keeps no copy on the device.
  if (isMemoryCollabPersistence(persistence)) {
    const doc = persistence.doc;
    const save =
      unsaved && upload && getConnectivitySnapshot()
        ? uploadMemoryCollabRoom(
            doc,
            unsaved.room,
            { ...unsaved.urls, authToken: undefined },
            collabFormatForUrls({
              room: unsaved.room,
              documentFormat: unsaved.urls.documentFormat,
            }),
          )
        : null;
    await persistence.destroy().finally(afterClose);
    await save;
    return;
  }
  let closedUnderUs = false;
  try {
    if (unsaved) {
      await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
      setCollabRoomPendingServerSave(unsaved.room, true);
    }
  } catch (error) {
    // The store's database was moved or deleted under the open room (a path move or a kept-both
    // create, #1563): the browser closed this connection, so there is no mark to write. The move
    // already carried the text and its unsaved mark to the new database, which saves it.
    if (!isClosedDatabaseError(error)) throw error;
    closedUnderUs = true;
  } finally {
    await persistence.destroy().finally(afterClose);
  }
  if (!unsaved || closedUnderUs) return;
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
