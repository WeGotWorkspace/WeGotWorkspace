import { IndexeddbPersistence } from "y-indexeddb";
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
import { type CollabSaveAttemptResult, persistCollabSave } from "./docs-collab-save-attempt";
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
}: PendingCollabRoom): Promise<void> {
  // An open editor holds this lock for as long as it has the room.
  await withCrossTabLockIfFree(collabUploadLockName(databaseName), async () => {
    if (!(await collabDatabaseHasPendingSave(databaseName))) return;
    const urls = await buildUrls();
    const authToken = urls.authToken ?? (await wgwEnsureFreshAccessToken()) ?? undefined;
    const ydoc = new Y.Doc();
    const persistence = new IndexeddbPersistence(databaseName, ydoc);
    try {
      await persistence.whenSynced;
      const snapshot = await fetchYjsSnapshot(urls.yjsUrl, authToken);
      rememberSidecarEtag(room, snapshot.etag);
      if (snapshot.externalWrite) return;
      if (snapshot.update) Y.applyUpdate(ydoc, snapshot.update, SERVER_ORIGIN);

      const saved = await saveCollabYDoc({ room, urls, ydoc, format, authToken });
      if (saved.status === "skipped") return;
      await persistence.del(PENDING_SERVER_SAVE_KEY);
      setCollabRoomPendingServerSave(room, false);
      setDocsCollabSyncState(room, { pendingServerSave: false, failedSync: false });
    } finally {
      await persistence.destroy();
      ydoc.destroy();
    }
  });
}

/**
 * Reads a room's body from its `Y.Doc` and saves it, the way the editor does: text-fields rooms
 * and registered shapes read their own text. An archived refusal is reported, not retried.
 */
export async function saveCollabYDoc({
  room,
  urls,
  ydoc,
  format,
  authToken,
}: {
  room: string;
  urls: DocsCollabUrls;
  ydoc: Y.Doc;
  format: TextEditorContentFormat;
  authToken?: string;
}): Promise<CollabSaveAttemptResult | { status: "archived" }> {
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
  return persistCollabSave({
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
}
