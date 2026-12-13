import type { IndexeddbPersistence } from "y-indexeddb";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { setCollabRoomPendingServerSave } from "@/lib/collab/docs-collab-pending-registry";
import { uploadPendingCollabRooms } from "./docs-collab-pending-upload";
import type { DocsCollabUrls } from "./docs-collab-types";
import { collabFormatForUrls } from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";

/** IndexedDB refuses a transaction on a connection it closed (the database was deleted). */
function isClosedStoreError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "InvalidStateError";
}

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
  try {
    if (unsaved) {
      try {
        await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
      } catch (error) {
        // A path move (#1563) cleared this copy while the room was open, which
        // closes its connection. The move took the text and its unsaved mark
        // to the new path, whose room saves it: nothing is left here to save.
        if (isClosedStoreError(error)) return;
        throw error;
      }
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
