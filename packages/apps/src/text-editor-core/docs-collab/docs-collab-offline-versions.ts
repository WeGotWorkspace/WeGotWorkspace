import { noteCollabTextReady } from "@/lib/versions/offline-collab-base";
import { noteOfflineCollabEdit } from "@/lib/versions/offline-checkpoint-edits";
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
