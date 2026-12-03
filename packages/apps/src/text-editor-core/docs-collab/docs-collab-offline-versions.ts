import { noteCollabTextReady } from "@/lib/versions/offline-collab-base";
import {
  flushOfflineCollabEdits,
  noteOfflineCollabEdit,
} from "@/lib/versions/offline-checkpoint-edits";
import { recordOfflineRestoreCheckpoint } from "@/lib/versions/offline-checkpoint-capture";
import { collabSaveBody } from "./docs-collab-save-body";
import type { DocsCollabSessionRefs, DocsCollabUrls } from "./docs-collab-types";

/**
 * The collab save hook's side of offline checkpoints (Epic #2399, chunk C).
 * Kept out of `useDocsCollabSave` so the hook does not grow.
 */

/** The stored-text form a save would send (Markdown, or `.ycsv` for a sheet). */
function storedText(refs: DocsCollabSessionRefs): string {
  return collabSaveBody(refs.ydocRef.current, refs)?.current() ?? "";
}

/**
 * An edit while offline: marked unsaved as before, and captured as a
 * checkpoint. Only a Drive file opened by its FileNode id has history; a note
 * or a task text has no node id and keeps no checkpoints.
 */
export function markOfflineCollabEdit(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
  markPendingWhenUnsaved: () => Promise<void>,
): void {
  void markPendingWhenUnsaved();
  if (!urls.nodeId) return;
  noteOfflineCollabEdit({ room, nodeId: urls.nodeId, getText: () => storedText(refs) });
}

/** The editor bound its text: after a `?format=yjs` read, that text is the offline base. */
export function noteCollabEditorTextReady(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
): void {
  if (urls.nodeId) noteCollabTextReady(room, urls.nodeId, () => storedText(refs));
}

/**
 * Around a version restore (spec § Recording, Restore labels): pending edits
 * are captured first and the text before the restore is read. When the restore
 * stays pending (offline), `afterPending` records it as its own checkpoint with
 * `restoredFrom`, so it never rides on a later edit. Never fails the restore.
 */
export async function prepareOfflineRestoreCheckpoint(
  room: string,
  urls: DocsCollabUrls,
  refs: DocsCollabSessionRefs,
): Promise<{ afterPending: (versionId: string) => Promise<void> }> {
  const nodeId = urls.nodeId;
  if (!nodeId) return { afterPending: async () => {} };
  let textBefore: string | null = null;
  try {
    await flushOfflineCollabEdits(room);
    textBefore = storedText(refs);
  } catch (error) {
    console.warn("[versions] offline restore checkpoint unavailable", error);
  }
  return {
    afterPending: async (versionId) => {
      if (textBefore === null) return;
      try {
        await recordOfflineRestoreCheckpoint({
          room,
          nodeId,
          textBefore,
          textAfter: storedText(refs),
          restoredFrom: versionId,
        });
      } catch (error) {
        console.warn("[versions] offline restore checkpoint failed", error);
      }
    },
  };
}
