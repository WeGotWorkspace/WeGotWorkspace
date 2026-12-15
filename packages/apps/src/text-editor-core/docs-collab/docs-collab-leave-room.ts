import type { IndexeddbPersistence } from "y-indexeddb";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { setCollabRoomPendingServerSave } from "@/lib/collab/docs-collab-pending-registry";
import { uploadMemoryCollabRoom, uploadPendingCollabRooms } from "./docs-collab-pending-upload";
import type { DocsCollabUrls } from "./docs-collab-types";
import { collabFormatForUrls } from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";
import {
  isMemoryCollabPersistence,
  isWipedCollabPersistence,
} from "@/lib/collab/collab-room-persistence";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";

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
  // could read back by name, so text left within the save delay is saved from the doc itself.
  // Offline it is dropped: such an account keeps no copy on the device.
  if (isMemoryCollabPersistence(persistence)) {
    const doc = persistence.doc;
    // Sign-out discarded this room: its text must not reach whoever signs in next.
    const discarded = isWipedCollabPersistence(persistence) || readLoggedOutMarker();
    const save =
      unsaved && upload && !discarded && getConnectivitySnapshot()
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
