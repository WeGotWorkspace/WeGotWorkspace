import { collabRoomsInMemory, openCollabPersistence } from "@/lib/collab/collab-room-backend";
import { collabIndexedDbHasPendingServerSave } from "@/lib/collab/docs-collab-persistence";
import type { StorageApp } from "@/lib/offline/core/storage-policy";
import * as Y from "yjs";
import { wgwEnsureFreshAccessToken } from "@/lib/api/wgw/http";
import { withCrossTabLockIfFree } from "@/lib/offline/core/cross-tab-lock";
import { collabDatabaseHasPendingSave } from "@/lib/offline/core/offline-wipe";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import {
  collabDocumentShapeById,
  collabShapeOf,
  loadCollabShapeForPath,
  shapeHolding,
} from "@/lib/collab/collab-document-shape";
import { readContentFromYDoc } from "./docs-collab-editor-surface";
import { isTextFieldsDoc, readTextFields, TEXT_FIELDS_SHAPE } from "./docs-collab-text-fields";
import { rememberSidecarEtag } from "@/lib/collab/docs-collab-etag";
import {
  collabUploadLockName,
  setCollabRoomPendingServerSave,
} from "@/lib/collab/docs-collab-pending-registry";
import { persistCollabSave } from "./docs-collab-save-attempt";
import { fetchYjsSnapshot } from "@/lib/collab/docs-collab-server-io";
import { setDocsCollabSyncState } from "./docs-collab-sync-registry";
import type { DocsCollabUrls } from "./docs-collab-types";
import { isArchivedRefusal, SERVER_ORIGIN } from "@/lib/collab/docs-collab-utils";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";

export type PendingCollabRoom = {
  room: string;
  /** The y-indexeddb database that holds the body. */
  databaseName: string;
  /** Built only for a room that has something to save. */
  urls: () => DocsCollabUrls | Promise<DocsCollabUrls>;
  format: TextEditorContentFormat;
  /** The app whose storage policy governs the room. Docs unless named. */
  app?: StorageApp;
};

/**
 * Save bodies typed offline in a note or document the person has since left.
 * Without this they waited until that note or document was opened again.
 *
 * Each room merges the server snapshot first and saves with its entity tag,
 * the same save the editor runs. Anything a person must decide (text changed
 * outside the app, a conflict that survives one remerge) keeps the room
 * marked unsaved: the editor shows it when the room is opened. Rooms open in
 * this tab are skipped, their editor saves them.
 */
export async function uploadPendingCollabRooms(rooms: readonly PendingCollabRoom[]): Promise<void> {
  for (const room of rooms) {
    try {
      await uploadPendingCollabRoom(room);
    } catch (error) {
      console.warn("[docs-collab] background save failed", { room: room.room, error });
    }
  }
}

async function uploadPendingCollabRoom({
  room,
  databaseName,
  urls: buildUrls,
  format,
  app = "docs",
}: PendingCollabRoom): Promise<void> {
  // An open editor holds this lock for as long as it has the room.
  await withCrossTabLockIfFree(collabUploadLockName(databaseName), async () => {
    const pending = collabRoomsInMemory(app)
      ? await collabIndexedDbHasPendingServerSave(databaseName, app)
      : await collabDatabaseHasPendingSave(databaseName);
    if (!pending) return;
    const ydoc = new Y.Doc();
    const persistence = openCollabPersistence(app, databaseName, ydoc);
    try {
      await persistence.whenSynced;
      if (!(await saveCollabRoomDoc(ydoc, room, await buildUrls(), format))) return;
      await persistence.del(PENDING_SERVER_SAVE_KEY);
    } finally {
      await persistence.destroy();
      ydoc.destroy();
    }
  });
}

/**
 * Saves a room kept only in memory (an external account, #2840 chunk F) that was left within
 * the save delay: its text is in `source` and nowhere else. The doc is copied first, since the
 * editor destroys its own once the room is closed.
 */
export async function uploadMemoryCollabRoom(
  source: Y.Doc,
  room: string,
  urls: DocsCollabUrls,
  format: TextEditorContentFormat,
): Promise<void> {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(source));
  try {
    await saveCollabRoomDoc(ydoc, room, urls, format);
  } catch (error) {
    console.warn("[docs-collab] background save failed", { room, error });
  } finally {
    ydoc.destroy();
  }
}

/**
 * Merges the server snapshot into `ydoc` and saves it with its entity tag, the same save the
 * editor runs. False when nothing was saved (text changed outside the app, or a save the
 * editor must settle): the room then stays marked unsaved.
 */
async function saveCollabRoomDoc(
  ydoc: Y.Doc,
  room: string,
  urls: DocsCollabUrls,
  format: TextEditorContentFormat,
): Promise<boolean> {
  const authToken = urls.authToken ?? (await wgwEnsureFreshAccessToken()) ?? undefined;
  const snapshot = await fetchYjsSnapshot(urls.yjsUrl, authToken);
  rememberSidecarEtag(room, snapshot.etag);
  if (snapshot.externalWrite) return false;
  if (snapshot.update) Y.applyUpdate(ydoc, snapshot.update, SERVER_ORIGIN);

  // A text-fields room (#2208) keeps its body in `plain-body`, not in the
  // editor fragment: reading the fragment would save empty notes.
  const textFields = urls.documentShape === TEXT_FIELDS_SHAPE || isTextFieldsDoc(ydoc);
  // A registered shape (Sheets: YCSV) reads its own file text.
  // Asked by path too: Sheets may not be loaded in this tab, and a spreadsheet read as
  // editor text would save an empty file.
  // A room from before the file had a shape (a `.csv` Docs edited) reads as editor text.
  const shape = shapeHolding(
    collabDocumentShapeById(urls.documentShape) ??
      (await loadCollabShapeForPath(room)) ??
      collabShapeOf(ydoc),
    ydoc,
  );
  const read = () =>
    textFields
      ? readTextFields(ydoc).description
      : shape
        ? shape.read(ydoc)
        : readContentFromYDoc(ydoc, format);
  const saved = await persistCollabSave({
    urls,
    room,
    ydoc,
    markdown: read(),
    authToken,
    remergeAttempted: { current: false },
    markdownAfterMerge: read,
  }).catch(async (error: unknown) => {
    if (!isArchivedRefusal(error)) throw error;
    // Archive wins (#1535): the edit is not retried. The app is told.
    urls.onPersistArchived?.();
    return { status: "archived" as const };
  });
  if (saved.status === "skipped") return false;
  setCollabRoomPendingServerSave(room, false);
  setDocsCollabSyncState(room, { pendingServerSave: false, failedSync: false });
  return true;
}
